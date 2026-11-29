/**
 * Jarvis's own automations, made by talking: "When Papa reaches Office, tell Mummy he reached and turn off the TV".
 * The sentence becomes one rule { person, place, event, actions: [sentences], calls: [tool calls] } after ONE "yes"; when that
 * phone reaches or leaves the place (a place automation circle or a learned place, utils/placeLearn.js), every action runs
 * already approved, and the tablet says what was done ("Papa reached Office: told Mummy, TV off").
 * Kept in HomeSettings.jarvis.rules (at most 30). Each action must be something Jarvis can do without asking the model.
 */
const crypto = require("crypto");

const lower = (s) => String(s || "").toLowerCase().trim();
const TRIGGER = /^\s*(?:when(?:ever)?|jab|if|as soon as)\s+(.+?)\s+(reaches|reach|arrives at|arrives|gets to|gets home|comes home|comes to|leaves|leave|pahunche|pahunchta|pahunchti|pahunch|nikle|nikalta|nikalti)\s+(?:at\s+|to\s+|from\s+)?(.+?)\s*(?:,|\bthen\b|\btab\b|\bto\b(?=\s))\s*(.+)$/i;
const SPLIT = /\s*(?:;|,?\s+and then\s+|,?\s+then\s+|,\s+|\s+and also\s+|\s+aur\s+|\s+and\s+(?=(?:turn|switch|tell|send|play|lock|open|mute|unmute|set|ring|show|announce|start|stop|pause|message|close|put)\b))\s*/i;

/** The words of a rule. -> { personSaid, placeSaid, event, actions: [sentences] } | null. Pure. */
const HINDI = /^\s*jab\s+(\S+)\s+(.+?)\s+(pahunche|pahunchte|pahunchti|pahunch jaye|pahunch jaaye|aaye|aaye|nikle|nikalte|nikalti|nikal jaye)\s+(?:to|tab|toh)\s+(.+)$/i;
function parse(text) {
    const t = String(text || "").replace(/\s+/g, " ");
    const h = HINDI.exec(t);
    if (h) {
        const actions = h[4].split(SPLIT).map((x) => x.trim().replace(/[.!]+$/, "")).filter((x) => x.length > 2);
        return actions.length ? { personSaid: h[1], placeSaid: h[2].replace(/\s+(par|pe|mein|me|se)$/i, ""), event: /nikl|nikal/i.test(h[3]) ? "leave" : "arrive", actions } : null;
    }
    const m = TRIGGER.exec(t);
    if (!m) return null;
    const event = /^(leaves|leave|nikle|nikalta|nikalti)$/i.test(m[2]) ? "leave" : "arrive";
    const placeSaid = /gets home|comes home/i.test(m[2]) ? "home" : m[3].replace(/^(the|my|our)\s+/i, "").trim();
    const actions = m[4].split(SPLIT).map((x) => x.trim().replace(/[.!]+$/, "")).filter((x) => x.length > 2);
    return actions.length ? { personSaid: m[1].trim(), placeSaid, event, actions } : null;
}

/** One action sentence -> a tool call Jarvis can run without the model, or null. */
function callFor(sentence, ctx) {
    const jarvis = require("./jarvis");
    const t = sentence.trim();
    const tell = /^(?:tell|message|msg|whatsapp|text|inform|bolo|batao)\s+(mummy|mom|mumma|maa|papa|dad|me|the family|family group|family|we three)\s+(?:that\s+|to\s+)?(.+)$/i.exec(t);
    if (tell) return { tool: "stashr_do", args: { action: "send_whatsapp", to: tell[1], text: tell[2] } };
    const ko = /^(mummy|mom|mumma|maa|papa|dad|family|we three)\s+ko\s+(?:bolo|bol do|batao|bata do|message karo|msg karo)\s+(?:ki\s+)?(.+)$/i.exec(t) || /^(mummy|mom|mumma|maa|papa|dad|family)\s+ko\s+(.+?)\s+(?:bolo|bol do|batao|bata do)$/i.exec(t);
    if (ko) return { tool: "stashr_do", args: { action: "send_whatsapp", to: ko[1], text: ko[2] } };
    const sure = jarvis.intentOf(t, ctx);
    if (sure && sure.tool !== "where_is" && sure.tool !== "add_reminder") return sure;
    if (jarvis.HOME_WORDS && jarvis.HOME_WORDS.test(lower(t))) return { tool: "home", args: { command: t } };
    return null;
}

async function names(owner) {
    const HomeDevice = require("../models/homeDevice");
    const settings = await require("./homeAutomation").settingsOf(owner);
    const phones = await HomeDevice.find({ owner, kind: "phone" }).select("name person").lean();
    const learned = await require("../models/learnedPlace").findOne({ owner }).select("places").lean().catch(() => null);
    const places = ["Home", ...(settings.places || []).map((p) => p.name), ...(((learned && learned.places) || []).map((p) => p.name))].filter(Boolean);
    return { settings, phones, places: [...new Set(places)] };
}

/** The person and place a rule's words point at. */
function resolve(parsed, { phones, places, aliases = {} }) {
    const said = lower(parsed.personSaid);
    const alias = aliases[said] || aliases[said.split(" ")[0]];
    const person = phones.map((p) => p.person || p.name).find((n) => lower(n) === said || lower(n) === lower(alias) || lower(n).startsWith(said + " ")) || (alias ? String(alias) : "");
    const ps = lower(parsed.placeSaid);
    const place = places.find((p) => lower(p) === ps) || places.find((p) => ps.includes(lower(p)) || lower(p).includes(ps)) || "";
    return { person, place };
}

/** Builds the rule from a sentence. -> { rule } | { error } */
async function build(owner, text) {
    const parsed = parse(text);
    if (!parsed) return { error: "Say it like: when Papa reaches Office, tell Mummy he reached and turn off the TV." };
    const jarvis = require("./jarvis");
    const ctx = await jarvis.contextOf(owner);
    const { phones, places } = await names(owner);
    const { person, place } = resolve(parsed, { phones, places, aliases: ctx.aliases });
    if (!person) return { error: `Whose phone is ${parsed.personSaid}? I know ${phones.map((p) => p.person || p.name).join(", ")}.` };
    if (!place) return { error: `I don't know a place called ${parsed.placeSaid}. Known places: ${places.join(", ")}.` };
    const calls = parsed.actions.map((a) => ({ sentence: a, call: callFor(a, { ...ctx, text: a }) }));
    const bad = calls.filter((c) => !c.call);
    if (bad.length) return { error: `I can't do “${bad[0].sentence}” on my own yet. Try TV, music, Mac, WhatsApp to the family, or a Stashr switch.` };
    // "tell mummy he reached" -> the message says who: "Parveen reached Office".
    for (const c of calls) if (c.call.args && c.call.args.action === "send_whatsapp") c.call.args.text = String(c.call.args.text).replace(/^(he|she|they|woh|wo)\b/i, person).replace(/^(reached|arrived|left)\b/i, `${person} $1`);
    return { rule: { id: crypto.randomBytes(5).toString("hex"), person, place, event: parsed.event, actions: calls.map((c) => c.sentence), calls: calls.map((c) => c.call), said: String(text).slice(0, 300), enabled: true, createdAt: new Date() } };
}

const describe = (r) => `when ${r.person} ${r.event === "arrive" ? "reaches" : "leaves"} ${r.place}: ${r.actions.join(", then ")}`;

async function add(owner, rule) {
    const HomeSettings = require("../models/homeSettings");
    await require("./homeAutomation").settingsOf(owner);
    await HomeSettings.updateOne({ owner }, { $push: { "jarvis.rules": { $each: [rule], $slice: -30 } } });
}

async function list(owner) { return (((await require("./homeAutomation").settingsOf(owner)).jarvis || {}).rules || []); }

async function remove(owner, words) {
    const HomeSettings = require("../models/homeSettings");
    const rules = await list(owner), w = lower(words);
    const hit = rules.find((r) => w && (lower(describe(r)).includes(w) || lower(r.place) === w || lower(r.person) === w)) || (rules.length === 1 ? rules[0] : null);
    if (!hit) return null;
    await HomeSettings.updateOne({ owner }, { $pull: { "jarvis.rules": { id: hit.id } } });
    return hit;
}

/** A phone reached or left a place: run the matching rules (once per crossing). */
async function onPlace(owner, { person, place, event, at = Date.now() }) {
    const rules = (await list(owner)).filter((r) => r.enabled !== false && r.event === event && lower(r.place) === lower(place) && lower(r.person) === lower(person));
    if (!rules.length) return [];
    const automation = require("./homeAutomation");
    const jarvis = require("./jarvis");
    const ctx = await jarvis.contextOf(owner);
    const deps = jarvis.realDeps(owner);
    const done = [];
    for (const r of rules) {
        if (!(await automation.claim(`jrule:${owner}:${r.id}:${Math.floor(at / (30 * 60000))}`))) continue;
        const said = [];
        for (const call of r.calls || []) {
            const out = await jarvis.runTool(owner, call, { ...ctx, text: "" }, deps, { confirmed: true }).catch((e) => ({ reply: `failed: ${e.message}` }));
            said.push(String(out.reply || "").replace(/\s+/g, " ").slice(0, 80));
        }
        const line = `${person} ${event === "arrive" ? "reached" : "left"} ${place}. ${said.join(" ")}`;
        await require("./homeEvents").record({ owner, person, kind: "jarvis_rule", notify: true, text: `🤖 ${line}` }).catch(() => {});
        await require("./jarvisProactive").sayOnTablet(owner, line).catch(() => {});
        done.push(line);
    }
    return done;
}

module.exports = { parse, callFor, resolve, build, add, list, remove, onPlace, describe };
