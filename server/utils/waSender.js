/**
 * The WhatsApp sender. Stashr decides who gets a message and when; the tablet (Stashr Hub) only opens the chat and presses
 * Send. The minute sweep calls tickAll(); each message is claimed in the database first, so two servers sharing one
 * database never queue the same one twice. A message counts as sent only when the tablet's result says so.
 */
const mongoose = require("mongoose");
const HomeDevice = require("../models/homeDevice");
const WaSettings = require("../models/waSettings");
const WaSheet = require("../models/waSheet");
const WaRecipient = require("../models/waRecipient");
const WaSend = require("../models/waSend");
const automation = require("./homeAutomation");
const waLeads = require("./waLeads");
const WaLink = require("../models/waLink");
const home = require("./home");
const steps = require("./waSteps");

const QUEUED_GIVE_UP_MS = 6 * 60 * 1000;     // a message the tablet never answered is marked failed after this
const HELD_MAX_MS = 12 * 60 * 60 * 1000;     // a message still waiting in the tablet's queue (never picked up) keeps its place this long
const MAX_ATTEMPTS = 2;                      // tries per person for a failure that is not "not on WhatsApp"

/** "9810012345", "+91 98100 12345" or "09810012345" -> "919810012345". null when it cannot be a mobile number. */
function normalizePhone(raw) {
    const d = String(raw || "").replace(/\D/g, "");
    if (d.length === 10) return `91${d}`;
    if (d.length === 11 && d.startsWith("0")) return `91${d.slice(1)}`;
    if (d.length >= 12 && d.length <= 14) return d;
    return null;
}

const minutesOf = (hhmm) => automation.toMinutes(hhmm);

/** Minutes in the sending window (to is later than from, same day). */
function windowMinutes(s) {
    const a = minutesOf(s.from), b = minutesOf(s.to);
    return a !== null && b !== null && b > a ? b - a : 0;
}

/** True when `minutes` (since midnight, local) is inside the window. */
function inWindow(s, minutes) {
    const a = minutesOf(s.from), b = minutesOf(s.to);
    return a !== null && b !== null && minutes >= a && minutes < b;
}

/**
 * Minutes to wait after a message. The daily limit is spread over the window (window / limit), jittered by 25%, then held
 * between the gap limits (6 to 12 minutes by default). `random` is injectable so it can be tested.
 */
function nextGapMinutes(s, random = Math.random) {
    const gapMin = Math.max(1, Number(s.gapMin) || 6);
    const gapMax = Math.max(gapMin, Number(s.gapMax) || 12);
    const win = windowMinutes(s);
    const limit = Math.max(1, Number(s.dailyLimit) || 1);
    const base = win > 0 ? win / limit : (gapMin + gapMax) / 2;
    const jitter = base * (0.75 + random() * 0.5);
    return Math.min(gapMax, Math.max(gapMin, jitter));
}

const ACCOUNTS = ["business", "normal"];
/** The WhatsApps allowed to send (at least one: Business when both are switched off by mistake). */
function accountsOn(s) {
    const on = [];
    if (s.useBusiness !== false) on.push("business");
    if (s.useNormal !== false) on.push("normal");
    return on.length ? on : ["business"];
}

/** Today's WhatsApp Business share (0..1): a random point in [splitMin, splitMax] percent, drawn once a day. */
function drawShare(s, random = Math.random) {
    const lo = Math.min(100, Math.max(0, Number(s.splitMin) || 0)), hi = Math.min(100, Math.max(lo, Number(s.splitMax) || lo));
    return Math.round(lo + random() * (hi - lo));
}

/**
 * Which WhatsApp sends the next message. Messages go out in runs of 1 to 3 from one account (never more than 3 in a row), then the other takes over; the
 * share (WhatsApp Business percent of today's messages) steers which account is next and breaks a run that has pushed
 * one account too far ahead. Pure: `counts` is today's messages per account, `run` the current run, `random` is injectable.
 * Returns { account, run: { account, left } } where left is how many more of this run are planned.
 */
function chooseAccount({ settings: s, counts, run, sharePct, random = Math.random }) {
    const on = accountsOn(s);
    if (on.length === 1) return { account: on[0], run: { account: on[0], left: 0, streak: 0 } };
    const biz = counts.business || 0, nor = counts.normal || 0, n = biz + nor;
    const share = Math.min(100, Math.max(0, Number(sharePct))) / 100;
    const d = share * (n + 1) - biz;                               // > 0: Business is behind its share, < 0: ahead of it
    // The day's share is fixed up front: of today's daily limit, Business gets round(limit x share) messages and normal WhatsApp the rest.
    const limit = Math.max(0, Number(s.dailyLimit) || 0);
    if (limit > 0) {
        const bizQuota = Math.round(limit * share), norQuota = limit - bizQuota;
        if (biz >= bizQuota && nor < norQuota) return { account: "normal", run: { account: "normal", left: 0, streak: run && run.account === "normal" ? (Number(run.streak) || 0) + 1 : 1 } };
        if (nor >= norQuota && biz < bizQuota) return { account: "business", run: { account: "business", left: 0, streak: run && run.account === "business" ? (Number(run.streak) || 0) + 1 : 1 } };
    }
    const cur = run && ACCOUNTS.includes(run.account) ? run.account : "";
    const streak = cur ? Number(run.streak) || 1 : 0;              // messages in a row from `cur` so far (never more than 3)
    if (cur && run.left > 0 && streak < 3) {
        const pushedFar = cur === "business" ? d < -1.5 : d > 1.5;
        if (!pushedFar) return { account: cur, run: { account: cur, left: run.left - 1, streak: streak + 1 } };
    }
    let next;
    if (cur && streak >= 3) next = cur === "business" ? "normal" : "business";          // three in a row: the other one's turn
    else if (d > 0.5) next = "business";
    else if (d < -0.5) next = "normal";
    else next = cur === "business" ? "normal" : cur === "normal" ? "business" : (random() * 100 < share * 100 ? "business" : "normal");
    const len = 1 + Math.floor(random() * 3);                      // 1 to 3 in a row
    return { account: next, run: { account: next, left: len - 1, streak: next === cur ? streak + 1 : 1 } };
}

/** Today's messages per account (older rows without an account were all Business). */
async function accountCounts(owner, day) {
    const rows = await WaSend.aggregate([{ $match: { owner, day, kind: "scheduled", status: { $in: ["queued", "sent"] } } }, { $group: { _id: { $ifNull: ["$account", "business"] }, n: { $sum: 1 } } }]);
    const out = { business: 0, normal: 0 };
    for (const r of rows) out[r._id === "normal" ? "normal" : "business"] += r.n;
    return out;
}

async function settingsOf(owner) {
    const found = await WaSettings.findOne({ owner }).lean();
    if (found) return found;
    try { return (await WaSettings.create({ owner })).toObject(); }
    catch (e) { return WaSettings.findOne({ owner }).lean(); }
}

/** The tablet that sends: an online Stashr Hub for this account. */
async function tabletOf(owner, now = Date.now()) {
    const hubs = await HomeDevice.find({ owner, kind: "hub", online: true }).lean();
    return hubs.find((d) => (d.status || {}).agent === "stashr-hub" && home.isOnline(d, now)) || null;
}

/**
 * Only these failures mean WhatsApp certainly did not send the message, so the person can safely go back in line.
 * Anything else (no answer, "pressed Send but WhatsApp did not confirm") might have sent it: trying again could
 * message the same person twice, so those are marked failed and wait for you.
 */
const SAFE_TO_RETRY = /before pressing send|accessibility settings|not installed|another message is being sent|could not save the picture|picture is not available|not a valid number|nothing to send/i;
const safeToRetry = (message) => SAFE_TO_RETRY.test(String(message || ""));

/** Messages the tablet never answered. If the tablet never picked the command up, the person goes back in line; if it did, the message may have gone out, so it is marked failed (never retried by itself). */
async function expireQueued(owner, now = Date.now()) {
    const stale = await WaSend.find({ owner, status: "queued", queuedAt: { $lt: new Date(now - QUEUED_GIVE_UP_MS) } }).lean();
    for (const s of stale) {
        let picked = true;
        if (s.device && s.commandId) {
            const d = await HomeDevice.findOne({ _id: s.device, "commands.id": s.commandId }, { "commands.$": 1 }).lean();
            picked = Boolean(d && d.commands && d.commands[0] && d.commands[0].status !== "pending");
            // Still waiting in the tablet's queue while the tablet is offline: it keeps its place (up to HELD_MAX_MS) and goes when the
            // tablet is back. Otherwise it is taken off the tablet's queue, so it can never go out after being marked failed.
            if (!picked && now - new Date(s.queuedAt).getTime() < HELD_MAX_MS && !(await tabletOf(owner, now))) continue;
            if (!picked) await HomeDevice.updateOne({ _id: s.device }, { $set: { "commands.$[c].status": "failed", "commands.$[c].result": "Waited too long in the queue" } }, { arrayFilters: [{ "c.id": s.commandId, "c.status": "pending" }] });
        }
        await finishSend(s._id, false, picked ? "No answer from the tablet after it took the message (it may have been sent: check WhatsApp)" : "The tablet never picked the message up. Before pressing Send", now, picked ? null : "never");
    }
}

/**
 * Records the tablet's answer for one message. A number that is not on WhatsApp is skipped for good; any other failure
 * puts the person back in line once, then marks them failed. Returns the updated send, or null when it was already done.
 */
async function finishSend(sendId, ok, message, now = Date.now(), special = null) {
    const send = await WaSend.findOneAndUpdate({ _id: sendId, status: "queued" },
        { $set: { status: ok ? "sent" : "failed", result: String(message || "").slice(0, 200), doneAt: new Date(now) } }, { new: true });
    if (!send) return null;
    const withImage = Boolean(send.imageIndex > 0 || (send.steps || []).some((x) => x.key === "picked" && /picture \d/.test(x.note || "")));
    const got = special === "never" ? steps.neverDelivered(withImage) : steps.fromAnswer(Boolean(ok), message, { withImage });
    // An answer means the tablet did receive it, even when its report and its answer came together.
    const delivered = (send.steps || []).some((x) => x.key === "delivered") || special === "never" ? [] : [steps.step("delivered", "ok")];
    await addSteps(send._id, [...delivered, ...got.steps], now, ok ? "" : got.where);
    if (send.kind === "document") {
        try { await require("./shineIdDelivery").onSendFinished(send, now); }
        catch (error) { console.warn("[shine-ids] could not update delivery status:", error.message); }
    }
    if (!send.recipient) return send;                               // a test to a number: no list entry to update
    if (ok) {
        await WaRecipient.updateOne({ _id: send.recipient }, { $set: { status: "sent", sentAt: new Date(now), error: "" } });
        waLeads.writeBack(send.owner, 3).catch(() => {});             // the mark goes to We Three right away; a failure is retried by the sweep
        return send;
    }
    const notOnWhatsApp = /not on whatsapp|isn't on whatsapp|invalid/i.test(String(message || ""));
    const r = await WaRecipient.findById(send.recipient).lean();
    if (!r) return send;
    const again = !notOnWhatsApp && safeToRetry(message) && (r.attempts || 0) < MAX_ATTEMPTS;
    await WaRecipient.updateOne({ _id: r._id }, { $set: { status: notOnWhatsApp ? "skipped" : again ? "pending" : "failed", error: String(message || "").slice(0, 200) } });
    if (notOnWhatsApp) waLeads.writeBack(send.owner, 3).catch(() => {});
    return send;
}

/** The next person to message: sheets are served in turn (the one with the fewest sends today first), within each sheet's own limit. */
async function pickRecipient(owner, day) {
    const sheets = await WaSheet.find({ owner, enabled: true }).lean();
    const ranked = [];
    for (const sh of sheets) {
        const today = await WaSend.countDocuments({ owner, sheet: sh._id, day, status: { $in: ["queued", "sent"] }, kind: "scheduled" });
        if (sh.dailyLimit > 0 && today >= sh.dailyLimit) continue;
        ranked.push({ sh, today });
    }
    ranked.sort((a, b) => a.today - b.today);
    for (const { sh } of ranked) {
        for (let tries = 0; tries < 20; tries++) {
            const r = await WaRecipient.findOneAndUpdate({ owner, sheet: sh._id, status: "pending" },
                { $set: { status: "queued", queuedAt: new Date() }, $inc: { attempts: 1 } }, { sort: { order: 1, _id: 1 }, new: true });
            if (!r) break;
            // Never the same number twice, even when it is in two sheets.
            const dup = await WaRecipient.exists({ owner, phone: r.phone, _id: { $ne: r._id }, status: { $in: ["queued", "sent"] } });
            if (dup) { await WaRecipient.updateOne({ _id: r._id }, { $set: { status: "skipped", error: "Already messaged from another list" } }); continue; }
            return { sheet: sh, recipient: r };
        }
    }
    return null;
}

/** Every picture of a sheet, the older single `image` included. */
function imagesOf(sheet) {
    const list = (sheet && Array.isArray(sheet.images) ? sheet.images : []).filter((i) => i && i.data);
    if (!list.length && sheet && sheet.image) return [{ data: sheet.image, mime: sheet.imageType || "image/jpeg" }];
    return list;
}

/** The text for one person: one of the sheet's messages at random, {name} filled in. */
function textFor(sheet, recipient, random = Math.random) {
    const list = (sheet.texts || []).filter((t) => String(t || "").trim());
    if (!list.length) return "";
    const raw = list[Math.min(list.length - 1, Math.floor(random() * list.length))];
    const first = String(recipient.name || "").trim().split(/\s+/)[0] || "";
    return raw.replace(/\{name\}/gi, first).replace(/[ \t]+([,.!?])/g, "$1").replace(/[ \t]{2,}/g, " ").replace(/ +\n/g, "\n").trim().slice(0, 900);
}

/** Adds steps to a send's timeline (each stamped with the time). */
async function addSteps(sendId, list, now = Date.now(), where = "") {
    if (!list.length) return;
    const at = new Date(now);
    const set = where ? { failedWhere: where } : {};
    await WaSend.updateOne({ _id: sendId }, { $push: { steps: { $each: list.map((x) => ({ ...x, at })) } }, ...(where ? { $set: set } : {}) });
}

/** The tablet fetched these commands: the "delivered" step of every WhatsApp message among them. */
async function onDelivered(commandIds, now = Date.now()) {
    const ids = (commandIds || []).filter(Boolean);
    if (!ids.length) return;
    await WaSend.updateMany({ commandId: { $in: ids }, status: "queued", "steps.key": { $ne: "delivered" } },
        { $push: { steps: { key: "delivered", label: steps.LABELS.delivered, state: "ok", note: "", at: new Date(now) } } });
}

/** Queues one message on the tablet and records it. Returns the send, or null when the tablet queue refused it. */
async function dispatch({ owner, tablet, sheet, recipient, phone, name, text, kind, day, now, account = "business", archiveAfter = true, group = "", document = null, random = Math.random }) {
    const pictures = imagesOf(sheet);
    const imageIndex = pictures.length ? Math.min(pictures.length - 1, Math.floor(random() * pictures.length)) : 0;
    const send = await WaSend.create({
        owner, sheet: sheet && sheet._id, recipient: recipient && recipient._id, phone, name: name || "", text, kind, day,
        device: tablet._id, queuedAt: new Date(now), imageIndex, account,
        ...(document ? {
            driveFileId: document.driveFileId, fileName: document.fileName, mimeType: document.mimeType,
            deliveryBatchId: document.deliveryBatchId, deliveryItemId: document.deliveryItemId
        } : {})
    });
    const pickedNote = document
        ? (account === "normal" ? "WhatsApp" : "WhatsApp Business") + ": " + (name || phone) + ", document " + document.fileName
        : (account === "normal" ? "WhatsApp" : "WhatsApp Business") + ": " + (name || phone) + (pictures.length ? ", picture " + (imageIndex + 1) + " of " + pictures.length : ", no picture");
    await addSteps(send._id, [steps.step("picked", "ok", pickedNote)], now);
    // Persist the send ID before the tablet can poll the command, so a very fast acknowledgement cannot beat the batch link.
    if (document && document.deliveryBatchId && document.deliveryItemId) {
        const linked = await require("../models/ShineIdDelivery").updateOne(
            { _id: document.deliveryBatchId, processing: true, "items.key": document.deliveryItemId },
            { $set: {
                "items.$.status": "queued", "items.$.sendId": String(send._id), "items.$.queuedAt": new Date(now),
                currentSendId: String(send._id), processing: false, status: "sending"
            } }
        );
        if (!linked.matchedCount) throw new Error("The document delivery batch is no longer active.");
    }
    // Lead sheets: a normal WhatsApp chat is archived after the message. Reminders and ID documents keep it where it is.
    const entry = await automation.queue(tablet, "send_wa", {
        phone, text, sendId: String(send._id), image: pictures.length > 0, document: Boolean(document),
        ...(document ? { fileName: document.fileName, mimeType: document.mimeType } : {}),
        account, ...(archiveAfter ? {} : { archive: false }), ...(group ? { group } : {})
    }, { priority: kind === "reminder" || kind === "document" ? 0 : 2 });
    if (!entry) {
        await addSteps(send._id, [steps.step("queued", "failed", "The tablet's queue is full.")], now, "server");
        await WaSend.updateOne({ _id: send._id }, { $set: { status: "failed", result: "The tablet queue is full", doneAt: new Date(now) } });
        if (recipient) await WaRecipient.updateOne({ _id: recipient._id }, { $set: { status: "pending" }, $inc: { attempts: -1 } });
        return null;
    }
    await WaSend.updateOne({ _id: send._id }, { $set: { commandId: entry.id } });
    if (recipient) await WaRecipient.updateOne({ _id: recipient._id }, { $set: { account } });
    await addSteps(send._id, [steps.step("queued", "ok", "Tablet " + (tablet.name || "Hub"))], now);
    return send;
}

/** One minute of the sender for one account. Returns what it did, so tests and the website can show it. */
async function tickOwner(owner, now = Date.now(), random = Math.random) {
    const s = await settingsOf(owner);
    const local = automation.localParts(now, s.timezone);
    // Messages the tablet never answered are closed whether or not sending is on: one left "queued" when sending was switched
    // off would otherwise hold back every reminder and LinkedIn for good (they all wait for the WhatsApp line to be empty).
    await expireQueued(owner, now);
    const note = async (status, extra = {}) => { await WaSettings.updateOne({ owner }, { $set: { status, lastTickAt: new Date(now), ...extra } }); return { did: "wait", status }; };
    const tablet = await tabletOf(owner, now);
    if (tablet && (tablet.commands || []).some((c) => home.priorityOfCommand(c) <= 1
        && (c.status === "pending" || c.status === "sent"))) return note("Waiting for reminders, tasks and LinkedIn priority work");
    // The nightly report is part of P3 WhatsApp sender work and cannot jump ahead of tasks or applications.
    if (!(await WaSend.exists({ owner, status: "queued" })) && tablet
        && (await automation.claim(`warep:${owner}:${Math.floor(now / 30000)}`))) {
        const rep = await reportTick(owner, s, local, now, tablet);
        if (rep) return { did: "report", send: rep };
    }
    if (!s.enabled) return note("Off");
    if (await WaSend.exists({ owner, status: "queued" })) return note("Waiting for the tablet to finish a message");
    if (!s.testMode) {
        if (!inWindow(s, local.minutes)) return note(`Outside ${s.from} to ${s.to}`);
        const sent = await WaSend.countDocuments({ owner, day: local.date, status: { $in: ["queued", "sent"] }, kind: "scheduled" });
        if (sent >= s.dailyLimit) return note(`Done for today (${sent} of ${s.dailyLimit})`);
        if (s.nextDueAt && new Date(s.nextDueAt).getTime() > now) return note(`Next message at ${new Date(s.nextDueAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: s.timezone })}`);
    }
    if (!tablet) return note("The tablet is offline");
    if (!s.testMode && await require("./jobs/tablet").formsWaiting(owner)) return note("Waiting for company application forms");
    if (!(await automation.claim(`wa:${owner}:${Math.floor(now / 30000)}`))) return { did: "wait", status: "claimed elsewhere" };
    const picked = await pickRecipient(owner, local.date);
    if (!picked) return note("Nobody is left to message");
    const text = textFor(picked.sheet, picked.recipient, random);
    if (!text && !imagesOf(picked.sheet).length) {
        await WaRecipient.updateOne({ _id: picked.recipient._id }, { $set: { status: "pending" }, $inc: { attempts: -1 } });
        return note(`"${picked.sheet.name}" has no message or picture yet`);
    }
    // Which WhatsApp: today's Business share (drawn once a day), runs of 1 to 3 from one account, then the other.
    let sharePct = s.sharePct;
    if (s.shareDay !== local.date || !(sharePct >= Math.min(Number(s.splitMin) || 0, Number(s.splitMax) || 0) && sharePct <= Math.max(Number(s.splitMin) || 0, Number(s.splitMax) || 0))) { sharePct = drawShare(s, random); await WaSettings.updateOne({ owner }, { $set: { shareDay: local.date, sharePct } }); }
    const route = chooseAccount({ settings: s, counts: await accountCounts(owner, local.date), run: { account: s.runAccount, left: s.runLeft, streak: s.runStreak }, sharePct, random });
    const send = await dispatch({ owner, tablet, sheet: picked.sheet, recipient: picked.recipient, phone: picked.recipient.phone, name: picked.recipient.name, text, kind: "scheduled", day: local.date, now, account: route.account, random });
    if (!send) return note("The tablet queue is full");
    await WaSettings.updateOne({ owner }, { $set: { runAccount: route.run.account, runLeft: route.run.left, runStreak: route.run.streak } });
    const gap = s.testMode ? 0.25 : nextGapMinutes(s, random);
    await WaSettings.updateOne({ owner }, { $set: { nextDueAt: new Date(now + gap * 60000), status: `Sent to the tablet (${route.account === "normal" ? "WhatsApp" : "Business"}): ${picked.recipient.name || picked.recipient.phone}`, lastTickAt: new Date(now) } });
    return { did: "queued", send, sheet: picked.sheet.name };
}

/**
 * When each sheet's next message goes out, for the website. Mirrors tickOwner and pickRecipient without changing anything:
 * the account-wide gate first (off, tablet offline, outside the window, done for today, waiting for the gap), then the order the
 * sheets are served in (the one with the fewest sends today first). Returns { next, sheets: { [id]: plan } } with plan { state, at, reason }.
 * state: "next" (this sheet is next), "later" (in turn, `at` is an estimate), "blocked" (reason says why).
 */
function schedulePlan({ settings: s, local, now, tablet, sentToday, waiting, sheets, today, pendingBy }) {
    const gateAt = (() => {
        if (s.testMode) return { at: now, why: "" };
        const from = minutesOf(s.from), to = minutesOf(s.to);
        if (from != null && to != null && local.minutes < from) return { at: now + (from - local.minutes) * 60000, why: `Opens at ${s.from}` };
        if (from != null && to != null && local.minutes >= to) return { at: now + (1440 - local.minutes + from) * 60000, why: `Today's window is over; opens tomorrow at ${s.from}` };
        if (sentToday >= s.dailyLimit && s.dailyLimit > 0) return { at: now + (1440 - local.minutes + (from || 0)) * 60000, why: `Done for today (${sentToday} of ${s.dailyLimit}); starts again tomorrow at ${s.from}` };
        return { at: Math.max(now, s.nextDueAt ? new Date(s.nextDueAt).getTime() : now), why: "" };
    })();
    let blocked = "";
    if (!s.enabled) blocked = "Sending is switched off";
    else if (!tablet) blocked = "The tablet is offline";
    else if (waiting) blocked = "Waiting for the tablet to finish a message";
    const avgGapMs = ((Number(s.gapMin) + Number(s.gapMax)) / 2) * 60000;
    const eligible = [];
    const plan = {};
    for (const sh of sheets) {
        const id = String(sh._id), n = today[id] || 0;
        const hasContent = (sh.texts || []).some((t) => String(t || "").trim()) || imagesOf(sh).length > 0 || Boolean(sh.image);
        if (!sh.enabled) plan[id] = { state: "blocked", reason: "This sheet is switched off, so it sends nothing" };
        else if (!hasContent) plan[id] = { state: "blocked", reason: "No message or picture yet" };
        else if (!(pendingBy[id] > 0)) plan[id] = { state: "blocked", reason: "Nobody left to message" };
        else if (sh.dailyLimit > 0 && n >= sh.dailyLimit) plan[id] = { state: "blocked", reason: `Its own daily limit is reached (${n} of ${sh.dailyLimit})` };
        else eligible.push({ id, n });
    }
    eligible.sort((a, b) => a.n - b.n);
    eligible.forEach(({ id }, i) => {
        const reason = blocked || gateAt.why;
        const at = gateAt.at + i * avgGapMs;
        plan[id] = i === 0 ? { state: "next", at, reason } : { state: "later", at, reason, after: i };
    });
    const first = eligible[0];
    const next = !first ? { state: "blocked", reason: blocked || "No sheet has anyone left to message", at: null }
        : { state: blocked ? "blocked" : "next", reason: blocked || gateAt.why, at: gateAt.at, sheet: first.id };
    return { next, sheets: plan };
}

async function tickAll(now = Date.now()) {
    const owners = await WaSettings.distinct("owner");           // every account: the nightly report also runs when sending was switched off
    for (const owner of owners) {
        try { await tickOwner(owner, now); } catch (e) { console.log("[wa] sender failed:", e.message); }
    }
    try { await require("./shineIdDelivery").tickAll(now); }
    catch (e) { console.log("[shine-ids] delivery sweep failed:", e.message); }
    // Marks that did not reach We Three yet are tried again, whether or not the sender is on.
    for (const owner of await WaLink.distinct("owner")) {
        try { await waLeads.writeBack(owner); } catch (e) { console.log("[wa] write-back failed:", e.message); }
        try { await waLeads.syncLinked(owner, normalizePhone); } catch (e) { console.log("[wa] We Three sync failed:", e.message); }
        try { await waLeads.deleteSweep(owner); } catch (e) { console.log("[wa] We Three delete failed:", e.message); }
    }
}

/** The tablet's answer for a command it ran. Called for every ack of a hub; ignores everything that is not a WhatsApp send. */
async function onAck(device, ack, now = Date.now()) {
    const cmd = (device.commands || []).find((c) => c.id === ack.id && c.type === "send_wa");
    if (!cmd) return null;
    // The tablet can acknowledge immediately after the queue write, before dispatch has persisted commandId.
    // The command's sendId is server-created and is checked against this owner and this paired device.
    const sendId = String(cmd.args && cmd.args.sendId || "");
    const send = await WaSend.findOne({ commandId: ack.id, status: "queued" }).lean()
        || (/^[a-f0-9]{24}$/.test(sendId)
            ? await WaSend.findOne({ _id: sendId, owner: device.owner, device: device._id, status: "queued" }).lean()
            : null);
    if (!send) return null;
    return finishSend(send._id, Boolean(ack.ok), ack.message, now);
}

/**
 * A message now, ignoring the window, the gap and the limit. With a phone (and optionally a text and an account) it is a message to
 * that number from the chosen WhatsApp ("custom" when you typed the text yourself, else a "test"); without a phone it is the next
 * person in line. The account defaults to the first WhatsApp that is switched on.
 */
async function sendTest(owner, { phone, sheetId, text: typed, account, now = Date.now() } = {}) {
    const s = await settingsOf(owner);
    const tablet = await tabletOf(owner, now);
    if (!tablet) { const e = new Error("The tablet is offline"); e.status = 409; throw e; }
    if (await WaSend.exists({ owner, status: "queued" })) { const e = new Error("A message is already being sent"); e.status = 409; throw e; }
    const local = automation.localParts(now, s.timezone);
    const acct = ACCOUNTS.includes(account) ? account : accountsOn(s)[0];
    if (phone) {
        const p = normalizePhone(phone);
        if (!p) { const e = new Error("That is not a valid mobile number"); e.status = 400; throw e; }
        const own = String(typed || "").trim().slice(0, 900);
        const sheet = !own && sheetId ? await WaSheet.findOne({ _id: sheetId, owner }).lean() : null;
        const text = own || (sheet ? textFor(sheet, { name: "" }) : "Test message from Stashr");
        return dispatch({ owner, tablet, sheet, recipient: null, phone: p, name: "", text, kind: own ? "custom" : "test", day: local.date, now, account: acct });
    }
    const picked = await pickRecipient(owner, local.date);
    if (!picked) { const e = new Error("Nobody is left to message"); e.status = 409; throw e; }
    const text = textFor(picked.sheet, picked.recipient);
    return dispatch({ owner, tablet, sheet: picked.sheet, recipient: picked.recipient, phone: picked.recipient.phone, name: picked.recipient.name, text, kind: "test", day: local.date, now, account: acct });
}

const DEFAULT_REPORT_NUMBERS = ["918130483894", "919310994032"];
const REPORT_TRIES = 3;

/** The numbers the nightly report goes to (the defaults for an account that never set them). */
const reportNumbersOf = (s) => (Array.isArray(s.reportNumbers) ? s.reportNumbers : DEFAULT_REPORT_NUMBERS).filter(Boolean);

/** Text of the day's report: what went out, what did not, and what is still waiting. */
async function buildReport(owner, s, local, now) {
    const rows = await WaSend.find({ owner, day: local.date, kind: "scheduled" }).lean();
    const sent = rows.filter((r) => r.status === "sent").length;
    const failed = rows.filter((r) => r.status === "failed");
    const dayStart = new Date(now - local.minutes * 60000);
    const skipped = await WaRecipient.countDocuments({ owner, status: "skipped", updatedAt: { $gte: dayStart } });
    const sheets = new Map((await WaSheet.find({ owner }).select("name").lean()).map((x) => [String(x._id), x.name]));
    const per = {};
    for (const r of rows) { const n = sheets.get(String(r.sheet)) || "Other"; (per[n] = per[n] || { sent: 0, failed: 0 })[r.status === "sent" ? "sent" : "failed"]++; }
    const reasons = {};
    for (const r of failed) { const k = String(r.result || "no reason").slice(0, 70); reasons[k] = (reasons[k] || 0) + 1; }
    const enabledIds = (await WaSheet.find({ owner, enabled: true }).select("_id").lean()).map((x) => x._id);
    const pending = await WaRecipient.countDocuments({ owner, status: "pending", sheet: { $in: enabledIds } });
    const d = new Date(`${local.date}T12:00:00Z`);
    const lines = [`📊 WhatsApp report, ${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })}`, `✅ Sent: ${sent}`, `❌ Not sent: ${failed.length}`, `⏭️ Skipped (not on WhatsApp): ${skipped}`];
    const names = Object.keys(per);
    if (names.length) lines.push("", ...names.map((n) => `• ${n}: ${per[n].sent} sent${per[n].failed ? `, ${per[n].failed} not sent` : ""}`));
    const why = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (why.length) lines.push("", "Why some did not go:", ...why.map(([k, n]) => `- ${n} × ${k}`));
    lines.push("", `⏳ Still to send: ${pending}`);
    return lines.join("\n").slice(0, 900);
}

/**
 * The nightly report. It goes out once a day, after the day's sending is done (the daily limit is reached, nobody is left, or the
 * window has ended), only when something was sent or tried today. Each number gets it in turn; a failed report is tried up to three times.
 * Returns the queued send, or null when there is nothing to do right now. Test mode never reports.
 */
async function reportTick(owner, s, local, now, tablet) {
    const forced = s.reportNowDay === local.date;                     // "Send the report now" was pressed today
    if (!forced && (s.reportEnabled === false || s.testMode)) return null;
    const numbers = reportNumbersOf(s);
    if (!numbers.length) return null;
    if (!forced && !(await WaSend.countDocuments({ owner, day: local.date, kind: "scheduled" }))) return null;
    if (!forced && local.minutes < (minutesOf(s.to) || 0)) {
        if (!s.enabled) return null;
        const sentNow = await WaSend.countDocuments({ owner, day: local.date, kind: "scheduled", status: { $in: ["queued", "sent"] } });
        const enabledIds = (await WaSheet.find({ owner, enabled: true }).select("_id").lean()).map((x) => x._id);
        const left = await WaRecipient.exists({ owner, status: "pending", sheet: { $in: enabledIds } });
        if (sentNow < s.dailyLimit && left) return null;                  // still sending today
    }
    const done = await WaSend.find({ owner, day: local.date, kind: "report" }).lean();
    for (const phone of numbers) {
        if (done.some((r) => r.phone === phone && r.status === "sent")) continue;
        if (done.filter((r) => r.phone === phone && r.status === "failed").length >= REPORT_TRIES) continue;
        if (done.some((r) => r.status === "queued")) return null;
        const text = await buildReport(owner, s, local, now);
        return dispatch({ owner, tablet, sheet: null, recipient: null, phone, name: "Report", text, kind: "report", day: local.date, now, account: accountsOn(s)[0] });
    }
    return null;
}

module.exports = { accountsOn, drawShare, chooseAccount, accountCounts, schedulePlan, onDelivered, addSteps, buildReport, reportTick, safeToRetry, waLeads, imagesOf, normalizePhone, windowMinutes, inWindow, nextGapMinutes, settingsOf, tabletOf, finishSend, pickRecipient, textFor, tickOwner, tickAll, onAck, sendTest, expireQueued, dispatch };
