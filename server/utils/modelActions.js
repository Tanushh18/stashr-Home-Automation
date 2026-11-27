/*
 * What the learned models can DO, behind one switch (Stashr Home -> Places -> "Let the models decide").
 *
 * OFF (the default): every rule you set runs exactly as it always did. The models still work the same things out, but only write down what
 * they WOULD have done ("shadow" rows in the training log and a count per feature), so you can judge them on real days first.
 * ON: the same decisions are carried out.
 *
 * Four things, each with the same shape:
 *   1. place reminders      "remind me when Mukta reaches Home: buy milk"  (/yaad, onPlaceEvent)
 *   2. before arrival       run a scene (AC, lights) when someone is about N minutes away (prep)
 *   3. your place rules     your own circles use the place model's steadier in/out instead of a raw GPS circle (verdictFor in placeLearn.js, used by geoTick)
 *   4. an unusual day       "Mukta usually reaches home by 15:00, not yet" (lateCheck)
 * Pure parts are tested in tests/modelActions.test.js.
 */
const TARGET_DAYS = 25;                       // days of data before the switch is worth turning on

const lower = (s) => String(s || "").trim().toLowerCase();

/** Is the switch on for this owner? Synchronous (read from the place model's settings cache); false until the settings have been read once. */
function driven(owner) { try { return require("./placeLearn").drivenSync(owner); } catch { return false; } }

/** Writes down what a model would have done, and counts it. Never throws, never waits. */
function shadow(owner, feature, text, at = Date.now()) {
    try {
        require("./modelUse").bump(owner, "shadow_" + feature);
        void require("./homeTrainLog").note(owner, null, "shadow", { feature, text: String(text || "").slice(0, 240) }, at);
    } catch { /* a note that cannot be written is not worth a failure */ }
}

/**
 * "/yaad Mukta Home milk lana"  ->  { person: "Mukta", place: "Home", event: "arrive", text: "milk lana" }
 * "/yaad Office nikalte hi laptop band karo" -> { person: "", place: "Office", event: "leave", text: "laptop band karo" }
 * The person (optional) and the place are the longest names that match what you know; "leave", "nikalte" or "jaate" right after the place means leaving.
 * Returns null when no place matches or there is no text.
 */
function parseReminder(raw, people = [], places = []) {
    let rest = String(raw || "").replace(/\s+/g, " ").trim();
    if (!rest) return null;
    const take = (names) => {
        const hit = [...names].filter(Boolean).sort((a, b) => b.length - a.length).find((n) => lower(rest) === lower(n) || lower(rest).startsWith(lower(n) + " "));
        if (!hit) return "";
        rest = rest.slice(hit.length).trim();
        return hit;
    };
    const person = take(people);
    const place = take(places);
    if (!place) return null;
    let event = "arrive";
    const m = /^(leave|leaves|leaving|nikalte|nikal|jaate|jate)\b\s*(hi)?\s*/i.exec(rest);
    if (m) { event = "leave"; rest = rest.slice(m[0].length).trim(); }
    else {
        const a = /^(arrive|arrives|pahunchte|pahunch|aate|ate|reach|reaches)\b\s*(hi)?\s*/i.exec(rest);
        if (a) rest = rest.slice(a[0].length).trim();
    }
    if (!rest) return null;
    return { person, place, event, text: rest.slice(0, 300) };
}

/** The place model has just said someone reached or left a place: send (or, with the switch off, note) the reminders waiting for it. */
async function onPlaceEvent(owner, { person, place, kind, at }) {
    const PlaceReminder = require("../models/placeReminder");
    const event = kind === "arrive" ? "arrive" : "leave";
    const rows = await PlaceReminder.find({ owner, status: "active", event }).lean();
    const automation = require("./homeAutomation");
    for (const r of rows) {
        if (lower(r.place) !== lower(place)) continue;
        if (r.person && lower(r.person) !== lower(person)) continue;
        if (!(await automation.claim(`placerem:${r._id}:${Math.floor((at || Date.now()) / (30 * 60000))}`))) continue;
        const text = `⏰ ${person} ${event === "arrive" ? "reached" : "left"} ${place}: ${r.text}`;
        if (driven(owner)) {
            await require("./homeEvents").record({ owner, person, kind: "place_reminder", notify: true, text, at: new Date(at || Date.now()) });
            await PlaceReminder.updateOne({ _id: r._id }, { $set: { status: "done", doneAt: new Date() } });
            require("./modelUse").bump(owner, "reminder_sent");
        } else shadow(owner, "reminder", text, at);
    }
}

/** Someone is about `minutes` away: run the chosen scene (with the switch on), or note that it would have run. */
async function prep(owner, { settings, devices, person, minutes, key, now = Date.now() }) {
    const cfg = settings && settings.arrivalPrep;
    if (!cfg || !cfg.sceneId || !Number.isFinite(Number(minutes)) || Number(minutes) > Number(cfg.minutes || 10)) return false;
    const automation = require("./homeAutomation");
    const scene = (settings.scenes && settings.scenes.length ? settings.scenes : automation.DEFAULT_SCENES).find((x) => x.id === cfg.sceneId);
    if (!scene) return false;
    if (!(await automation.claim(`prep:${owner}:${key}:${Math.floor(now / (60 * 60000))}`))) return false;
    const text = `${person} is about ${Math.max(1, Math.round(minutes))} min away: scene “${scene.name}”`;
    if (driven(owner)) {
        await automation.runSteps(owner, devices, scene.steps, `Before arrival: ${text}`);
        require("./modelUse").bump(owner, "prep_run");
        return true;
    }
    shadow(owner, "prep", text, now);
    return false;
}

const hhmm = (m) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String(Math.round(m) % 60).padStart(2, "0")}`;

/**
 * Pure. For each person with a firm routine at the home place, is today later than usual? routines: { [phoneId]: { [placeId]: routine } },
 * people: [{ phoneId, person, home (is the person at home now) }]. -> [{ person, usual (minutes), text }]
 * Only an arrival between 10:00 and 22:00 counts (a person who sleeps at home has no real "arrival"), a day more than 90 minutes (or 3 spreads) past the usual time,
 * and only inside the three hours after that, so it never fires at midnight.
 */
function lateArrivals({ routines, homePlaceId, people, minutes, weekend }) {
    const out = [];
    for (const p of people || []) {
        if (p.home !== false) continue;                                             // known to be away
        const r = routines && routines[p.phoneId] && routines[p.phoneId][homePlaceId];
        const part = r && (weekend ? r.weekend : r.weekday);
        if (!part || part.days < require("./placeRoutine").REST_MIN_DAYS || !part.arrive) continue;
        if (part.arrive.at < 600 || part.arrive.at > 1320) continue;
        const due = part.arrive.at + Math.max(90, 3 * (part.arrive.spread || 0));
        if (minutes < due || minutes > due + 180) continue;
        out.push({ person: p.person, usual: part.arrive.at, text: `🕒 ${p.person} aam taur par ${hhmm(part.arrive.at)} tak ghar aa jaate hain, abhi tak nahi aaye.` });
    }
    return out;
}

/** Every few minutes: who is later than usual. With the switch on it tells the family on Telegram; with it off it only notes it. */
async function lateCheck(owner, now = Date.now()) {
    const automation = require("./homeAutomation");
    if (!(await automation.claim(`latecheck:${owner}:${Math.floor(now / (10 * 60000))}`))) return [];
    const LearnedPlace = require("../models/learnedPlace"), HomeDevice = require("../models/homeDevice"), HomeSettings = require("../models/homeSettings");
    const [doc, phones, s] = await Promise.all([
        LearnedPlace.findOne({ owner }).select("places routines").lean(),
        HomeDevice.find({ owner, kind: "phone" }).select("name person").lean(),
        HomeSettings.findOne({ owner }).select("timezone homeSpot presenceState").lean()
    ]);
    if (!doc || !(doc.places || []).length || !s) return [];
    const dist = require("./placeModel").dist;
    const home = doc.places.find((p) => lower(p.name) === "home") || (s.homeSpot && Number.isFinite(Number(s.homeSpot.lat)) && doc.places.find((p) => dist(p, s.homeSpot) <= (Number(s.homeSpot.radius) || 200) + 100));
    if (!home) return [];
    const tz = s.timezone || "Asia/Kolkata";
    const lp = require("./placeRoutine").parts(now, tz);
    const state = s.presenceState || {};
    const people = phones.map((ph) => { const person = String(ph.person || ph.name || "").trim(); return { phoneId: String(ph._id), person, home: state[person] ? Boolean(state[person].home) : null }; });
    const late = lateArrivals({ routines: doc.routines || {}, homePlaceId: home.id, people, minutes: lp.minutes, weekend: lp.weekend });
    for (const l of late) {
        if (!(await automation.claim(`late:${owner}:${l.person}:${lp.date}`))) continue;
        if (driven(owner)) { await require("./homeEvents").record({ owner, person: l.person, kind: "model_late", notify: true, text: l.text }); require("./modelUse").bump(owner, "late_sent"); }
        else shadow(owner, "late", l.text, now);
    }
    return late;
}

module.exports = { TARGET_DAYS, driven, shadow, parseReminder, onPlaceEvent, prep, lateArrivals, lateCheck };
