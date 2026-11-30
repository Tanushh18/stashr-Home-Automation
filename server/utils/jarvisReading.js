/**
 * Smart Reading Mode: Jarvis never reads every line of mail, notifications, web pages or documents out loud. It ranks the items
 * (deadlines, money, security, family and today first), says a short natural summary, and keeps the full text so "read full
 * details" / "poora padho" reads it all, and "continue" / "aage" reads the next part. One-time codes are never read out.
 *
 * Kept in memory per owner for 30 minutes (the same life as a conversation). Pure helpers are exported for the tests.
 */
const KEEP_MS = 30 * 60 * 1000;
const CHUNK = 650;                        // about 30-40 seconds of speech per "read full details" / "continue"
const kept = new Map();                   // owner -> { title, text, offset, at }

/* ───────── what matters ───────── */

const PRIORITY = [
    [/\b(otp|one[- ]time|verification code|security alert|new sign[- ]?in|login attempt|password (reset|changed)|suspicious|fraud|unauthori[sz]ed)\b/i, 5, "security"],
    [/\b(overdue|due (today|tomorrow|on|by)|last date|deadline|expires?|expiring|final notice|payment (failed|due|declined)|bill (is )?due|emi|auto[- ]?debit)\b/i, 5, "deadline"],
    [/\b(interview|offer letter|shortlisted|selected|job offer|recruiter|application (viewed|status))\b/i, 4, "jobs"],
    [/\b(debited|credited|transaction|spent|refund|salary|upi|paid|payment received|rs\.?|inr|₹)\b/i, 3, "money"],
    [/\b(missed call|call from|calling|voicemail)\b/i, 3, "call"],
    [/\b(delivered|out for delivery|arriving today|shipped|order|parcel|courier)\b/i, 2, "delivery"],
    [/\b(meeting|invite|invitation|calendar|reminder|appointment|today|tomorrow|tonight)\b/i, 2, "time"],
    [/\b(urgent|important|asap|immediately|action required|please (reply|respond|confirm))\b/i, 3, "urgent"]
];
const NOISE = /\b(newsletter|unsubscribe|sale|% off|offer ends|deal of the day|promo|promotion|cashback offer|recommended for you|trending|daily digest|weekly digest|webinar|sponsored)\b/i;
const FAMILY = /\b(papa|mummy|mom|dad|parveen|mukta|maa|family|we three)\b/i;

/** "Your OTP is 482913" -> "Your OTP is a code": codes and card-like numbers are never spoken. Pure. */
function redact(text) {
    return String(text || "")
        .replace(/\b(otp|code|pin|passcode|verification)([^0-9\n]{0,24})\b\d{4,8}\b/gi, "$1$2a code")
        .replace(/\b\d{4,8}\b(?=[^.\n]{0,24}\b(otp|is your|verification|code)\b)/gi, "a code")
        .replace(/\b\d(?:[ -]?\d){11,18}\b/g, "a long number");
}

/** One item -> { score, why }. Pure. */
function scoreOf(item, now = Date.now()) {
    const text = `${item.title || ""} ${item.from || ""} ${item.text || ""} ${item.app || ""}`;
    let score = 0, why = "";
    for (const [re, w, tag] of PRIORITY) if (re.test(text) && w > score) { score = w; why = tag; }
    if (FAMILY.test(`${item.from || ""} ${item.title || ""}`)) { score += 2; why = why || "family"; }
    if (NOISE.test(text)) score -= 3;
    const at = Number(item.at ? new Date(item.at).getTime() : 0);
    if (at && now - at < 2 * 3600 * 1000) score += 1;          // the last two hours
    return { score, why };
}

/** Items sorted by what matters (stable for equal scores). Pure. */
function rank(items, now = Date.now()) {
    return (items || []).map((it, i) => ({ ...it, ...scoreOf(it, now), i })).sort((a, b) => b.score - a.score || a.i - b.i);
}

const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).replace(/[\s,;:.]+\S*$/, "") + "…" : t; };
const list = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;

/** How one item is said: "HDFC Bank about your card bill due on 5 December". Pure. */
function sayItem(it) {
    const who = clip(it.from || it.app || "", 40);
    const what = clip(redact(it.title || it.text || ""), 90);
    return who && what ? `${who}: ${what}` : who || what;
}

/**
 * A short spoken summary of a list (mail, notifications): the count, the 1-3 that matter, the rest by sender.
 * kind: "mail" | "notification" | "update". -> { summary, full } Pure.
 */
function summarizeList(kind, items, { now = Date.now(), max = 3, intro = "" } = {}) {
    const all = rank(items, now);
    const noun = kind === "mail" ? ["new mail", "new mails"] : kind === "notification" ? ["notification", "notifications"] : ["update", "updates"];
    if (!all.length) return { summary: kind === "mail" ? "No new mail." : kind === "notification" ? "No new notifications." : "Nothing new.", full: "" };
    const top = all.filter((x) => x.score >= 2).slice(0, max);
    const rest = all.filter((x) => !top.includes(x));
    const senders = [...new Set(rest.map((x) => clip(x.from || x.app || "", 24)).filter(Boolean))];
    const head = intro || `You have ${plural(all.length, noun[0], noun[1])}.`;
    let summary;
    if (top.length) {
        summary = `${head} ${top.length === 1 ? "The important one" : "The important ones"}: ${top.map(sayItem).join("; ")}.`;
        if (rest.length) summary += ` The rest ${rest.length === 1 ? "is" : "are"} from ${list(senders.slice(0, 3))}${senders.length > 3 ? ` and ${senders.length - 3} more` : ""}.`;
    } else {
        summary = `${head} Nothing urgent: ${list(all.slice(0, 3).map(sayItem))}${all.length > 3 ? `, and ${all.length - 3} more` : ""}.`;
    }
    if (all.length > top.length) summary += " Say “read full details” to hear all of them.";
    const full = all.map((x, i) => `${i + 1}. ${clip(x.from || x.app || "", 50)}${x.from || x.app ? ": " : ""}${clip(redact([x.title, x.text].filter(Boolean).join(". ")), 260)}`).join("\n");
    return { summary: summary.replace(/\s+/g, " ").trim(), full };
}

/** The first `n` sentences of a long text (when no model can summarise it). Pure. */
function leadSentences(text, n = 2) {
    const s = redact(String(text || "")).replace(/\s+/g, " ").trim();
    const parts = s.match(/[^.!?]+[.!?]+(\s|$)/g) || [s];
    return parts.slice(0, n).join("").trim().slice(0, 400);
}

/* ───────── "read full details", "continue" ───────── */

/** Keeps the full text for "read full details". */
function keep(owner, title, text, now = Date.now()) {
    const t = String(text || "").trim();
    if (!t) return;
    kept.set(String(owner), { title: String(title || "").slice(0, 80), text: t.slice(0, 20000), offset: 0, at: now });
}

/** The next part of what was kept, cut at a sentence or line end. -> { text, more } | null Pure apart from the map. */
function next(owner, { restart = false, now = Date.now() } = {}) {
    const k = kept.get(String(owner));
    if (!k || now - k.at > KEEP_MS) { kept.delete(String(owner)); return null; }
    if (restart) k.offset = 0;
    if (k.offset >= k.text.length) return { text: "", more: false, done: true };
    let end = Math.min(k.text.length, k.offset + CHUNK);
    if (end < k.text.length) {
        const slice = k.text.slice(k.offset, end);
        const cut = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". "), slice.lastIndexOf("? "), slice.lastIndexOf("! "));
        if (cut > CHUNK * 0.4) end = k.offset + cut + 1;
    }
    const text = k.text.slice(k.offset, end).trim();
    k.offset = end;
    k.at = now;
    return { text, more: k.offset < k.text.length, title: k.title };
}

function has(owner, now = Date.now()) { const k = kept.get(String(owner)); return Boolean(k && now - k.at <= KEEP_MS); }
function clear(owner) { kept.delete(String(owner)); }

const READ_FULL = /\b(read|tell|give|show|sunao|batao|padho|bolo)\b.*\b(full|complete|whole|entire|everything|all of (it|them)|poora|pura|poori|puri|saara|sara|details?)\b|\b(full|complete|poore|poori|pura|poora|puri)\s+(details?|text|mail|mails|list|message|messages|notifications?|baat|story)\b|^\s*(details|more details|in detail|tell me more|read it( all)?( out)?|read them( all)?|read all|poora padho|pura padho|details batao|detail (me|mein) batao|aur detail)\s*[.!?]?\s*$/i;
const CONTINUE = /^\s*(ok(ay)?\s+)?(continue|go on|keep going|carry on|next part|read more|more|aage|aage bolo|aage padho|aur|aur batao|aur padho|phir|then)\s*[.!?]?\s*$/i;

/** "read full details" -> "full"; "continue" -> "more"; else "". Pure. */
function readIntent(text) {
    const t = String(text || "").trim();
    if (!t || t.split(/\s+/).length > 9) return "";
    if (CONTINUE.test(t)) return "more";
    if (READ_FULL.test(t)) return "full";
    return "";
}

/* ───────── research answers: a short spoken answer, the details kept ───────── */

const MARK = /\n?\s*DETAILS\s*:\s*/i;
/**
 * Wraps a streaming onText so only the part before "DETAILS:" is spoken. -> { push, spoken(), details() } Pure apart from the
 * callback. A possible half-written marker at the end is held back until the next piece shows what it is.
 */
function gate(onText) {
    let all = "", sent = 0, cut = -1;
    const HOLD = 10;
    return {
        push(piece) {
            all += String(piece || "");
            if (cut < 0) { const m = MARK.exec(all); if (m) cut = m.index; }
            const limit = cut >= 0 ? cut : Math.max(sent, all.length - HOLD);
            if (limit > sent) { if (onText) onText(all.slice(sent, limit)); sent = limit; }
        },
        end() { if (cut < 0 && all.length > sent) { if (onText) onText(all.slice(sent)); sent = all.length; } },
        spoken() { return (cut >= 0 ? all.slice(0, cut) : all).trim(); },
        details() { if (cut < 0) return ""; return all.slice(cut).replace(MARK, "").trim(); }
    };
}

/**
 * A long text (a web page, a document) -> a short spoken summary. With `brain` (jarvisLLM.chat), the model writes 2-3 sentences;
 * without one, or when it fails, the first sentences. -> summary text
 */
async function summarizeText(text, { brain = null, title = "", maxTokens = 180 } = {}) {
    const body = redact(String(text || "")).replace(/\s+/g, " ").trim().slice(0, 9000);
    if (!body) return "";
    if (brain) {
        try {
            const out = await brain({
                messages: [
                    { role: "system", content: "Summarise for someone listening, not reading: 2 or 3 short plain sentences, the key facts first, then any deadline, amount or action needed. No lists, no markdown, never read out codes or passwords." },
                    { role: "user", content: `${title ? `Title: ${title}\n` : ""}${body}` }
                ],
                tools: [], maxTokens, tier: "chat"
            });
            const s = String((out && out.content) || "").replace(/\*\*|__|`/g, "").replace(/^\s*[-*•]\s+/gm, "").trim();
            if (s) return s.slice(0, 600);
        } catch { /* the lead sentences below */ }
    }
    return leadSentences(body, 3);
}

/** A web page -> { title, text } of its readable words (scripts, styles and menus dropped). Pure. */
function pageText(html) {
    const h = String(html || "");
    const title = ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(h) || [])[1] || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const body = h.replace(/<(script|style|noscript|svg|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<(br|p|div|li|h[1-6]|tr)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.split(" ").length >= 6).join("\n");
    return { title: title.replace(/&amp;/g, "&"), text: body.slice(0, 30000) };
}

/* ───────── reading a public page safely ───────── */

/** True for loopback, private, link-local, CGNAT, multicast and other non-public addresses (IPv4 and IPv6). Pure. */
function privateAddress(ip) {
    const a = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
    if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) {
        const [x, y] = a.split(".").map(Number);
        return x === 0 || x === 10 || x === 127 || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 198 && (y === 18 || y === 19)) || x >= 224;
    }
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a);
}

/**
 * GET a public https page for "read this page": every hop's host must resolve only to public addresses (no Stashr server, no
 * cloud metadata, no home network), at most 3 redirects, 10 s, 1.5 MB. -> the HTML text. Throws a sentence Jarvis can say.
 */
async function safeFetch(url, { fetchImpl = fetch, lookup = require("dns").promises.lookup, maxBytes = 1500000 } = {}) {
    let u = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
        if (u.protocol !== "https:") throw new Error("I only read https pages");
        const host = u.hostname.replace(/^\[|\]$/g, "");
        if (/^(localhost|.*\.local|.*\.internal|.*\.localdomain)$/i.test(host)) throw new Error("I only read public web pages");
        const addrs = await lookup(host, { all: true }).catch(() => []);
        if (!addrs.length || addrs.some((x) => privateAddress(x.address))) throw new Error("I only read public web pages");
        const r = await fetchImpl(u.toString(), { headers: { "User-Agent": "Mozilla/5.0 (StashrJarvis)", Accept: "text/html,text/plain" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
        if (r.status >= 300 && r.status < 400 && r.headers && r.headers.get && r.headers.get("location")) { u = new URL(r.headers.get("location"), u); continue; }
        if (!r.ok) throw new Error(`that page answered ${r.status}`);
        const text = await r.text();
        return text.slice(0, maxBytes);
    }
    throw new Error("that page redirects too many times");
}

module.exports = { privateAddress, safeFetch, redact, rank, scoreOf, summarizeList, leadSentences, keep, next, has, clear, readIntent, gate, summarizeText, pageText, sayItem, KEEP_MS, CHUNK };
