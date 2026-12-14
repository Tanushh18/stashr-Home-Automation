const LiJob = require("../models/liJob");
const LiGmailLink = require("../models/liGmailLink");
const LiEmailEvent = require("../models/liEmailEvent");
const User = require("../models/schema");
const gmail = require("./gmailStatements");

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCAN_EVERY_MS = 10 * 60 * 1000;
const MESSAGE_LIMIT = 100;
const MAX_PAGES = 3; // 300 messages per scan; the saved Gmail page cursor continues the historical backfill.
const SEEN_LIMIT = 3000;
const PER_SCAN = 80;          // messages opened in one scan, so it finishes; the rest wait for the next one
const SAVE_EVERY = 10;
const MAX_BODY_CHARS = 18000;

const safeText = (value, max = 400) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);

function headersOf(payload) {
    const out = {};
    for (const h of payload && payload.headers || []) {
        const name = String(h.name || "").toLowerCase();
        if (["subject", "from", "date"].includes(name)) out[name] = safeText(h.value, 400);
    }
    return out;
}

function bodyOf(payload) {
    let out = "";
    const walk = (part) => {
        if (!part || out.length >= MAX_BODY_CHARS) return;
        const mime = String(part.mimeType || "").toLowerCase();
        if (mime === "text/plain" && part.body && part.body.data) {
            out += " " + Buffer.from(String(part.body.data).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
        } else if (mime === "text/html" && part.body && part.body.data && !out) {
            const html = Buffer.from(String(part.body.data).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
            out += " " + html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
        }
        for (const child of part.parts || []) walk(child);
    };
    walk(payload);
    return safeText(out, MAX_BODY_CHARS);
}

function tokens(value) {
    const stop = new Set(["private", "limited", "ltd", "inc", "incorporated", "corp", "corporation", "company", "technologies", "technology", "solutions", "services", "systems", "india", "the", "and", "for", "jobs", "careers"]);
    return [...new Set(String(value || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((x) => x.length >= 3 && !stop.has(x)))];
}

function companyMatch(job, from, text) {
    const companyTokens = tokens(job.company);
    if (!companyTokens.length) return false;
    const sender = String(from || "").toLowerCase();
    const haystack = String(text || "").toLowerCase();
    // Whole words only: a company called "Ema" is not in every "email".
    const hits = companyTokens.filter((word) => { const whole = new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`); return whole.test(sender) || whole.test(haystack); });
    const phrase = String(job.company || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (phrase.length >= 5 && haystack.includes(phrase)) return true;
    if (companyTokens.length === 1) return hits.length === 1;
    return hits.length >= Math.min(2, companyTokens.length);
}

// "If you are shortlisted, we will schedule an interview" is a promise, not an invitation: such sentences say nothing about you.
const CONDITIONAL = /\b(if|should (you|your)|in case|in the event|once (we|your)|only (those )?(shortlisted|selected) candidates|whether|we will (review|reach|contact|be in touch|get back)|will (reach out|contact you|be in touch))\b/i;
const THANKS = /(thank(s| you) for (applying|your application|your interest)|application (has been )?(received|submitted)|we (have )?received your application|you('ve| have) applied)/i;
const plain = (s) => String(s || "").split(/(?<=[.!?])\s+|\n+|\s{2,}/).filter((x) => !CONDITIONAL.test(x)).join(" ");

// Receipts, job alerts and adverts that use the same words as real news.
const NOISE = /(your application was sent to|you.re now using ai-powered job search|job alert|roles this week|jobs? (for you|you may)|newsletter|\bemba\b|applied skills program|translation reviewer|suggest ideas|your profile matches)/i;
// "Interview" in a mail's small print is not an invitation: the subject says so, or the mail invites you in so many words.
const INVITED = /(invite you (to|for) (an? |the )?(\w+ )?(interview|call|discussion)|(schedule|book|confirm) (your|an|the) (interview|slot)|you(\'ve| have) been shortlisted|interview (is |has been )?(scheduled|confirmed)|interview (availability|invitation))/i;

/** A stored alert that was never news. Judged on what was stored (no body), so only the clear cases. */
function isNoise(e) {
    const text = `${e.subject} ${e.snippet || ""}`;
    if (NOISE.test(e.subject) || /you.re now using ai-powered job search/i.test(e.snippet || "")) return true;
    return e.eventType === "interview" && !/interview|shortlist|next round|screening|phone screen|technical round/i.test(e.subject) && !INVITED.test(text);
}

const ACKNOWLEDGED = /(your application was sent to|application (has been )?(submitted|received)|thank(s| you) for (applying|your application)|we (have )?received your application|you('ve| have) applied)/i;
/** Which reading of the mail the counts come from: raising it reads the mailbox again. */
const RULES = 3;

/** -> the kind of news in this mail about an application: assessment | interview | action | offer | rejected | confirmation | "" */
function kindOf(subject, snippet, body, from = "") {
    const { PROMO } = require("./jobs/emailLink");
    if (PROMO.test(`${from} ${subject}`)) return "";
    // A receipt often talks of "next steps": its subject says it is only a receipt.
    if (/your application was sent to/i.test(subject)) return "confirmation";
    return classify(subject, snippet, body) || (ACKNOWLEDGED.test(`${subject} ${snippet}`) && !/job alert|jobs? for you/i.test(subject) ? "confirmation" : "");
}

function classify(subject, snippet, body) {
    if (NOISE.test(subject) || /you.re now using ai-powered job search/i.test(snippet)) return "";
    const sure = /\b(we regret|regret to inform|unfortunately|not (be )?moving forward|decided not to|not (been )?selected|interview|offer|assessment|shortlisted|next round)\b/i;
    const text = subject + " " + plain(snippet) + " " + plain(body);
    // An acknowledgement ("Thank you for applying") stays one unless its own words plainly say something else happened.
    if (THANKS.test(subject) && !sure.test(subject) && !/(we regret|regret to inform|unfortunately|not (be )?moving forward|decided not to (move|proceed)|not been selected|we(\'d| would) like to (invite|schedule)|invite you to|you have been shortlisted)/i.test(text)) return "";
    // A rejection is deliberately a count-only outcome: never persist its content or details.
    if (/\b(we regret to inform|regret to inform|not moving forward|decided not to (?:move forward|proceed)|will not be proceeding|not proceeding|not been selected|not selected for|decided to move forward with other|pursue other candidates|application (?:was|has been) unsuccessful|not successful|will not be moving forward|unable to move forward|position has been filled|we must decline|application rejected|rejection notice|unfortunately.{0,100}(?:not proceed|not selected|moving forward)|thank you for your interest.{0,100}(?:however|unfortunately|not selected))\b/i.test(text)) return "rejected";
    if (/\b(offer letter|offer of employment|employment offer|congratulations.{0,80}(?:offer|joining)|pleased to offer|compensation package)\b/i.test(text)) return "offer";
    if (/\b(interview|shortlisted|short-listed|selected for (?:the )?next round|moving to the next round|schedule (?:a|your) (?:call|interview)|book (?:a|your) slot|technical round|screening call|phone screen|meet the hiring team|interview availability)\b/i.test(text) && (/interview|shortlist|next round|screening|phone screen|technical round/i.test(subject) || INVITED.test(text))) return "interview";
    if (/\b(assessment|coding test|coding challenge|online test|technical test|hackerrank|codility|take[- ]home assignment|complete the challenge|skills test)\b/i.test(text)) return "assessment";
    if (/\b(action required|complete your (application|profile|registration)|finish (your|the) application|incomplete application|next steps?|please complete|submit (?:the|your) (?:form|details|documents)|verify your details|upload (?:your )?(?:documents|resume|id proof))\b/i.test(text)) return "action";
    return "";
}

/** A Gmail call. A "too many requests" answer is waited out; the reason for any refusal is logged (never the mail or token). */
async function googleGet(fetchFn, token, path, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
    for (let attempt = 0; ; attempt++) {
        const response = await fetchFn(API + path, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(30000) });
        if (response.ok) return response.json();
        let reason = "";
        try { const body = await response.json(); const e = (body && body.error) || {}; reason = `${(e.errors && e.errors[0] && e.errors[0].reason) || e.status || ""} ${e.message || ""}`.trim().slice(0, 160); } catch (e) { /* no body */ }
        const busy = response.status === 429 || (response.status === 403 && /rate|quota/i.test(reason)) || response.status >= 500;
        if (busy && attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
        console.log(`[job-gmail] Gmail answered ${response.status} ${reason.replace(/[\w.+-]+@[\w.-]+/g, "<email>")}`);
        const off = /accessNotConfigured|has not been used|is disabled|SERVICE_DISABLED/i.test(reason);
        const auth = response.status === 401 || (response.status === 403 && !busy && !off);
        const error = new Error(off ? "The Gmail API is switched off for Stashr's Google project." : auth ? "Gmail access expired. Reconnect Gmail." : busy ? "Gmail is limiting requests. It continues on the next check." : "Gmail did not respond. Try again.");
        error.status = auth ? 401 : 502;
        if (auth) error.code = "reauth";
        throw error;
    }
}

function gmailQuery() {
    // No after: filter: this is a historical backfill, not only a search from the
    // oldest automated application date. Gmail pages are consumed over successive scans.
    return '{assessment interview "coding test" "online test" "technical round" "next steps" "action required" offer "take-home assignment" hackerrank codility rejected rejection regret "not selected" "not moving forward" "will not be proceeding" unsuccessful "other candidates" decline shortlisted "application received" "received your application" "thank you for your application" "successfully submitted" "application was submitted" "thank you for applying" "thanks for applying" "job application" "application update" recruiter hiring candidate}';
}

function matchJob(jobs, receivedAt, from, searchText) {
    const text = String(searchText || "").toLowerCase();
    const eligible = jobs.filter((job) => companyMatch(job, from, text));
    if (!eligible.length) return null;
    eligible.sort((a, b) => {
        // A job you applied to comes before one that was only found.
        const applied = Number(Boolean(b.applied)) - Number(Boolean(a.applied));
        if (applied) return applied;
        const score = (job) => tokens(job.title).filter((t) => text.includes(t)).length;
        const titleDelta = score(b) - score(a);
        if (titleDelta) return titleDelta;
        return new Date(b.appliedAt || b.createdAt || 0) - new Date(a.appliedAt || a.createdAt || 0);
    });
    return eligible[0];
}

async function runScan(owner, options = {}) {
    const fetchFn = options.fetchFn || fetch;
    const now = options.now || Date.now;
    const existingLink = await LiGmailLink.findOne({ owner });
    if (!existingLink || !existingLink.enc) {

        const error = new Error("Connect Gmail in Job Apply first.");
        error.status = 400;
        throw error;
    }
    if (!existingLink.enabled) return { scanned: 0, importantAdded: 0, rejectedAdded: 0, message: "Gmail monitoring is paused." };
    const scanStartedAt = now();
    const link = await LiGmailLink.findOneAndUpdate(
        { owner, enabled: true, $or: [{ scanLockUntil: null }, { scanLockUntil: { $lt: new Date(scanStartedAt) } }] },
        { $set: { scanLockUntil: new Date(scanStartedAt + 5 * 60 * 1000) } },
        { new: true }
    );
    if (!link) {
        const error = new Error("A Gmail scan is already running for this account. Try again shortly.");
        error.status = 409;
        throw error;
    }
    try {
    // Existing versions marked older messages as seen even when they were excluded by
    // the appliedAt filter. Clear that one-time scan cache so the historical backfill
    // can replay them; event IDs and rejectedJobIds still prevent duplicate outcomes.
    if (Number(link.historyBackfillVersion || 0) < 1) {
        link.seenMessageIds = [];
        link.historyPageToken = "";
        await LiGmailLink.updateOne({ _id: link._id }, {
            $set: { seenMessageIds: [], historyPageToken: "", historyBackfillVersion: 1 }
        });
    }
    if (!gmail.configured()) {
        const error = new Error("Google sign-in is not configured on this server.");
        error.status = 503;
        throw error;
    }

    // Alerts raised by the older, looser reading are closed (not deleted).
    for (const e of await LiEmailEvent.find({ owner, resolvedAt: null }).select("eventType subject snippet").lean()) {
        if (!isNoise(e)) continue;
        await LiEmailEvent.updateOne({ _id: e._id }, { $set: { resolvedAt: new Date(now()) } });
    }

    const liJobs = await LiJob.find({ owner, company: { $nin: ["", null] } })
        .select("_id title company platform appliedAt createdAt status")
        .sort({ updatedAt: -1 })
        .lean();
    for (const j of liJobs) j.applied = j.status === "applied";
    // Jobs Autopilot applications (company career sites) are matched too; a match there goes to utils/jobs/emailLink.js.
    const autopilotApps = await require("../models/jobApplication").find({ owner, company: { $nin: ["", null] }, status: { $in: ["submitted", "submission_unconfirmed", "assessment_received", "interview", "offer_received", "rejected", "selected", "submitting"] } })
        .select("_id title company appliedAt createdAt status")
        .sort({ updatedAt: -1 })
        .lean();
    // A better reading of the mail: everything is read again, and counts built on the old reading are started over.
    if (Number(link.rules || 0) < RULES) {
        const applied = new Set([...liJobs.filter((j) => j.applied), ...autopilotApps].map((j) => String(j._id)));
        for (const e of await LiEmailEvent.find({ owner, resolvedAt: null }).select("jobId").lean()) if (!applied.has(String(e.jobId))) await LiEmailEvent.updateOne({ _id: e._id }, { $set: { resolvedAt: new Date(now()) } });
        await LiGmailLink.updateOne({ _id: link._id }, { $set: { rules: RULES, seenMessageIds: [], historyPageToken: "", rejectedCount: 0, rejectedJobIds: [] } });
        Object.assign(link, { rules: RULES, seenMessageIds: [], historyPageToken: "", rejectedCount: 0, rejectedJobIds: [] });
    }
    const jobs = [...liJobs, ...autopilotApps.map((a) => ({ ...a, autopilot: true, applied: true }))];
    if (!jobs.length) {
        await LiGmailLink.updateOne({ _id: link._id }, { $set: { lastScanAt: new Date(now()), lastSuccessAt: new Date(now()), lastError: "" } });
        return { scanned: 0, importantAdded: 0, rejectedAdded: 0, message: "No jobs with a company name are available to match yet." };
    }

    const user = await User.findById(owner);
    if (!user) {
        const error = new Error("Stashr account was not found.");
        error.status = 404;
        throw error;
    }
    const secrets = gmail.open(await user.getDataKey(), link.enc);
    if (!secrets.refreshToken || secrets.broken) {
        const error = new Error("Gmail access is missing. Reconnect Gmail.");
        error.status = 401;
        error.code = "reauth";
        throw error;
    }
    const token = await gmail.accessToken(secrets.refreshToken, fetchFn);
    const query = gmailQuery();
    const ids = [];
    // New mail first, every time; then carry on back through the older mail from where the last scan stopped.
    const newest = await googleGet(fetchFn, token, "/messages?maxResults=" + MESSAGE_LIMIT + "&q=" + encodeURIComponent(query));
    ids.push(...(newest.messages || []).map((message) => String(message.id || "")).filter(Boolean));
    let pageToken = String(link.historyPageToken || newest.nextPageToken || "");
    for (let page = 0; pageToken && page < MAX_PAGES - 1; page++) {
        const path = "/messages?maxResults=" + MESSAGE_LIMIT + "&q=" + encodeURIComponent(query) +
            "&pageToken=" + encodeURIComponent(pageToken);
        const listed = await googleGet(fetchFn, token, path);
        ids.push(...(listed.messages || []).map((message) => String(message.id || "")).filter(Boolean));
        pageToken = String(listed.nextPageToken || "");
        if (!pageToken) break;
    }
    const seen = new Set(link.seenMessageIds || []);
    const unread = [...new Set(ids)].filter((id) => !seen.has(id));
    const uniqueIds = unread.slice(0, PER_SCAN);
    // The place in the older mail moves on only when everything listed has been looked at.
    const nextHistoryPageToken = unread.length > PER_SCAN ? String(link.historyPageToken || "") : pageToken;
    let scanned = 0, importantAdded = 0, rejectedAdded = 0;
    const handled = [];
    const rejectedJobIds = [];
    const knownRejectedJobs = new Set((link.rejectedJobIds || []).map((id) => String(id)));

    const remember = () => LiGmailLink.updateOne({ _id: link._id }, { $set: { seenMessageIds: [...new Set([...(link.seenMessageIds || []), ...handled])].slice(-SEEN_LIMIT) } });
    for (const messageId of uniqueIds) {
        const message = await googleGet(fetchFn, token, "/messages/" + encodeURIComponent(messageId) + "?format=full");
        const headers = headersOf(message.payload);
        const receivedAt = Number(message.internalDate) || Date.parse(headers.date) || now();
        const body = bodyOf(message.payload);
        const snippet = safeText(message.snippet, 700);
        const searchText = headers.subject + " " + snippet + " " + body;
        const job = matchJob(jobs, receivedAt, headers.from, searchText);
        scanned++;
        // Looked at, whatever it is: a scan cut short does not start over.
        handled.push(messageId);
        if (handled.length % SAVE_EVERY === 0) await remember();
        // What you wrote yourself is never news about an application.
        if (link.email && String(headers.from || "").toLowerCase().includes(link.email.toLowerCase())) continue;
        if (!job) continue;
        const note = async (eventType) => {
            const quiet = eventType === "rejected" || eventType === "confirmation";
            try {
                await LiEmailEvent.create({ owner, jobId: job._id, messageId, eventType, company: safeText(job.company, 100), jobTitle: safeText(job.title, 140), receivedAt: new Date(receivedAt),
                    ...(quiet ? {} : { subject: safeText(headers.subject, 180), snippet: safeText(snippet || body, 260), from: safeText(headers.from, 160) }) });
                return true;
            } catch (error) {
                if (error.code !== 11000) throw error;
                // Read again under newer rules: the stored kind follows the newer reading.
                await LiEmailEvent.updateOne({ owner, messageId }, { $set: { eventType }, ...(quiet ? { $unset: { subject: 1, snippet: 1, from: 1 } } : {}) });
                return false;
            }
        };
        if (job.autopilot) {
            const linked = await require("./jobs/emailLink").onEmail(owner, job, { messageId, subject: headers.subject, from: headers.from, snippet, body, receivedAt });
            if (linked.linked && linked.type && linked.type !== "rejected" && linked.type !== "confirmation") importantAdded++;
            if (linked.type === "rejected") rejectedAdded++;
            const kind = linked.type === "documents" ? "action" : linked.type;
            if (linked.linked && kind) await note(kind);
            continue;
        }

        const eventType = kindOf(headers.subject, snippet, body, headers.from);
        if (!eventType) continue;
        if (eventType === "rejected") {
            const rejectedJobId = String(job._id);
            if (!knownRejectedJobs.has(rejectedJobId)) {
                knownRejectedJobs.add(rejectedJobId);
                rejectedJobIds.push(job._id);
                rejectedAdded++;
            }
            await note(eventType);
            continue;
        }
        if (await note(eventType) && eventType !== "confirmation") importantAdded++;
    }

    await LiGmailLink.updateOne({ _id: link._id }, {
        $set: {
            lastScanAt: new Date(now()),
            lastSuccessAt: new Date(now()),
            lastError: "",
            historyPageToken: nextHistoryPageToken || "",
            seenMessageIds: [...new Set([...(link.seenMessageIds || []), ...handled])].slice(-SEEN_LIMIT)
        },
        ...(rejectedAdded ? { $inc: { rejectedCount: rejectedAdded }, $addToSet: { rejectedJobIds: { $each: rejectedJobIds } } } : {})
    });
    return { scanned, importantAdded, rejectedAdded, message: scanned ? "Gmail checked." : "No new matching messages." };
    } finally {
        await LiGmailLink.updateOne({ _id: link._id }, { $set: { scanLockUntil: null } });
    }
}

module.exports = { SCAN_EVERY_MS, RULES, runScan, classify, kindOf, matchJob, headersOf, bodyOf, gmailQuery };
