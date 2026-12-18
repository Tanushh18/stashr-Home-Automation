/*
 * Naukri auto-apply: the dispatcher for the Naukri app on the home tablet. It shares everything else with LinkedIn
 * (utils/linkedin.js): the jobs list (platform "naukri"), the answer model and your answers, Telegram questions, the run log,
 * and the tablet rules (one job at a time, WhatsApp and reminders first, nothing started right before one is due).
 * Naukri has no review page: a dry run (submit off) opens and reads each job and never presses Apply.
 */
const LiJob = require("../models/liJob");
const NkSettings = require("../models/nkSettings");
const automation = require("./homeAutomation");
const li = require("./linkedin");

const SEARCH_EVERY_MS = 15 * 60 * 1000;   // a search at most this often when nothing is in line
const APPLY_TIMEOUT_MS = 12 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const NK = { platform: "naukri" };

async function settingsOf(owner) {
    let s = await NkSettings.findOne({ owner }).lean();
    if (!s) s = await NkSettings.findOneAndUpdate({ owner }, { $setOnInsert: { owner } }, { upsert: true, returnDocument: "after" }).lean();
    // Version 4 (and any later save of a combined query): every saved search is one job role, searched one at a time.
    if (s && (Number(s.searchesVersion || 0) < 4 || (s.searches || []).some((x) => li.isCombined(x.keywords)))) {
        const was = Number(s.searchesVersion || 0);
        let list = s.searches || [];
        if (was < 3) list = list.map((x) => ({ ...x, location: "" }));          // version 3: searched everywhere
        list = li.splitSearches(list);
        if (was < 4) {
            // One time: the saved searches gain the default roles they lack.
            const have = new Set(list.map(li.searchKey));
            const configuredDefaults = NkSettings.schema.path("searches").defaultValue;
            const defaults = (typeof configuredDefaults === "function" ? configuredDefaults() : configuredDefaults) || [];
            list = [...list, ...defaults.filter((x) => !have.has(li.searchKey(x))).map((x) => ({ ...x, on: true }))];
        }
        const upgradedMinScore = Math.max(0.35, Number(s.minScore) || 0.35);
        await NkSettings.updateOne({ owner }, { $set: { searches: list, searchesVersion: 4, searchIndex: 0, minScore: upgradedMinScore } });
        s.minScore = upgradedMinScore;
        s.searchIndex = 0;
        s.searches = list;
        s.searchesVersion = 4;
    }
    // Version 5: same one-time reset as LinkedIn's (a search that read no card no longer rests its role).
    if (s && Number(s.searchesVersion || 0) === 4) {
        await NkSettings.updateOne({ owner }, { $set: { searchesVersion: 5, searchStats: {}, lastSearchAt: null } });
        s.searchesVersion = 5; s.searchStats = {}; s.lastSearchAt = null;
    }
    return s;
}

/** One dispatcher step for one account. -> { idle } | { applying } | { searching } */
async function tickOwner(owner, now = Date.now(), random = Math.random) {
    const s = await settingsOf(owner);
    for (const j of await LiJob.find({ owner, ...NK, status: "applying" }).lean()) {
        if (now - new Date(j.updatedAt).getTime() > APPLY_TIMEOUT_MS) {
            await LiJob.updateOne({ _id: j._id }, { $set: { status: j.attempts >= MAX_ATTEMPTS ? "failed" : "queued", result: "No answer from the tablet" }, $push: { events: { at: new Date(now), step: "timeout", note: "The tablet did not finish this one" } } });
        }
    }
    if (!s.enabled) return { idle: "off" };
    const local = automation.localParts(now, s.timezone);
    if (!li.inWindow(s, local.minutes) && !await require("./turns").grantedOutside(owner, "naukri", now)) return { idle: "outside the time window" };
    const done = await LiJob.countDocuments({ owner, ...NK, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } });
    const dailyLimit = Math.max(1, Number(s.dailyLimit) || 15);
    if (done >= dailyLimit) return { idle: "daily limit reached" };
    const applicationsLeft = dailyLimit - done;
    const minutesLeft = li.windowRemainingMinutes(s, local.minutes);
    const inGap = Boolean(s.nextAt && new Date(s.nextAt).getTime() > now);
    // Few jobs in line (LOW_LINE or fewer): the tablet searches again during the gap, so the line does not run dry.
    const minScore = Math.max(0.35, Number.isFinite(Number(s.minScore)) ? Number(s.minScore) : 0.35);
    const inLineQuery = { owner, ...NK, status: { $in: ["found", "queued"] } };
    const inLine = await LiJob.countDocuments(inLineQuery);
    const goodInLine = await LiJob.countDocuments({ ...inLineQuery, score: { $gte: Math.max(minScore, li.GOOD_MATCH_SCORE) } });
    const low = inLine <= li.LOW_LINE || goodInLine < li.MIN_GOOD_QUEUE;
    if (inGap && !low) return { idle: "waiting for the gap" };
    if (s.dryUntil && new Date(s.dryUntil).getTime() > now) return { idle: "few jobs lately: the tablet's time goes to the other systems" };
    if (!await require("./turns").mine(owner, "naukri", now)) return { idle: "the other systems' turn" };
    const tablet = await li.tabletOf(owner, now);
    if (!tablet) return { idle: "tablet offline" };
    if (li.tabletBusy(tablet, now)) return { idle: "tablet busy" };
    const soon = await li.whatsappDueSoon(owner, now);
    if (soon) return { idle: soon };

    // Search and apply on the spot (like LinkedIn's Easy Apply): the tablet reads the results list and applies to the cards that fit,
    // with no queue and no second search per job. Needs the Hub that has it (settings.browse is set once that Hub is installed).
    if (s.browse === true) {
        if (inGap) return { idle: "waiting for the gap" };
        return browseStep(owner, s, tablet, now);
    }
    const next = await LiJob.findOne({ owner, ...NK, status: "queued" }).sort({ updatedAt: 1 }).lean()
        || await LiJob.findOne({ owner, ...NK, status: "found", score: { $gte: minScore } }).sort({ score: -1, createdAt: 1 }).lean();
    // A gap with few jobs in line: search (every few minutes) instead of idling. Nothing to apply to: search, every 25 minutes.
    if (inGap) {
        const r = await searchStep(owner, s, tablet, now, li.LOW_LINE_SEARCH_MS);
        return r.searching ? r : { idle: "waiting for the gap" };
    }
    if (!next) return searchStep(owner, s, tablet, now, low ? li.LOW_LINE_SEARCH_MS : SEARCH_EVERY_MS);
    return applyNext(owner, s, tablet, next, now, random, minutesLeft, applicationsLeft);
}

/** The same key on the server and on the tablet: lower case title (40) and company (20) letters and digits only. */
function knownKey(title, company) {
    const f = (x, n) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, n);
    return `${f(title, 40)}|${f(company, 20)}`;
}

/** One browse turn: the next saved role is searched on the tablet, which applies to the cards that fit right there. */
async function browseStep(owner, s, tablet, now) {
    const searches = (s.searches || []).filter((x) => x.on !== false && x.keywords);
    if (!searches.length) return { idle: "no searches set" };
    const idx = Number(s.searchIndex) || 0;
    const pick = searches[idx % searches.length];
    if (!await automation.claim(`nk-browse:${owner}:${Math.floor(now / 60000)}`)) return { idle: "another server searches" };
    const myYears = Number(li.profileOf(await li.settingsOf(owner)).totalExperienceYears) || 0;
    // Jobs already handled (applied, sent to a company site, skipped): the tablet passes their cards without opening them, which used to eat most of a run.
    const known = (await LiJob.find({ owner, ...NK, status: { $in: ["applied", "applying", "needs_answer", "external", "skipped", "ready"] } }).sort({ updatedAt: -1 }).limit(600).select("title company").lean())
        .map((j) => knownKey(j.title, j.company));
    const entry = await automation.queue(tablet, "nk_search", { keywords: pick.keywords, location: pick.location || "", browse: true, submit: s.submit === true, myYears, known });
    if (!entry) return { idle: "the tablet's queue is full" };
    await NkSettings.updateOne({ owner }, { $set: { searchIndex: idx + 1, lastSearchAt: new Date(now), nextAt: new Date(now + li.gapMs(s)) } });
    return { searching: pick.keywords };
}

/** Sends the next Naukri search to the tablet, unless one was sent less than `every` ms ago. -> { searching } or { idle } */
async function searchStep(owner, s, tablet, now, every) {
    const searches = (s.searches || []).filter((x) => x.on !== false && x.keywords);
    if (!searches.length) return { idle: "no searches set" };
    if (s.lastSearchAt && now - new Date(s.lastSearchAt).getTime() < every) return { idle: "searched recently" };
    const pick = li.pickSearch(s, searches, now);
    // The key carries the last search's time: a weak search followed at once by the next role (lastSearchAt cleared by saveFound)
    // is not blocked by the time bucket the previous one fell in.
    const lastMs = s.lastSearchAt ? new Date(s.lastSearchAt).getTime() : 0;
    if (!await automation.claim(`nk-search:${owner}:${lastMs}:${Math.floor(now / 60000)}`)) return { idle: "another server searches" };
    const entry = await automation.queue(tablet, "nk_search", { keywords: pick.keywords, location: pick.location || "" });
    if (!entry) return { idle: "the tablet's queue is full" };
    await NkSettings.updateOne({ owner }, { $set: { searchIndex: Math.max(0, searches.indexOf(pick)) + 1, lastSearchAt: new Date(now) } });
    return { searching: pick.keywords };
}

/** Sends one job to the tablet to apply. -> { applying: id } or { idle: reason } */
async function applyNext(owner, s, tablet, next, now, random, minutesLeft, applicationsLeft) {
    if (!await automation.claim(`nk-apply:${next._id}:${next.attempts}:${Math.floor(now / 60000)}`)) return { idle: "another server took it" };
    const myYears = Number(li.profileOf(await li.settingsOf(owner)).totalExperienceYears) || 0;
    const entry = await automation.queue(tablet, "nk_apply", { jobId: String(next._id), title: next.title, company: next.company, search: li.searchToFind(next), location: next.searchLocation || "", submit: s.submit === true, myYears });
    if (!entry) return { idle: "the tablet's queue is full" };
    await LiJob.updateOne({ _id: next._id }, { $set: { status: "applying", commandId: entry.id }, $inc: { attempts: 1 }, $push: { events: { at: new Date(now), step: "sent_to_tablet", note: s.submit ? "Opening it in Naukri" : "Opening it in Naukri (dry run: Apply is not pressed)" } } });
    await NkSettings.updateOne({ owner }, { $set: { nextAt: new Date(now + li.nextApplicationGapMs(s, random, minutesLeft, applicationsLeft)) } });
    return { applying: String(next._id) };
}

/**
 * Fair turns on the one tablet: LinkedIn Easy Apply runs back to back and left Naukri no free moment. Easy gives way when Naukri
 * is ready and its last turn is older than Easy's last one. Safe against a stuck Naukri: after 8 minutes Easy goes on regardless.
 */
async function wantsTurn(owner, now, easyLastAt) {
    const s = await settingsOf(owner);
    if (!s.enabled || s.browse !== true) return false;
    if (s.dryUntil && new Date(s.dryUntil).getTime() > now) return false;
    const last = easyLastAt ? new Date(easyLastAt).getTime() : 0;
    if (!last || now - last > 8 * 60 * 1000) return false;
    if ((s.lastSearchAt ? new Date(s.lastSearchAt).getTime() : 0) > last) return false;     // Naukri went after Easy's last turn
    if (s.nextAt && new Date(s.nextAt).getTime() > now) return false;
    const local = automation.localParts(now, s.timezone);
    if (!li.inWindow(s, local.minutes)) return false;
    const done = await LiJob.countDocuments({ owner, ...NK, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } });
    return done < Math.max(1, Number(s.dailyLimit) || 15);
}

/** Naukri has work and may run now (on, in its hours, under the limit, not resting, not in its gap). -> { last } or null. */
async function canRun(owner, now = Date.now()) {
    const s = await settingsOf(owner);
    if (!s.enabled) return null;
    if (s.dryUntil && new Date(s.dryUntil).getTime() > now) return null;
    if (s.nextAt && new Date(s.nextAt).getTime() > now) return null;
    const local = automation.localParts(now, s.timezone);
    const done = await LiJob.countDocuments({ owner, ...NK, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } });
    if (done >= Math.max(1, Number(s.dailyLimit) || 15)) return null;
    return { last: s.lastSearchAt ? new Date(s.lastSearchAt).getTime() : 0, inSlot: li.inWindow(s, local.minutes) };
}

/** Company forms are in line and Naukri had the last turn: the forms go now (Naukri's tick gives way). Stuck-safe like wantsTurn. */
async function companyWantsTurn(owner, now, nkLastAt) {
    const nkLast = nkLastAt ? new Date(nkLastAt).getTime() : 0;
    if (!nkLast || now - nkLast > 8 * 60 * 1000) return false;
    const jt = require("./jobs/tablet");
    if (!await jt.formsWaiting(owner)) return false;
    const JobApplication = require("../models/jobApplication");
    const last = await JobApplication.findOne({ owner, tabletSentAt: { $ne: null } }).sort({ tabletSentAt: -1 }).select("tabletSentAt").lean();
    return !last || new Date(last.tabletSentAt).getTime() <= nkLast;
}

/** What a browse run found: two runs in a row that applied to nothing and sent no company-site link mean few jobs, and Naukri rests for 25 minutes. */
async function noteBrowse(owner, message, ok, now = Date.now()) {
    const m = /applied (\d+), company-site (\d+)/.exec(String(message || ""));
    const s = await settingsOf(owner);
    if (!m) return;
    const worked = Number(m[1]) + Number(m[2]) > 0;
    const empty = worked ? 0 : (Number(s.emptyRuns) || 0) + 1;
    const set = { emptyRuns: empty };
    if (empty >= 2) { set.dryUntil = new Date(now + 25 * 60 * 1000); set.emptyRuns = 0; }
    else if (worked) set.dryUntil = null;
    await NkSettings.updateOne({ owner }, { $set: set });
}

const lastStatus = new Map();
async function tickAll(now = Date.now()) {
    for (const owner of await NkSettings.distinct("owner", { enabled: true })) {
        try {
            const r = await tickOwner(owner, now);
            const text = r.idle ? r.idle : r.applying ? "applying" : r.searching ? `searching “${r.searching}”` : "";
            if (text && !/another server/.test(text) && lastStatus.get(String(owner)) !== text) {
                lastStatus.set(String(owner), text);
                await NkSettings.updateOne({ owner }, { $set: { lastStatus: text, lastStatusAt: new Date(now) } });
            }
        } catch (e) { console.log("[naukri] tick failed:", e.message); }
    }
}

module.exports = { knownKey, settingsOf, tickOwner, tickAll, wantsTurn, noteBrowse, canRun };
