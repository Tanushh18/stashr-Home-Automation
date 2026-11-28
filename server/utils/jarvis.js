/**
 * Jarvis: Stashr's assistant brain for the tablet ("Ask Stashr") and the website. The design follows OpenJarvis's ReAct agent
 * (github.com/open-jarvis/OpenJarvis, agents/native_react.py): the model answers with ONE JSON object, either a tool to call or
 * a final answer, and risky tools wait for the owner's "yes". Unlike OpenJarvis it runs inside the Stashr server and uses a small
 * model on this server's own Ollama (JARVIS_MODEL, default "stashr-jarvis" = Qwen2.5 1.5B), so nothing leaves the server.
 *
 * The server has one slow CPU, so there is one model call per sentence: the model picks the tool, and the reply is written by
 * code from the tool's result (no second call to phrase it).
 *
 * Family phones: Jarvis reads and acts ONLY on the phones the owner ticked (HomeSettings.jarvis.phones). Locking a phone and
 * sending a message to it wait for a "yes" (haan / confirm) within two minutes.
 *
 * Pure parts (prompt, parsing, phone matching, replies) are exported for the tests; everything that touches the database,
 * Firebase or Ollama goes through `deps` (see realDeps) so the tests run offline.
 */
const CONFIRM_MS = 2 * 60 * 1000;
const MAX_TEXT = 300;

const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const YES = /^(yes|y|haan|han|ha|haa|hanji|haan ji|ji haan|ok|okay|confirm|kar do|karo|do it|send|send it|lock|lock it|bhej do|theek hai|thik hai|sure)$/;
const NO = /^(no|n|nahi|nhi|na|cancel|mat karo|rehne do|stop|ruko|chhodo)$/;

/** The tools Jarvis can call. `confirm`: waits for a yes. `phone`: needs a ticked phone (args.person). */
const TOOLS = [
    { name: "where_is", phone: true, use: "where a family member is, their battery, wifi, last seen", args: "person (leave empty for everyone)" },
    { name: "refresh_location", phone: true, use: "ask a phone for a fresh location now", args: "person" },
    { name: "ring_phone", phone: true, use: "ring a phone loudly to find it", args: "person" },
    { name: "message_phone", phone: true, confirm: true, use: "show a message on someone's phone", args: "person, text" },
    { name: "lock_phone", phone: true, confirm: true, use: "lock someone's phone screen", args: "person" },
    { name: "home", use: "control the TV or tablet: volume, pause, open an app, play songs, scenes, wake a computer", args: "command (the user's request as a short English command)" },
    { name: "home_status", use: "who is home and the state of the TV, tablet and phones", args: "none" },
    { name: "history", use: "a question about what happened earlier (when someone left or came, where they went)", args: "question" },
    { name: "weather", use: "today's weather", args: "none" },
    { name: "stashr", use: "read Stashr data: money (spending this month), bills (due), reminders, linkedin (job applications), whatsapp (sends today), servers (websites up or down)", args: "area" },
    { name: "add_reminder", confirm: true, use: "schedule a WhatsApp reminder message", args: "to (me, mummy, papa, family group), text (the message only), when (the time the user said)" }
];
const TOOL = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/** The system prompt: short on purpose (the CPU reads about 20 tokens a second). */
function systemPrompt(people) {
    return [
        "You are Jarvis, the home assistant inside Stashr. The user speaks English, Hindi or Hinglish.",
        "Reply with ONE JSON object only: {\"tool\":\"<name>\",\"args\":{...}} to act, or {\"answer\":\"<short reply>\"} to just talk.",
        "Tools:",
        ...TOOLS.map((t) => `- ${t.name}(${t.args}): ${t.use}`),
        `Family phones: ${people.length ? people.join(", ") : "none"}. Use these names for person.`,
        "Use the home tool ONLY when the user asks to control the TV, tablet, music, a scene or to wake a computer; questions about a laptop or anything else are not home commands. Use only these tools. For maths, facts, greetings or chat, reply with answer. Never invent data; use a tool. Keep answers under 3 sentences, in English or Hinglish written in English letters."
    ].join("\n");
}

/** Words that show a request is about the TV, tablet, music or a scene (so a "home" tool call is really wanted). */
const HOME_WORDS = /\b(tv|television|volume|awaaz|awaz|aawaz|sound|mute|unmute|pause|resume|play|chala\w*|band|bandh|stop|next|previous|skip|song|songs|gaana|gana|gaane|music|playlist|youtube|yt|netflix|prime|hotstar|jiocinema|spotify|app|open|khol\w*|tablet|tab|screen|brightness|scene|movie|video|channel|wake|jagao|uthao|computer|pc|light|lights|fan|ac|on|off|up|down|kam|zyada|tez|dheere|dhire|louder|quieter)\b/;

const CHAT_PROMPT = [
    "You are Jarvis, the friendly voice assistant inside Stashr, the home app made by Tanush for his family.",
    "You can tell where family members are, read money, bills, reminders, LinkedIn, WhatsApp and server status, ring or lock family phones, and control the TV and tablet.",
    "Reply in 1 to 3 short, warm sentences; answer general questions fully and correctly. If the user wrote Hinglish, reply in simple Hinglish written in English letters; otherwise in simple English. Never use Devanagari.",
    "Do not invent facts about the family, money or devices."
].join(" ");

/** A chat reply that can be shown and spoken: no Devanagari (the voice reads English letters), no quotes around it. Pure. */
function cleanChat(text) {
    const t = String(text || "").replace(/^["“]|["”]$/g, "").replace(/\s+/g, " ").trim();
    if (!t || /[\u0900-\u097F]/.test(t)) return "";
    return t.slice(0, 400);
}

/** The model's text -> { tool, args } | { answer } | null. Tolerates code fences and extra words around the JSON. */
function parseReply(text) {
    const s = String(text || "");
    const start = s.indexOf("{"), end = s.lastIndexOf("}");
    if (start < 0 || end <= start) return s.trim() && !s.trim().startsWith("{") ? { answer: s.trim().slice(0, 600) } : null;
    let j;
    try { j = JSON.parse(s.slice(start, end + 1)); } catch { return null; }
    if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    const tool = String(j.tool || j.action || j.name || "").trim();
    if (tool && TOOL[tool]) {
        const args = j.args && typeof j.args === "object" && !Array.isArray(j.args) ? j.args : (j.action_input && typeof j.action_input === "object" ? j.action_input : {});
        return { tool, args };
    }
    const answer = j.answer ?? j.final_answer ?? j.reply ?? j.response;
    if (typeof answer === "string" && answer.trim()) return { answer: answer.trim().slice(0, 600) };
    return null;
}

const labelOf = (p) => p.person || p.name || "phone";

/** The ticked phone a name points to ("papa", "Papa ka phone", "mukta's phone"); null when none or several match. */
/** Family words -> the role whose name the phone carries ("papa" -> dad -> Parveen). Names come from the reminder contacts. */
const ROLE_WORDS = {
    dad: ["papa", "papaji", "dad", "daddy", "father", "pitaji", "pita"],
    mom: ["mummy", "mummi", "mumma", "mom", "mommy", "maa", "ma", "mother", "mataji", "mammi"],
    tanush: ["mera", "meri", "mere", "my", "mine", "main", "mujhe", "apna", "apni"]
};

/** word -> person name, from the reminder contacts plus the owner's own (HomeSettings.jarvis.aliases: { "nani": "Kamla" }). */
function aliasMap(contacts = [], own = {}) {
    const out = {};
    for (const [role, words] of Object.entries(ROLE_WORDS)) {
        const c = contacts.find((x) => x.key === role);
        if (c && c.name) for (const w of words) out[w] = c.name;
    }
    for (const [w, name] of Object.entries(own || {})) if (norm(w) && name) out[norm(w)] = String(name);
    return out;
}

/** "papa ka phone" -> "Parveen ka phone" with the alias map. */
const withAliases = (text, aliases = {}) => norm(text).split(" ").map((w) => (aliases[w] ? norm(aliases[w]) : w)).join(" ");

function matchPhone(phones, rawName, aliases = {}) {
    const n = withAliases(rawName, aliases).replace(/\b(ka|ki|ke|ko|ka phone|phone|mobile|'s|s)\b/g, " ").replace(/\s+/g, " ").trim();
    if (!n) return phones.length === 1 ? phones[0] : null;
    const exact = phones.filter((p) => norm(labelOf(p)) === n || norm(p.name) === n);
    if (exact.length === 1) return exact[0];
    const part = phones.filter((p) => { const l = norm(labelOf(p)), d = norm(p.name); return (l && (l.includes(n) || n.includes(l))) || (d && (d.includes(n) || n.includes(d))); });
    return part.length === 1 ? part[0] : null;
}

/** The one ticked person named in the sentence, or null. */
function inSentence(phones, text, aliases = {}) {
    const words = ` ${withAliases(text, aliases)} `;
    const hits = phones.filter((p) => [labelOf(p), p.name].some((l) => norm(l) && words.includes(` ${norm(l)} `)));
    return hits.length === 1 ? hits[0] : null;
}

const ago = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/** One line about a phone from what it last reported. `where` is automation.whereIs's answer. */
function phoneLine(p, where, now = Date.now()) {
    const st = p.status || {}, who = labelOf(p);
    if (p.syncPaused) return `${who}: syncing is switched off on that phone.`;
    const bits = [];
    if (where) {
        if (where.state === "home") bits.push("at home");
        else if (where.state === "coming") bits.push(`coming home, ${where.distanceKm} km away${where.etaMinutes ? `, about ${where.etaMinutes} min` : ""}`);
        else if (where.state === "away") bits.push(`out, ${where.distanceKm} km from home`);
        else if (where.state === "unknown") bits.push("location not known yet");
        if (where.stale && where.fixAt) bits.push(`location from ${ago(now - where.fixAt)}`);
    }
    const b = st.battery, pct = b && typeof b === "object" ? b.pct : b;
    if (Number.isFinite(Number(pct)) && pct !== null) bits.push(`battery ${Math.round(Number(pct))}%${(b && b.charging) || st.charging ? " (charging)" : ""}`);
    if (st.wifi !== undefined) bits.push(st.wifi ? "on Wi-Fi" : "on mobile data");
    if (p.lastSeen) bits.push(`last seen ${ago(now - new Date(p.lastSeen).getTime())}`);
    return `${who}: ${bits.length ? bits.join(", ") : "no report yet"}.`;
}

/* ───────── clear requests, by their words ───────── */

const TIME_WORDS = /\b(\d{1,2}(:\d{2})?\s*(baje|am|pm)|\d+\s*(min|mins|minute|minutes|minat|hour|hours|ghante|ghanta|hr|hrs)|kal|tomorrow|subah|shaam|raat)\b/;

/** The message part of "mummy ko kal 9 baje bolo dawai le lo" -> "dawai le lo". Pure. */
function messageText(text, aliases = {}, names = []) {
    let t = norm(text);
    const after = /\b(bolo|bol do|bolna|batao|bata do|batana|message|msg|likho|bhejo|yaad dilao|yaad dila do|yaad dilana|remind)\b(.*)$/.exec(t);
    if (after && after[2].trim().split(" ").length >= 2) t = after[2];
    else if (after) t = t.slice(0, after.index);
    t = t.replace(TIME_WORDS, " ").replace(/\b(\d{1,2}(:\d{2})?|subah|shaam|raat|kal|aaj|baad|mein|ko|ki|ka|ke|ek|reminder|reminders|set|karo|kar do|lagao|daal do|please|jarvis|phone|par)\b/g, " ");
    for (const w of [...Object.keys(aliases), ...names.map(norm).filter(Boolean)]) t = t.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), " ");
    t = t.replace(/\s+/g, " ").trim();
    return t ? t[0].toUpperCase() + t.slice(1) : "";
}

/** -> { tool, args } when the words leave no doubt, else null (then the model decides). Pure. */
function intentOf(text, ctx = {}) {
    const n = norm(text), aliases = ctx.aliases || {};
    const phones = ctx.phones || [];
    const who = inSentence(phones, text, aliases);
    const person = who ? labelOf(who) : "";
    const named = Boolean(who) || Object.keys(aliases).some((w) => new RegExp(`\\b${w}\\b`).test(n)) || phones.some((p) => n.includes(norm(labelOf(p))));
    const area = (a) => ({ tool: "stashr", args: { area: a } });
    // The laptop is not a family phone: "laptop ki battery" must not become a phone's location (the model answers instead).
    if (/\b(laptop|macbook|mac)\b/.test(n) && !named) return null;

    // Reminders first: "mummy ko kal 9 baje bolo dawai le lo", "papa ko 2 ghante baad yaad dilana"
    if (/\b(yaad dila\w*|remind me|remind|reminder (bhejo|lagao|set|daal\w*|banao|karo))\b/.test(n) || (TIME_WORDS.test(n) && /\bko\b/.test(n) && /\b(bolo|bol do|batao|bhejo|message)\b/.test(n)))
        return { tool: "add_reminder", args: { to: n, text: messageText(text, aliases, phones.map(labelOf)), when: n } };
    if (/\breminders?\b/.test(n)) return area("reminders");
    if (/\b(kharch|kharcha|kharche|spend|spent|spending|expenses?|salary|balance|paise|paisa|income)\b/.test(n)) return area("money");
    if (/\bbills?\b/.test(n)) return area("bills");
    if (/\b(linkedin|naukri|jobs?|applications?)\b/.test(n)) return area("linkedin");
    if (/\bwhatsapp\b/.test(n) && !/\bko\b/.test(n)) return area("whatsapp");
    if (/\b(servers?|websites?|site|sites|deploy\w*|downtime)\b/.test(n)) return area("servers");
    if (/\b(mausam|weather|baarish|barish|rain|temperature|tapman|garmi|thand|thandi)\b/.test(n)) return { tool: "weather", args: {} };
    // Family phones
    if (/\block\b/.test(n) && (named || /\b(phone|mobile)\b/.test(n))) return { tool: "lock_phone", args: { person } };
    if (/\b(bajao|baja do|bajaao|ring|ringing|dhundo|dhoondo|dhoondho|find|kho gaya|nahi mil raha|mil nahi raha)\b/.test(n) && (named || /\b(phone|mobile)\b/.test(n))) return { tool: "ring_phone", args: { person } };
    if (/\b(location|lokeshan|loc)\b/.test(n) && /\b(refresh|update|nayi|naya|fresh|abhi ki|latest)\b/.test(n)) return { tool: "refresh_location", args: { person } };
    if (/\bko (bolo|bol do|batao|bata do|message|msg|likho)\b/.test(n) && named) return { tool: "message_phone", args: { person, text: messageText(text, aliases, phones.map(labelOf)) } };
    if (/\b(kahan|kaha|kidhar|where|battery)\b/.test(n) && (named || /\b(sab|sabhi|everyone|everybody|family|log)\b/.test(n))) return { tool: "where_is", args: { person: named ? (person || n) : "" } };
    return null;
}

/* ───────── waiting for "yes" ───────── */

const pending = new Map();      // owner -> { tool, args, phoneId, at, ask }

function takePending(owner, now = Date.now()) {
    const p = pending.get(String(owner));
    if (!p) return null;
    if (now - p.at > CONFIRM_MS) { pending.delete(String(owner)); return null; }
    return p;
}

/* ───────── the tools ───────── */

async function runTool(owner, call, ctx, deps, { confirmed = false, now = Date.now() } = {}) {
    const def = TOOL[call.tool];
    const args = { ...(call.args || {}) };
    // A small model sometimes writes {"papa": "khana ready hai"}: a ticked name as the key means person = key, text = value.
    if (def.phone && !args.person && !args.name) {
        const key = Object.keys(args).find((k) => matchPhone(ctx.phones, k, ctx.aliases) && norm(k));
        if (key) { args.person = key; if (!args.text && typeof args[key] === "string") args.text = args[key]; }
    }
    let phone = null;
    if (def.phone) {
        if (!ctx.phones.length) return { reply: "No family phone is ticked for Jarvis yet. On the Stashr website open Jarvis → Phones and tick the phones Jarvis may use." };
        const name = String(args.person || args.name || "");
        if (call.tool === "where_is" && !name.trim()) {
            return { reply: ctx.phones.map((p) => phoneLine(p, deps.whereIs(ctx.settings, p, now), now)).join(" "), data: { phones: ctx.phones.map((p) => String(p._id)) } };
        }
        // The model sometimes leaves the person out ("papa ko bolo …"): a ticked name in the sentence itself decides then.
        phone = matchPhone(ctx.phones, name, ctx.aliases) || inSentence(ctx.phones, ctx.text, ctx.aliases);
        if (!phone) return { reply: `Which phone? Jarvis can use: ${ctx.phones.map(labelOf).join(", ")}.` };
    }
    if (call.tool === "add_reminder") return reminderTool(owner, args, ctx, deps, confirmed, now);
    if (def.confirm && !confirmed) {
        const text = call.tool === "message_phone" ? String(args.text || args.message || "").trim().slice(0, 200) : "";
        if (call.tool === "message_phone" && !text) return { reply: `What should the message to ${labelOf(phone)} say?` };
        const ask = call.tool === "lock_phone" ? `Lock ${labelOf(phone)}'s phone? Say “yes” to confirm.` : `Send “${text}” to ${labelOf(phone)}'s phone? Say “yes” to confirm.`;
        pending.set(String(owner), { tool: call.tool, args: { ...args, text }, phoneId: String(phone._id), at: now, ask });
        return { reply: ask, confirm: { tool: call.tool, person: labelOf(phone) } };
    }
    switch (call.tool) {
        case "where_is": return { reply: phoneLine(phone, deps.whereIs(ctx.settings, phone, now), now), data: { phone: String(phone._id) } };
        case "refresh_location": {
            const ok = await deps.push(phone, { type: "now" });
            return { reply: ok ? `Asked ${labelOf(phone)}'s phone for a fresh location. Ask me again in a minute.` : `Could not reach ${labelOf(phone)}'s phone right now (no push address; open Stashr Location on it once).`, sent: ok ? [{ device: phone.name, type: "locate" }] : [] };
        }
        case "ring_phone": {
            const ok = await deps.push(phone, { type: "ring" });
            return { reply: ok ? `Ringing ${labelOf(phone)}'s phone. (It needs Stashr Location 1.19 or newer.)` : `Could not reach ${labelOf(phone)}'s phone right now.`, sent: ok ? [{ device: phone.name, type: "ring" }] : [] };
        }
        case "lock_phone": {
            const ok = await deps.push(phone, { type: "lock" });
            if (ok) await deps.note(owner, phone, `Jarvis sent a lock to ${phone.name}`);
            return { reply: ok ? `Lock sent to ${labelOf(phone)}'s phone. It locks only if Remote lock is switched on there.` : `Could not reach ${labelOf(phone)}'s phone right now.`, sent: ok ? [{ device: phone.name, type: "lock" }] : [] };
        }
        case "message_phone": {
            const text = String(args.text || "").trim().slice(0, 200);
            const entry = await deps.notice(phone, text);
            if (!entry) return { reply: `Could not queue the message for ${labelOf(phone)}.` };
            await deps.push(phone, { type: "now" });       // wakes the phone so it picks the message up now, not at its next check
            return { reply: `Sent to ${labelOf(phone)}'s phone: “${text}”.`, sent: [{ device: phone.name, id: entry.id, type: "notice" }] };
        }
        case "home": {
            // The model sometimes names the tool but leaves the command out: the person's own words go to the rules then.
            const command = String(args.command || args.text || ctx.text || "").trim().slice(0, 200);
            if (!command) return { reply: "What should I do on the TV or the tablet?" };
            // The model may turn an unrelated question ("laptop ki battery?") into a TV command: the TV and tablet are only
            // touched when the person's own words are about them.
            if (ctx.text && (!HOME_WORDS.test(norm(ctx.text)) || (/\b(laptop|macbook|mac)\b/.test(norm(ctx.text)) && !/\b(tv|tablet|tab)\b/.test(norm(ctx.text))))) {
                const talk = deps.chat ? cleanChat(await deps.chat(CHAT_PROMPT, ctx.text)) : "";
                return { reply: talk || "I can't do that yet." };
            }
            return deps.rules(command);
        }
        case "home_status": return deps.rules("status");
        case "history": {
            const a = await deps.history(String(args.question || "").slice(0, 200) || ctx.text);
            return { reply: a || "I have no record of that." };
        }
        case "stashr": {
            const r = await deps.data(String(args.area || args.name || ctx.text));
            return { reply: r.text, area: r.area };
        }
        case "weather": {
            const line = await deps.weather(ctx.settings);
            return { reply: line || "Set your city on the Stashr website (Home → Settings → Weather) first." };
        }
        default: return { reply: "I can't do that yet." };
    }
}

/** A reminder: checked, then "yes", then created (it is sent later by Stashr's reminder system to that person). */
async function reminderTool(owner, args, ctx, deps, confirmed, now) {
    const data = require("./jarvisData");
    const to = data.reminderContact(args.to || args.person || args.contact || ctx.text);
    const text = String(args.text || args.message || "").trim().slice(0, 500);
    // The time as the person SAID it wins over the model's copy ("kal 9 baje" in the sentence).
    const said = /\b(\d{1,2}(?::\d{2})?\s*(baje|am|pm)|\d+\s*(min|minute|minat|hour|hours|ghante|ghanta|hr))\b/i.test(ctx.text) ? ctx.text : "";
    const when = data.whenText(said || args.when || args.time || "", now, ctx.settings.timezone || "Asia/Kolkata");
    if (!to) return { reply: "Who is the reminder for: you, Mummy, Papa or the family group?" };
    if (!text) return { reply: "What should the reminder say?" };
    const check = deps.checkReminder({ contact: to, text, when }, now);
    if (check.error) return { reply: `${check.error} When should it go?` };
    if (!confirmed) {
        const ask = `Remind ${check.name} on ${deps.fmtWhen(check.dueAt)}: “${text}”? Say “yes” to confirm.`;
        pending.set(String(owner), { tool: "add_reminder", args: { to, text, when }, at: now, ask });
        return { reply: ask, confirm: { tool: "add_reminder", person: check.name } };
    }
    const out = await deps.addReminder({ contact: to, text, when }, now);
    if (out.error) return { reply: out.error };
    return { reply: `Reminder set for ${check.name} on ${deps.fmtWhen(check.dueAt)}.`, sent: [{ device: "Reminders", type: "reminder" }] };
}

/**
 * One sentence -> { reply, sent?, confirm?, by: "jarvis" }. `deps` (see realDeps): context(owner), llm(system, text), whereIs,
 * push(phone, data), notice(phone, text), note(owner, phone, text), rules(sentence), history(q), weather(settings).
 */
async function think(owner, sentence, deps, { now = Date.now() } = {}) {
    const text = String(sentence || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_TEXT);
    if (!text) return { reply: "Say or type something first.", by: "jarvis" };
    const ctx = { ...(await deps.context(owner)), text };

    // A "yes" or "no" to the question Jarvis asked last.
    const waiting = takePending(owner, now), n = norm(text);
    if (waiting && YES.test(n)) {
        pending.delete(String(owner));
        if (!waiting.phoneId) return { ...(await runTool(owner, { tool: waiting.tool, args: waiting.args }, ctx, deps, { confirmed: true, now })), by: "jarvis" };
        const phone = ctx.phones.find((p) => String(p._id) === waiting.phoneId);
        if (!phone) return { reply: "That phone is no longer ticked for Jarvis.", by: "jarvis" };
        const out = await runTool(owner, { tool: waiting.tool, args: { ...waiting.args, person: labelOf(phone) } }, ctx, deps, { confirmed: true, now });
        return { ...out, by: "jarvis" };
    }
    if (waiting && NO.test(n)) { pending.delete(String(owner)); return { reply: "Okay, cancelled.", by: "jarvis" }; }

    // A bare "yes" / "no" with nothing waiting.
    if (YES.test(n) || NO.test(n)) return { reply: "Okay.", by: "jarvis" };

    // Clear requests never depend on the small model's mood: the words decide the tool (the model is only asked for the rest).
    const sure = intentOf(text, ctx);
    if (sure) return { ...(await runTool(owner, sure, ctx, deps, { now })), by: "jarvis", tool: sure.tool, routed: true };

    const raw = await deps.llm(systemPrompt(ctx.phones.map(labelOf)), text);
    if (raw === null || raw === undefined) return { reply: "Jarvis's model is not answering right now. Try a simple command like “volume up” or “status”.", by: "jarvis", modelDown: true };
    let call = parseReply(raw);
    // A tool that does not exist ("calculate"): ask once more for a plain answer.
    if (!call && /"tool"|"action"/.test(String(raw))) {
        const again = await deps.llm("You are Jarvis, a helpful home assistant. Reply with one JSON object {\"answer\":\"<at most 3 short sentences>\"}. Same language as the user.", text);
        call = parseReply(again);
        if (call && call.tool) call = null;
    }
    if (!call) return { reply: "Sorry, I did not get that. Try saying it another way.", by: "jarvis" };
    // Plain talk ("kaise ho", "ek joke sunao"): asked again with a chat prompt, which answers far better than the tool prompt.
    if (call.answer) {
        const chatty = deps.chat ? await deps.chat(CHAT_PROMPT, text) : null;
        return { reply: cleanChat(chatty) || call.answer, by: "jarvis" };
    }
    const out = await runTool(owner, call, ctx, deps, { now });
    return { ...out, by: "jarvis", tool: call.tool };
}

/* ───────── the real world ───────── */

/** Phones this owner ticked for Jarvis, plus the settings. */
async function contextOf(owner) {
    const HomeDevice = require("../models/homeDevice");
    const automation = require("./homeAutomation");
    const settings = await automation.settingsOf(owner);
    const ids = new Set(((settings.jarvis || {}).phones || []).map(String));
    const phones = ids.size ? (await HomeDevice.find({ owner, kind: "phone" }).select("+fcmToken").lean()).filter((p) => ids.has(String(p._id))) : [];
    const aliases = aliasMap(require("./reminders").CONTACTS, (settings.jarvis || {}).aliases);
    return { settings, phones, aliases };
}

/** One model turn: the cloud providers (key rotation and failover in aiAssistant), then the local model. -> text | null */
async function cloudFirst(ai, system, text, { maxTokens, json, localMs }) {
    const cloud = await ai.complete(system, text, { maxTokens, exclude: "local" }).catch(() => null);
    if (cloud && cloud.text) return cloud.text;
    return ai.localChat(system, text, { model: process.env.JARVIS_MODEL || "stashr-jarvis", maxTokens: Math.min(maxTokens, 160), json, timeoutMs: localMs }).catch(() => null);
}

function realDeps(owner, { rules } = {}) {
    const automation = require("./homeAutomation");
    const ai = require("./aiAssistant");
    return {
        context: contextOf,
        // A cloud model (Groq: about 1 s and far smarter) first; the small model on this server when no key works or all are limited.
        llm: (system, text) => cloudFirst(ai, system, text, { maxTokens: 200, json: true, localMs: 45000 }),
        chat: (system, text) => cloudFirst(ai, system, text, { maxTokens: 220, json: false, localMs: 30000 }),
        whereIs: (settings, phone, now) => automation.whereIs(settings, phone, now),
        push: async (phone, data) => {
            const fcm = require("./fcm");
            if (!fcm.enabled() || !phone.fcmToken) return false;
            const r = await fcm.sendData(phone.fcmToken, data, "120s").catch(() => ({ ok: false }));
            if (r.dead) await require("../models/homeDevice").updateOne({ _id: phone._id }, { $set: { fcmToken: "", fcmSet: false } }).catch(() => {});
            return Boolean(r.ok);
        },
        notice: (phone, text) => automation.queue(phone, "notice", { text }, { note: `Jarvis: message to ${phone.name}` }),
        note: (o, phone, text) => require("./homeEvents").record({ owner: o, device: phone._id, deviceName: phone.name, kind: "command", text }).catch(() => {}),
        rules: rules || (async () => ({ reply: "I can't control the devices from here." })),
        history: (q) => require("./homeAsk").answer(owner, q).catch(() => null),
        data: (area) => require("./jarvisData").read(owner, area),
        checkReminder: (f, now) => { const r = require("./reminders"); return r.checkFields(f, now, r.DEFAULT_TZ); },
        addReminder: (f, now) => require("./reminders").createScheduled(owner, f, "Jarvis", "jarvis", now),
        fmtWhen: (ms) => { const r = require("./reminders"); return r.fmtWhen(ms, r.DEFAULT_TZ); },
        weather: async (settings) => {
            const w = require("./homeWeather");
            if (!settings.weather || !Number.isFinite(settings.weather.lat)) return "";
            const f = await w.forecast(settings.weather, settings.timezone).catch(() => null);
            return f ? w.line(f) : "";
        }
    };
}

/** "Hey Jarvis, …" / "Jarvis …": the name is not part of the request. */
const stripWake = (t) => String(t || "").replace(/^\s*(hey|hi|ok|okay|hello)?\s*jarvis\b[\s,.:!-]*/i, "").trim();

/** About a family phone ("papa ka phone bajao", "lock mukta's mobile", "mukta ko bolo …"): Jarvis, not the TV and music rules. */
const PHONE_WORDS = /\b(phone|fone|mobile|mobail)\b|\b(ring|lock)\b|\bko (bolo|bol do|batao|bata do|message|msg|likho)\b|\b(message|msg) (karo|bhejo|send)\b/;
// Stashr data and reminders ("is mahine kitna kharch hua", "koi bill due hai", "papa ko kal 9 baje yaad dilana"): also Jarvis.
const DATA_WORDS = /\b(kharch|kharcha|spend|spent|spending|expenses?|salary|balance|bills?|reminders?|remind|yaad dila\w*|linkedin|jobs?|servers?|websites?|deploy|whatsapp report)\b/;
const wantsJarvis = (sentence) => PHONE_WORDS.test(norm(sentence)) || DATA_WORDS.test(norm(sentence));

/** True when this sentence answers the question Jarvis asked last (so "stop" / "ok" are not taken as TV commands). */
function answersPending(owner, sentence, now = Date.now()) {
    const n = norm(sentence);
    return Boolean(takePending(owner, now)) && (YES.test(n) || NO.test(n));
}

/**
 * think() with a time budget: when the model has not answered within `budgetMs`, this returns "thinking" at once and hands the
 * real answer to `late(out)` when it comes (the tablet's request gives up after 20 s; the answer is then shown on the tablet).
 */
async function ask(owner, sentence, { deps, budgetMs = 0, late = null } = {}) {
    const work = think(owner, stripWake(sentence), deps);
    if (!budgetMs) return work;
    let timer;
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); });
    const first = await Promise.race([work, slow]);
    clearTimeout(timer);
    if (first) return first;
    work.then((out) => (late ? late(out) : null)).catch(() => {});
    return { reply: "Jarvis is thinking… the answer will show on the tablet in a moment.", by: "jarvis", later: true };
}

/** Is the model there? -> { ready, model } (for the page). */
async function modelStatus(fetchImpl = fetch) {
    const model = process.env.JARVIS_MODEL || "stashr-jarvis";
    const base = String(process.env.OLLAMA_URL || "").replace(/\/+$/, "");
    if (!base) return { ready: false, model, why: "OLLAMA_URL is not set on the server" };
    try {
        const r = await fetchImpl(base + "/api/tags", { signal: AbortSignal.timeout(4000) });
        const j = await r.json();
        const ready = (j.models || []).some((m) => m.name === model || m.name === model + ":latest");
        return { ready, model, ...(ready ? {} : { why: `the model ${model} is not installed in Ollama` }) };
    } catch { return { ready: false, model, why: "Ollama is not answering" }; }
}

module.exports = { cleanChat, CHAT_PROMPT, intentOf, messageText, aliasMap, withAliases, ask, answersPending, wantsJarvis, stripWake, think, runTool, systemPrompt, parseReply, matchPhone, phoneLine, realDeps, contextOf, modelStatus, TOOLS, pending, CONFIRM_MS };
