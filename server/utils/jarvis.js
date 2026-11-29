/**
 * Jarvis: Stashr's personal assistant (docs/JARVIS_PLAN.md). An agent in the OpenJarvis style (agents/orchestrator.py): the model
 * sees the conversation, what it remembers about the owner and a set of tools, calls tools (up to three rounds, several at a time),
 * and answers in short spoken sentences. The brain is Groq when keys are set, else the model on this server (utils/jarvisLLM.js).
 *
 * Clear requests ("papa kahan hai", "koi bill due hai") are decided by their words first (intentOf): instant and never wrong.
 * Risky actions wait for a "yes": locking a phone, a message on a phone, a reminder. Only phones the owner ticked are used.
 * Private data (mail) keeps the rest of that turn on the local model unless the owner allowed the cloud (jarvis.cloudPrivate).
 *
 * Everything that touches the database, the network or a model goes through `deps` (see realDeps), so the tests run offline.
 */
const CONFIRM_MS = 2 * 60 * 1000;
const MAX_TEXT = 500;
const MAX_ROUNDS = 3;

const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ").replace(/\s+/g, " ").trim();
const YES = /^(yes|y|haan|han|ha|haa|hanji|haan ji|ji haan|ok|okay|confirm|kar do|karo|do it|send|send it|lock|lock it|bhej do|theek hai|thik hai|sure)$/;
const NO = /^(no|n|nahi|nhi|na|cancel|mat karo|rehne do|stop|ruko|chhodo)$/;

const str = (description) => ({ type: "string", description });
/**
 * The tools. `phone`: needs a ticked phone (args.person). `confirm`: waits for a yes. `final`: its reply is the answer (an action
 * done); the others are information the model reads and answers from. `private`: personal content (keeps the turn local).
 */
const TOOLS = [
    { name: "where_is", phone: true, use: "Where a family member is now, their battery, Wi-Fi and when their phone was last seen. Leave person empty for everyone.", params: { person: str("name, or papa / mummy; empty for everyone") } },
    { name: "family_status", use: "Everything at home in one go: every family phone (place, battery), the home tablet and TV, who is home.", params: {} },
    { name: "refresh_location", phone: true, final: true, use: "Ask a family phone for a fresh location now.", params: { person: str("whose phone") } },
    { name: "ring_phone", phone: true, final: true, use: "Ring a family phone loudly so it can be found.", params: { person: str("whose phone") } },
    { name: "message_phone", phone: true, confirm: true, final: true, use: "Show a message on a family member's phone (asks the owner first).", params: { person: str("whose phone"), text: str("the message") } },
    { name: "lock_phone", phone: true, confirm: true, final: true, use: "Lock a family member's phone screen (asks the owner first).", params: { person: str("whose phone") } },
    { name: "call_from_phone", phone: true, confirm: true, final: true, use: "Make a family phone start a call: it shows a notification that opens the dialer with the number (asks the owner first).", params: { who: str("whose phone makes the call"), to: str("whom to call: mummy, papa, me, or a phone number") } },
    { name: "open_on_phone", phone: true, confirm: true, final: true, use: "Open an https link on a family member's phone (asks the owner first).", params: { person: str("whose phone"), url: str("the https link") } },
    { name: "play_music", final: true, use: "Play songs: an artist, a song or a mood. Fill where only when the user named the device; else Jarvis asks.", params: { query: str("what to play"), where: { type: "string", enum: ["tablet", "tv", "laptop"] } } },
    { name: "play_youtube", final: true, use: "Play a YouTube video (of a person, topic or show) on the TV or the laptop/Mac. Fill where only when the user named the device; else Jarvis asks.", params: { query: str("what to search on YouTube"), where: { type: "string", enum: ["tv", "laptop"] } } },
    { name: "media", final: true, use: "Control what is playing on the TV: pause, play, next, previous, volume up, volume down, mute.", params: { action: { type: "string", enum: ["pause", "play", "next", "previous", "volume up", "volume down", "mute"] } } },
    { name: "home", final: true, use: "Any other TV or tablet command: open an app on the TV, a scene (movie night), wake a computer, camera, speed test.", params: { command: str("the request as a short English command, e.g. open netflix") } },
    { name: "laptop_status", use: "The owner's laptop (Mac): online or not, battery, charging (from the Stashr website open on it).", params: {} },
    { name: "home_status", use: "The state of the TV, the tablet and who is home.", params: {} },
    { name: "history", use: "What happened earlier at home: when someone left or came back, where they went yesterday.", params: { question: str("the question") } },
    { name: "weather", use: "Weather now and today's forecast, or tomorrow's, for home or a named city.", params: { city: str("a city; empty for home"), day: str("today or tomorrow") } },
    { name: "web_search", use: "Search the web for fresh facts: news, scores, prices, people, anything you are not sure about.", params: { query: str("search words") } },
    { name: "news", use: "Today's top news headlines (India), optionally in Hindi.", params: { lang: { type: "string", enum: ["en", "hi"] } } },
    { name: "read_mail", private: true, use: "The owner's recent or unread e-mails (sender and subject), or mails matching words.", params: { query: str("words to search, or empty for unread mail today") } },
    { name: "stashr", use: "Stashr data: money (spending this month), bills (due soon), reminders (waiting), linkedin (job applications), whatsapp (messages sent today), servers (websites up or down).", params: { area: { type: "string", enum: ["money", "bills", "reminders", "linkedin", "whatsapp", "servers"] } } },
    { name: "add_reminder", confirm: true, final: true, use: "Schedule a WhatsApp reminder to me, mummy, papa or the family group (asks the owner first).", params: { to: str("me, mummy, papa or family group"), text: str("the message only"), when: str("the time the user said, e.g. kal 9 baje, in 2 hours") } },
    { name: "remember", final: true, use: "Remember a fact about the owner or the family for later.", params: { fact: str("the fact, as a short sentence") } },
    { name: "forget", final: true, use: "Forget remembered facts containing some words (or everything).", params: { what: str("words, or everything") } },
    { name: "recall", use: "What Jarvis remembers about the owner.", params: {} },
    // Every other Stashr function (WhatsApp/SMS senders, job auto-apply, tablet, TV, Jarvis switch…): utils/jarvisActions.js.
    (() => { const t = require("./jarvisActions").TOOL; return { name: t.name, final: true, use: t.use, params: t.params }; })()
];
const TOOL = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/** "mac pe / laptop par gaana chalao": the laptop is where it should play (the TV stays the default). Pure. */
const onLaptop = (text) => /\b(laptop|mac|macbook|computer pe|computer par)\b/.test(norm(text)) && !/\b(tv|tablet)\b/.test(norm(text));

/** Words that show a request is about the TV, tablet, music or a scene (so a "home" tool call is really wanted). */
const HOME_WORDS = /\b(tv|television|volume|awaaz|awaz|aawaz|sound|mute|unmute|pause|resume|play|chala\w*|band|bandh|stop|next|previous|skip|song|songs|gaana|gana|gaane|music|playlist|youtube|yt|netflix|prime|hotstar|jiocinema|spotify|app|open|khol\w*|tablet|tab|screen|brightness|scene|movie|video|channel|wake|jagao|uthao|computer|pc|light|lights|fan|ac|on|off|up|down|kam|zyada|tez|dheere|dhire|louder|quieter)\b/;

/** The tools in the OpenAI / Ollama function-calling format. */
/**
 * Which tools a sentence gets: the ones its words are about, plus a few that are always there. A short tool list keeps the
 * in-house model fast (it reads every tool on every question) and makes its training ~2x quicker; Groq gets the same list.
 */
const PEOPLE = /\b(papa|papaji|dad|daddy|mummy|mumma|mom|maa|mukta|parveen|tanush|sab|sabka|sabhi|everyone|family|ghar|home|kaun|who|kahan|kaha|where|location|battery|phone|mobile|ring|bajao|lock|message|msg|aaya|aayi|gaya|gayi|nikla|nikli|pahunch\w*|reach\w*)\b/;
const MEDIA = /\b(gaana|gaane|gana|song|songs|music|play|chalao|chala|bajao|youtube|yt|video|tv|volume|awaaz|aawaz|pause|next|previous|mute|netflix|prime|hotstar|open|khol\w*|scene|wake|tablet|tab|laptop|mac|movie)\b/;
const TOOL_WHEN = {
    call_from_phone: /\b(call|calls|dial|ring up|phone (karo|kar do|lagao|milao)|call (karo|kar do|lagao|milao))\b/,
    open_on_phone: /\b(https?|www|link|url|website|site|open|khol\w*)\b/,
    where_is: PEOPLE, family_status: PEOPLE, refresh_location: PEOPLE, ring_phone: PEOPLE, message_phone: PEOPLE, lock_phone: PEOPLE, history: PEOPLE,
    play_music: MEDIA, play_youtube: MEDIA, media: MEDIA, home: MEDIA, home_status: /\b(tv|tablet|ghar|home|devices?|status)\b/,
    laptop_status: /\b(laptop|mac|macbook|computer)\b/,
    news: /\b(news|khabar|khabre|headlines?|samachar)\b/,
    read_mail: /\b(mails?|e-?mails?|inbox|gmail)\b/,
    stashr: /\b(kharch\w*|spend\w*|expenses?|money|paisa|paise|bills?|reminders?|linkedin|naukri|jobs?|whatsapp|servers?|websites?)\b/,
    add_reminder: /\b(remind\w*|yaad dila\w*|reminder)\b/,
    remember: /\b(remember|yaad rakh\w*|note kar\w*)\b/, forget: /\b(forget|bhool\w*|bhul\w*)\b/
};
const HINDI_WHEN = {
    PEOPLE: ["पापा", "मम्मी", "माँ", "कहां", "कहाँ", "फोन", "फ़ोन", "बैटरी", "घर", "कौन"],
    MEDIA: ["गाना", "गाने", "बजाओ", "चलाओ", "वीडियो", "टीवी", "आवाज", "आवाज़", "यूट्यूब"]
};
const ALWAYS = new Set(["web_search", "weather", "recall", "stashr_do"]);
function schemasFor(text) {
    const n = norm(text);
    const hindi = (re) => (re === PEOPLE ? HINDI_WHEN.PEOPLE : re === MEDIA ? HINDI_WHEN.MEDIA : []).some((w) => n.includes(w));
    const t = require("./jarvisActions").schemaFor(text);
    const out = [];
    for (const x of TOOL_SCHEMAS) {
        const name = x.function.name, when = TOOL_WHEN[name];
        if (name === "stashr_do") out.push({ type: "function", function: { name: t.name, description: t.use, parameters: { type: "object", properties: t.params, required: ["action"] } } });
        else if (ALWAYS.has(name) || (when && (when.test(n) || hindi(when)))) out.push(x);
    }
    return out;
}
const TOOL_SCHEMAS = TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.use, parameters: { type: "object", properties: t.params, required: [] } } }));

/** Who Jarvis is and what it knows right now: the system message of every turn. Pure. */
function persona({ people = [], aliases = {}, facts = [], home = "", now = Date.now(), tz = "Asia/Kolkata" } = {}) {
    const when = new Date(now).toLocaleString("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const roles = Object.entries(aliases).filter(([w]) => ["papa", "mummy", "mera"].includes(w)).map(([w, n]) => `${w} = ${n}`).join(", ");
    return [
        "You are Jarvis, Tanush's personal assistant inside Stashr, his home app. You talk with him by voice, like a helpful, warm friend.",
        `It is ${when} (India time).${home ? ` Home is in ${home}.` : ""}`,
        `Family phones you may use: ${people.length ? people.join(", ") : "none ticked yet"}${roles ? ` (${roles})` : ""}.`,
        facts.length ? `Things you remember about him: ${facts.slice(-20).join("; ")}.` : "",
        "Use the tools for anything about the family, phones, home devices, money, bills, reminders, mail, jobs, servers, weather or fresh facts; never guess those. For general knowledge, maths, advice or chat, just answer.",
        "Your answers are spoken aloud: no markdown, no lists or emojis; usually 1 to 3 short sentences, longer only when he asks for detail.",
        "Always reply in clear English, even when he speaks Hindi or Hinglish (never Devanagari). Speak like a calm, polite British butler: brief, precise, a touch of dry wit.",
        "Never ask for or repeat passwords, PINs or card numbers."
    ].filter(Boolean).join("\n");
}

/*
 * The in-house model's prompt form. A CPU model re-reads its whole prompt on every question (~40 s for ~1,500 tokens), unless the
 * start of the prompt is exactly the same as last time: then Ollama keeps it and only reads the new words. So for the local model
 * the system message and the tool list never change (all tools, short), and what changes (the time, the phones, the remembered
 * facts) goes in front of the question instead. Training data for the local model is put in the same form (ml/jarvis).
 */
const DYNAMIC = /^(It is |Family phones you may use|Things you remember about him)/;
const LOCAL_SYSTEM_EXTRA = "Context for this moment (time, phones, what you remember) is given in [brackets] before the question.";
function allToolsCompact() {
    const acts = require("./jarvisActions");
    return TOOLS.map((t) => {
        const d = t.name === "stashr_do"
            ? { name: "stashr_do", description: "Run or check a Stashr function (the action names say what they do; *_status reads, *_on / *_off switch).", parameters: { type: "object", properties: { ...t.params, action: { type: "string", enum: acts.ACTIONS.map((a) => a.name) } }, required: ["action"] } }
            : { name: t.name, description: t.use, parameters: { type: "object", properties: t.params, required: [] } };
        return { type: "function", function: d };
    });
}
let compactCache = null;
/** messages (with the full persona as system) -> { messages, tools } in the fixed local form. Pure apart from the cached list. */
function localForm(messages) {
    const msgs = (messages || []).map((m) => ({ ...m }));
    const sys = msgs[0] && msgs[0].role === "system" ? msgs[0] : null;
    if (sys) {
        const lines = String(sys.content || "").split("\n");
        const dyn = lines.filter((l) => DYNAMIC.test(l));
        sys.content = [...lines.filter((l) => !DYNAMIC.test(l)), LOCAL_SYSTEM_EXTRA].join("\n");
        let last = -1; for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "user") { last = i; break; }
        if (last >= 0 && dyn.length) msgs[last] = { ...msgs[last], content: `[${dyn.join(" ")}]\n${msgs[last].content}` };
    }
    if (!compactCache) compactCache = allToolsCompact();
    return { messages: msgs, tools: compactCache };
}

/** A model answer made fit to show and speak: no markdown or Devanagari-only text, trimmed. Pure. */
function cleanReply(text) {
    let t = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").replace(/^\s*[-*•]\s+/gm, "").replace(/\n{2,}/g, "\n").trim();
    if (t && /[\u0900-\u097F]/.test(t) && !/[a-z]{3}/i.test(t)) t = "";
    // A model sometimes says the same thing twice in one answer ("X.X"): once is enough.
    const twice = /^([\s\S]{15,}?)\s*\1$/.exec(t);
    if (twice) t = twice[1].trim();
    t = t.replace(/(\b[^.!?\n]+[.!?])[ \t]+\1/g, "$1");
    return t.slice(0, 1500);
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
/** "Parveen (papa)": the family word the owner uses, so neither Jarvis nor the model mixes up who is who. Pure. */
function roleLabel(p, aliases = {}) {
    const name = labelOf(p), n = norm(name);
    const role = ["papa", "mummy"].find((w) => aliases[w] && norm(aliases[w]) === n);
    return role ? `${name} (${role})` : name;
}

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
function phoneLine(p, where, now = Date.now(), aliases = {}) {
    const st = p.status || {}, who = roleLabel(p, aliases);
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

/**
 * "Lock my Mac", "mute the laptop", "open Spotify on my Mac", "Mac battery": instant Mac commands by their words (utils/macLink.js).
 * YouTube and songs stay with the music tools (they find the video first). Pure. -> { tool, args } | null
 */
function macIntent(n, text) {
    const act = (action, extra = {}) => ({ tool: "stashr_do", args: { action, ...extra } });
    if (/\b(youtube|video|song|songs|gaana|gaane)\b/.test(n) && !/\b(pause|next|previous|skip|resume)\b/.test(n)) return null;
    if (/\bunlock\b/.test(n)) return null;
    if (/\block\b/.test(n)) return act("mac_lock");
    if (/\b(screenshot|screen shot|screen capture)\b/.test(n)) return act("mac_screenshot");
    if (/\b(display|screen) (off|band)\b|\bturn off the (display|screen)\b/.test(n)) return act("mac_display_off");
    if (/\b(sleep|so ja|sula do)\b/.test(n)) return act("mac_sleep");
    if (/\b(battery|charging|charge|status)\b/.test(n)) return act("mac_status");
    if (/\b(mute|unmute|volume|louder|quieter|awaaz)\b/.test(n)) {
        const num = /\b(\d{1,3})\b/.exec(n);
        return act("mac_volume", { value: /\bunmute\b/.test(n) ? "unmute" : /\bmute\b/.test(n) ? "mute" : num ? num[1] : /\b(up|increase|louder|badhao|tez|zyada)\b/.test(n) ? "up" : "down" });
    }
    if (/\b(next|previous|skip|pause|resume|play)\b/.test(n) && /\b(song|track|music|spotify|gaana|play|pause|resume)\b/.test(n)) return act("mac_media", { value: n });
    if (/\b(dark mode|light mode)\b/.test(n)) return act("mac_dark_mode", { value: /\blight mode\b|\boff\b/.test(n) ? "off" : "on" });
    if (/\bbrightness\b/.test(n)) return act("mac_brightness", { value: n });
    if (/\bempty (the )?(trash|bin)\b/.test(n)) return act("mac_empty_trash");
    const say = /\b(?:say|bolo|announce)\s+(.+?)\s+(?:on|par|pe)\s+(?:my |the )?(?:mac|macbook|laptop|computer)\b/.exec(n);
    if (say) return act("mac_say", { text: say[1] });
    const site = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|io|org|net|dev|app|ai|co)(?:\/\S*)?)/.exec(String(text || "").toLowerCase());
    if (site && /\b(open|khol\w*|go to|launch)\b/.test(n)) return act("mac_open_url", { text: site[1] });
    const quit = /\b(?:quit|close|band karo|band kar do|kill)\s+([a-z0-9 .+-]{2,30}?)(?:\s+(?:on|in|par|pe)\s+(?:my |the )?(?:mac|macbook|laptop|computer)\b|$)/.exec(n);
    if (quit && !/\b(mac|laptop|computer)\b/.test(quit[1])) return act("mac_quit_app", { text: quit[1].trim() });
    const open = /\b(?:open|launch|start|khol\w*|chalu karo|chala do)\s+([a-z0-9 .+-]{2,30}?)(?:\s+(?:on|in|par|pe)\s+(?:my |the )?(?:mac|macbook|laptop|computer)\b|$)/.exec(n);
    if (open && !/\b(mac|laptop|computer)\b/.test(open[1])) return act("mac_open_app", { text: open[1].trim() });
    return null;
}

/** What Jarvis says straight away while a slow live check runs ("Checking every server now."), or "". Pure. */
function ackFor(call, ctx = {}) {
    const a = call.tool === "stashr_do" ? call.args.action : call.tool;
    if (a === "servers_check_now") return "Checking every server now.";
    if (a === "ping_server") return "Pinging it.";
    if (a === "briefing") return "One moment, pulling it all together.";
    if (a === "where_is") {
        const p = (call.args.person || "").trim();
        const phone = p && (ctx.phones || []).length ? matchPhone(ctx.phones, p, ctx.aliases || {}) : null;
        if (!(ctx.phones || []).length) return "";
        return phone ? `Locating ${roleLabel(phone, ctx.aliases || {})} now.` : p ? "" : "Locating everyone now.";
    }
    return "";
}

/** Questions that need live facts or expert detail, not Stashr's own data. Pure. */
function needsResearch(text) {
    const n = norm(text);
    if (/\b(my|mera|meri|mere|our|hamara)\b.*\b(bill|bills|money|kharch|server|servers|phone|reminder|whatsapp|linkedin|mac|laptop|tv|tablet)\b/.test(n)) return false;
    if (/\b(papa|mummy|parveen|mukta|tanush)\b/.test(n)) return false;
    return /\b(travel|trip|itinerary|route|routes|drive|driving|flight|flights|train|trains|bus|distance|how long (will|does|to)|how far|traffic|hotel|hotels|visit|plan (a|my)|best time to|weather in|news|latest|today s|current|currently|right now|price of|cost of|how much (is|does) (a|the)|stock|share price|score|match|compare|vs|versus|difference between|which is better|recommend|suggest|review|best \w+ (in|for|under)|how to|how do i|explain|guide|steps to|what happened)\b/.test(n) && n.split(" ").length >= 3;
}

function researchSystem(ctx, now) {
    const when = new Date(now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
    return [`You are Jarvis, Tanush's personal assistant. It is ${when} (India time).${ctx.home ? ` Home is in ${ctx.home}.` : ""}`,
        "Search the web for current facts before answering. Give an expert, specific answer: real names, routes, numbers, times and prices as of today, and the best option with a reason.",
        "Your answer is spoken aloud and shown on a screen: plain English sentences, no markdown, no bullet points or tables, no links; about 4 to 8 sentences unless asked for more.",
        "Never ask for or repeat passwords, PINs or card numbers."].join("\n");
}

/** A server COMMAND (restart, deploy, turn off) is for the model, not a status check. Pure. */
const command0 = (n) => /\b(restart|redeploy|deploy karo|band karo|off karo|on karo|turn (on|off)|start|stop|suspend|resume|add|set up|setup|create|banao|delete|hatao)\b/.test(n);

/** -> { tool, args } when the words leave no doubt, else null (then the model decides). Pure. */
function intentOf(text, ctx = {}) {
    const n = norm(text), aliases = ctx.aliases || {};
    const phones = ctx.phones || [];
    const who = inSentence(phones, text, aliases);
    const person = who ? labelOf(who) : "";
    // "mera / my" are everyday words: they point at the owner's own phone only next to phone words ("mera phone kahan hai").
    const ownWords = new Set(ROLE_WORDS.tanush);
    const phoneTalk = /\b(phone|mobile|battery|fone)\b/.test(n);
    const named = (Boolean(who) && (!ownWords.has(norm(Object.keys(aliases).find((w) => new RegExp(`\\b${w}\\b`).test(n)) || "")) || phoneTalk))
        || Object.keys(aliases).some((w) => !ownWords.has(w) && new RegExp(`\\b${w}\\b`).test(n)) || phones.some((p) => n.includes(norm(labelOf(p))));
    // Two different things in one question ("kharch aur bills"): the model calls both tools and answers once.
    const areas = [/\b(kharch\w*|spend\w*|expenses?|salary|balance|paise|paisa)\b/, /\bbills?\b/, /\breminders?\b/, /\b(linkedin|naukri|jobs?)\b/, /\bwhatsapp\b/, /\b(servers?|websites?)\b/, /\b(mausam|weather|baarish|rain)\b/, /\b(kahan|where|battery)\b/].filter((r) => r.test(n)).length;
    if (areas >= 2 && /\b(aur|and|bhi|also|plus|saath)\b/.test(n)) return null;
    const area = (a) => ({ tool: "stashr", args: { area: a } });
    // The laptop is not a family phone: "laptop ki battery" must not become a phone's location (the model answers instead).
    // ("mera laptop", "papa ka laptop": a person named, but still not their phone.)
    if (/\b(laptop|macbook|mac|computer)\b/.test(n) && !/\b(phone|fone|mobile|mobail)\b/.test(n)) return macIntent(n, text);

    // "When papa reaches office, tell mummy and turn off the TV": a rule Jarvis keeps (utils/jarvisRules.js).
    if (/^\s*(when(ever)?|jab|as soon as)\b/.test(n) && /\b(reach\w*|arrive\w*|gets (to|home)|comes (to|home)|leave\w*|pahunch\w*|nikl\w*|nikal\w*)\b/.test(n) && !/\bremind\b/.test(n))
        return { tool: "stashr_do", args: { action: "rule_add", text } };
    if (/\b(my|jarvis|your|the)?\s*rules?\b/.test(n) && /\b(list|show|what|which|kya|batao)\b/.test(n)) return { tool: "stashr_do", args: { action: "rules_list" } };
    if (/\b(who s|who is|who all|who are|whos|kaun kaun|kaun)\b.*\b(home|ghar)\b|\b(is )?every(one|body) (at )?home\b|\bsab ghar (pe|par) (hai|hain)\b/.test(n) && !/\b(remind|when|jab)\b/.test(n)) return { tool: "stashr_do", args: { action: "who_home" } };
    if (/^\s*(what s the time|what is the time|whats the time|what time is it|time kya hua|kitne baje|kya time hai|time batao|what s the date|what is the date|what day is it|aaj kya date hai|aaj kaun sa din hai)\b/.test(n)) return { tool: "stashr_do", args: { action: "time_now" } };
    // Live checks, answered in finished sentences (utils/jarvisLive.js): the overall view, a ping, the automations, the servers.
    const act = (action, text = "") => ({ tool: "stashr_do", args: { action, text } });
    if (/\b(overall|overview|briefing|brief me|status report|full report|sab kuch|everything|whats up|what s up|summary)\b/.test(n) && !/\b(remind|bhejo|send)\b/.test(n)) return act("briefing");
    if (/\bping\b/.test(n) || /\b(check|test)\b.*\b(response|responding|up|down|working|chal raha|chal rahi)\b/.test(n) && /\b(server|site|website|api|admin|panel|\w+\.(com|in|io|app))\b/.test(n))
        if (!/\b(all|every|sab|sabhi|saare|sare)\b/.test(n)) return act("ping_server", text);
    if (/\b(automations?|automated|rules?)\b/.test(n) && !command0(n)) return act("automations_list");
    if (/\b(servers?|websites?|sites|admin panel|shine ?one|ggn ?home|load|cpu)\b/.test(n) && /\b(check|ok|okay|fine|theek|thik|running|up|down|status|working|chal|sab|all|load|cpu|how|kaise|are)\b/.test(n) && !command0(n)) return act("servers_check_now");

    // Reminders first: "mummy ko kal 9 baje bolo dawai le lo", "papa ko 2 ghante baad yaad dilana"
    if (/\b(yaad dila\w*|remind me|remind|reminder (bhejo|lagao|set|daal\w*|banao|karo))\b/.test(n) || (TIME_WORDS.test(n) && /\bko\b/.test(n) && /\b(bolo|bol do|batao|bhejo|message)\b/.test(n)))
        return { tool: "add_reminder", args: { to: n, text: messageText(text, aliases, phones.map(labelOf)), when: n } };
    if (/\breminders?\b/.test(n)) return area("reminders");
    if (/\b(kharch|kharcha|kharche|spend|spent|spending|expenses?|salary|balance|paise|paisa|income)\b/.test(n)) return area("money");
    if (/\bbills?\b/.test(n)) return area("bills");
    // A WhatsApp/LinkedIn/server COMMAND (band karo, on karo, bhejo, limit…) is an action for the model, not the status report.
    const command = /\b(band|bandh|off|on|chalu|shuru|start|stop|rok\w*|pause|resume|bhejo|bhej|send|limit|test|mode|kar do|karo)\b/.test(n);
    if (/\b(linkedin|naukri|jobs?|applications?)\b/.test(n) && !command) return area("linkedin");
    if (/\bwhatsapp\b/.test(n) && !/\bko\b/.test(n) && !command) return area("whatsapp");
    if (/\b(servers?|websites?|site|sites|deploy\w*|downtime)\b/.test(n) && !command && !command0(n)) return act("servers_check_now");
    if (/\b(mausam|weather|baarish|barish|rain|temperature|tapman|garmi|thand|thandi)\b/.test(n)) {
        const c = /\b(?:in|at|of)\s+([a-z][a-z ]{2,30}?)\s*(?:$|\b(?:today|aaj|kal|tomorrow|now|abhi)\b)/.exec(n) || /^([a-z][a-z ]{2,30}?)\s+(?:ka|ki|me|mein|mai)\s+(?:mausam|weather|temperature|tapman|barish|baarish|rain)/.exec(n);
        const said = c ? c[1].trim().replace(/^(aaj|kal|parso|abhi|today|tomorrow)\s+/, "") : "";
        const city = said && !/^(aaj|kal|abhi|ghar|home|yahan|bahar)$/.test(said) ? said : "";
        return { tool: "weather", args: { city, day: /\b(kal|tomorrow|parso)\b/.test(n) ? "tomorrow" : "today" } };
    }
    // Clear TV / music controls go straight to the TV rules (no model round): "pause the movie", "TV ki volume badhao".
    if (/\b(pause|resume|unpause|mute|unmute|volume|awaaz|aawaz|awaz|next|previous|skip|louder|quieter|badhao|badha|kam karo|band karo|off karo|on karo|turn (on|off))\b/.test(n) && /\b(tv|television|movie|film|video|song|music|gaana|gaane|netflix|youtube|show)\b/.test(n) && !/\b(phone|mobile|laptop|mac)\b/.test(n))
        return { tool: "home", args: { command: text } };
    // Family phones
    if (/\block\b/.test(n) && (named || /\b(phone|mobile)\b/.test(n))) return { tool: "lock_phone", args: { person } };
    if (/\b(bajao|baja do|bajaao|ring|ringing|dhundo|dhoondo|dhoondho|find|kho gaya|nahi mil raha|mil nahi raha)\b/.test(n) && (named || /\b(phone|mobile)\b/.test(n))) return { tool: "ring_phone", args: { person } };
    if (/\b(location|lokeshan|loc)\b/.test(n) && /\b(refresh|update|nayi|naya|fresh|abhi ki|latest)\b/.test(n)) return { tool: "refresh_location", args: { person } };
    if (/\bko (bolo|bol do|batao|bata do|message|msg|likho)\b/.test(n) && named) return { tool: "message_phone", args: { person, text: messageText(text, aliases, phones.map(labelOf)) } };
    if (/\b(kahan|kaha|kidhar|where|battery|together|located|location)\b/.test(n) && (named || /\b(sab|sabhi|everyone|everybody|family|log)\b/.test(n))) return { tool: "where_is", args: { person: named ? (person || n) : "" } };
    return null;
}

/* ───────── which device plays it ───────── */
const DEVICE_SAY = { tablet: "tablet", tv: "TV", laptop: "Mac" };
/** The device a sentence names ("mac pe", "tv par", "tablet"), or "". Pure. */
function deviceWord(text) {
    const n = norm(text);
    if (/\b(laptop|mac|macbook|computer)\b/.test(n)) return "laptop";
    if (/\b(tv|television)\b/.test(n)) return "tv";
    if (/\b(tablet|tab)\b/.test(n)) return "tablet";
    return "";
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
    if (def.phone && !args.person && !args.who && !args.name) {
        const key = Object.keys(args).find((k) => matchPhone(ctx.phones, k, ctx.aliases) && norm(k));
        if (key) { args.person = key; if (!args.text && typeof args[key] === "string") args.text = args[key]; }
    }
    let phone = null;
    if (def.phone) {
        if (!ctx.phones.length) return { reply: "No family phone is ticked for Jarvis yet. On the Stashr website open Jarvis → Phones and tick the phones Jarvis may use." };
        const name = String(args.person || args.who || args.name || "");
        if (call.tool === "where_is" && !name.trim()) {
            if (deps.liveWhere) return { reply: await deps.liveWhere(ctx.phones, { aliasOf: (p) => roleLabel(p, ctx.aliases) }), data: { phones: ctx.phones.map((p) => String(p._id)) } };
            return { reply: ctx.phones.map((p) => phoneLine(p, deps.whereIs(ctx.settings, p, now), now, ctx.aliases)).join(" "), data: { phones: ctx.phones.map((p) => String(p._id)) } };
        }
        // The model sometimes leaves the person out ("papa ko bolo …"): a ticked name in the sentence itself decides then.
        phone = matchPhone(ctx.phones, name, ctx.aliases) || inSentence(ctx.phones, ctx.text, ctx.aliases);
        if (!phone) return { reply: `Which phone? Jarvis can use: ${ctx.phones.map(labelOf).join(", ")}.` };
    }
    if (call.tool === "add_reminder") return reminderTool(owner, args, ctx, deps, confirmed, now);
    if (call.tool === "call_from_phone" || call.tool === "open_on_phone") return phoneCommandTool(owner, call.tool, args, phone, deps, confirmed, now);
    if (def.confirm && !confirmed) {
        const text = call.tool === "message_phone" ? String(args.text || args.message || "").trim().slice(0, 200) : "";
        if (call.tool === "message_phone" && !text) return { reply: `What should the message to ${labelOf(phone)} say?` };
        const ask = call.tool === "lock_phone" ? `Lock ${labelOf(phone)}'s phone? Say “yes” to confirm.` : `Send “${text}” to ${labelOf(phone)}'s phone? Say “yes” to confirm.`;
        pending.set(String(owner), { tool: call.tool, args: { ...args, text }, phoneId: String(phone._id), at: now, ask });
        return { reply: ask, confirm: { tool: call.tool, person: labelOf(phone) } };
    }
    switch (call.tool) {
        case "where_is": {
            // "Are papa and mummy together?": two named phones and a together word -> both located now and compared.
            const two = ctx.phones.filter((p) => p !== phone && inSentence([p], ctx.text || "", ctx.aliases));
            if (deps.liveTogether && two.length && /\b(together|saath|same place|ek saath|ek jagah)\b/.test(norm(ctx.text || "")))
                return { reply: await deps.liveTogether(phone, two[0], { aliasOf: (p) => roleLabel(p, ctx.aliases) }) };
            if (deps.liveWhere) return { reply: await deps.liveWhere([phone], { aliasOf: (p) => roleLabel(p, ctx.aliases) }), data: { phone: String(phone._id) } };
            return { reply: phoneLine(phone, deps.whereIs(ctx.settings, phone, now), now, ctx.aliases), data: { phone: String(phone._id) } };
        }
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
            // The model may turn an unrelated question ("laptop ki battery?") into a TV command: the TV and tablet are only touched
            // when the person's own words are about them. `info`: the model reads this and answers in its own words instead.
            if (ctx.text && (!HOME_WORDS.test(norm(ctx.text)) || (/\b(laptop|macbook|mac)\b/.test(norm(ctx.text)) && !/\b(tv|tablet|tab)\b/.test(norm(ctx.text)))))
                return { reply: "Not done: the request is not about the TV, the tablet or music, so nothing was sent to them. Answer the user directly.", info: true };
            return deps.rules(command);
        }
        case "home_status": return deps.rules("status");
        case "laptop_status": return { reply: deps.laptopLine ? deps.laptopLine() : "I can't see the laptop." };
        case "history": {
            const a = await deps.history(String(args.question || "").slice(0, 200) || ctx.text);
            return { reply: a || "I have no record of that." };
        }
        case "stashr": {
            const r = await deps.data(String(args.area || args.name || ctx.text));
            return { reply: r.text, area: r.area };
        }
        case "weather": {
            const day = /tomorrow|kal/i.test(String(args.day || "")) ? "tomorrow" : "today";
            const line = await deps.weather(ctx.settings, String(args.city || "").trim(), day);
            return { reply: line || (args.city ? `I could not find the weather for ${args.city}.` : "Set your city on the Stashr website (Smart home → Settings → Weather) first.") };
        }
        case "family_status": {
            const phones = ctx.phones.length ? ctx.phones.map((p) => phoneLine(p, deps.whereIs(ctx.settings, p, now), now, ctx.aliases)).join(" ") : "No family phone is ticked for Jarvis.";
            const home = await deps.rules("status").catch(() => ({ reply: "" }));
            const who = await deps.rules("kaun ghar par hai").catch(() => ({ reply: "" }));
            return { reply: [`Phones: ${phones}`, home.reply ? `Devices: ${home.reply}` : "", deps.laptopLine ? deps.laptopLine() : "", who.reply ? `At home: ${who.reply}` : ""].filter(Boolean).join("\n") };
        }
        case "play_music":
        case "play_youtube": {
            const music = call.tool === "play_music";
            const q = String(args.query || (music ? ctx.text : "")).trim().slice(0, 100);
            if (!q) return { reply: "What should I play?" };
            // Where: said in the words, or picked by the model; else, when more than one device can play it, Jarvis asks.
            let where = deviceWord(ctx.text);
            if (!where && !args.chosen) {
                const on = deps.devicesOnline ? await deps.devicesOnline(owner).catch(() => null) : null;
                const can = on ? ["tablet", "tv", "laptop"].filter((d) => on[d] && (music || d !== "tablet")) : [];
                if (can.length > 1) {
                    const ask = `Kahan chalau: ${can.map((d) => DEVICE_SAY[d]).join(", ").replace(/, ([^,]*)$/, " ya $1")}?`;
                    pending.set(String(owner), { tool: call.tool, args: { ...args, query: q }, choose: can, at: now, ask });
                    return { reply: ask, confirm: { tool: call.tool, choose: can } };
                }
                where = can[0] || (music ? "tablet" : "tv");
            }
            where = where || args.where || (music ? "tablet" : "tv");
            if (where === "laptop") return deps.laptop(q, { music });
            if (!music) return deps.youtube(q);
            return deps.rules(`play ${q} songs${where === "tv" ? " on tv" : ""}`);
        }
        case "media": {
            const a = String(args.action || "").toLowerCase();
            const say = { pause: "pause", play: "play", next: "next", previous: "previous", "volume up": "volume up", "volume down": "volume down", mute: "mute the tv" }[a];
            return say ? deps.rules(say) : { reply: "Pause, play, next, previous, or volume?" };
        }
        case "web_search": {
            const q = String(args.query || ctx.text).trim();
            return { reply: await deps.web(q) };
        }
        case "news": {
            const items = await deps.news(args.lang === "hi" ? "hi" : "en");
            return { reply: items.length ? items.map((x, i) => `${i + 1}. ${x.title}${x.source ? ` (${x.source})` : ""}`).join("\n") : "The news could not be loaded right now." };
        }
        case "read_mail": {
            const text = await deps.mail(String(args.query || "").trim());
            // Only actual mail is private: "Gmail is not connected" may go back to any brain.
            return { reply: text, privateContent: /^\d+ mails?: /.test(text) };
        }
        case "stashr_do": {
            const out = await deps.stashrDo(owner, args, { confirmed });
            if (out.confirm) {
                pending.set(String(owner), { tool: "stashr_do", args, at: now, ask: out.reply });
                return { reply: out.reply, confirm: out.confirm };
            }
            return { reply: out.reply };
        }
        case "remember": {
            const r = await deps.memory.remember(owner, args.fact || args.text || "");
            return { reply: r.error || "Okay, I'll remember that." };
        }
        case "forget": {
            const n = await deps.memory.forget(owner, args.what || "");
            return { reply: n ? `Forgotten (${n}).` : "I had nothing like that saved." };
        }
        case "recall": {
            const m = await deps.memory.load(owner, now);
            return { reply: m.facts.length ? m.facts.join("; ") : "Nothing saved yet. Tell me “remember that …”." };
        }
        default: return { reply: "I can't do that yet." };
    }
}

/**
 * "Papa ke phone se mummy ko call karo" / "open this link on Mukta's phone": checked, then "yes", then one push to that phone
 * (Stashr Location shows a notification; its tap opens the dialer or the link). Whom to call: a family contact or 10-13 digits.
 */
async function phoneCommandTool(owner, tool, args, phone, deps, confirmed, now) {
    const pc = require("./phoneCommands");
    const label = labelOf(phone);
    let data, ask, done;
    if (tool === "call_from_phone") {
        const to = String(args.to || args.number || args.contact || "").trim();
        const target = to ? await deps.contact(to) : null;
        if (!target) return { reply: `Whom should ${label}'s phone call: Mummy, Papa, you, or a number?` };
        data = pc.pushData({ type: "call", args: { number: target.phone, name: target.name } });
        if (!data) return { reply: "That number does not look right: say 10 to 13 digits." };
        const who = data.name || data.number;
        ask = `Make ${label}'s phone call ${who}? Say “yes” to confirm.`;
        done = `Sent to ${label}'s phone: a notification there opens the dialer to call ${who}. (It needs Stashr Location 1.20 or newer.)`;
        args = { ...args, to };
    } else {
        const url = String(args.url || args.link || "").trim();
        data = pc.pushData({ type: "open_url", args: { url } });
        if (!data) return { reply: url ? "I can only open https links on a phone." : `Which link should I open on ${label}'s phone?` };
        const host = new URL(data.url).hostname;
        ask = `Open ${host} on ${label}'s phone? Say “yes” to confirm.`;
        done = `Sent to ${label}'s phone: a notification there opens ${host}. (It needs Stashr Location 1.20 or newer.)`;
        args = { ...args, url };
    }
    if (!confirmed) {
        pending.set(String(owner), { tool, args, phoneId: String(phone._id), at: now, ask });
        return { reply: ask, confirm: { tool, person: label } };
    }
    const ok = await deps.push(phone, data);
    if (ok && deps.note) await deps.note(owner, phone, `Jarvis sent ${data.type === "call" ? `a call to ${data.name || data.number}` : `a link (${new URL(data.url).hostname})`} to ${phone.name}`);
    return { reply: ok ? done : `Could not reach ${label}'s phone right now (no push address; open Stashr Location on it once).`, sent: ok ? [{ device: phone.name, type: data.type }] : [] };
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
 * The agent: the conversation, the tools, up to MAX_ROUNDS rounds of tool calls, then the answer. `onText(piece)` receives the
 * answer as it is written (for speaking the first sentence early). -> { reply, sent, tools, provider, confirm? }
 */
async function agent(owner, text, ctx, deps, { now = Date.now(), onText = null } = {}) {
    const mem = deps.memory ? await deps.memory.load(owner, now).catch(() => ({ turns: [], facts: [] })) : { turns: [], facts: [] };
    const messages = [
        { role: "system", content: persona({ people: ctx.phones.map(labelOf), aliases: ctx.aliases, facts: mem.facts, home: ctx.home, now, tz: (ctx.settings && ctx.settings.timezone) || "Asia/Kolkata" }) },
        ...mem.turns,
        { role: "user", content: text }
    ];
    let privateOnly = false, provider = "";
    const used = [], sent = [];
    for (let round = 0; round <= MAX_ROUNDS; round++) {
        // A private turn is finished on the local model in one short round: no tool list to read (that took it ~60 s).
        // A private answer is not streamed: it arrives whole in the "done" line with private: true, so the apps never have
        // a private sentence spoken by Microsoft's voice.
        const res = await deps.brain({ messages, tools: privateOnly ? [] : schemasFor(text), finalRound: round === MAX_ROUNDS || privateOnly, privateOnly, onText: privateOnly ? null : onText });
        provider = res.provider || provider;
        const calls = round === MAX_ROUNDS ? [] : (res.toolCalls || []).filter((c) => c && c.name).slice(0, 4);
        if (!calls.length) return { reply: cleanReply(res.content) || "Sorry, I don't have an answer for that.", sent, tools: used, provider, private: privateOnly };
        messages.push({ role: "assistant", content: res.content || "", tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })) });
        let done = null;
        for (const c of calls) {
            const def = TOOL[c.name];
            if (!def) { messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content: "There is no such tool." }); continue; }
            const out = await runTool(owner, { tool: c.name, args: c.args || {} }, ctx, deps, { now });
            used.push(c.name);
            if (out.sent) sent.push(...out.sent);
            if (def.private && !ctx.cloudPrivate && out.privateContent) privateOnly = true;
            if (out.confirm || (def.final && !out.info)) done = done ? { ...out, reply: `${done.reply} ${out.reply}` } : out;
            messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content: String(out.reply || "").slice(0, 3000) });
        }
        // An action (or a question back to the owner) ends the turn with its own words: no extra model round.
        if (done) { if (onText) onText(done.reply); return { ...done, sent, tools: used, provider }; }
    }
    return { reply: "That took too many steps. Ask me in a simpler way.", sent, tools: used, provider };
}

/**
 * One sentence -> { reply, sent?, confirm?, by: "jarvis", tool?, routed? }. `deps` (see realDeps). `onText` gets the answer as
 * it is written; the conversation is remembered (deps.memory) so a follow-up ("aur mummy?") makes sense.
 */
/** The last 60 turns' speed: ms to the first words and to the whole answer (shown on the Jarvis page). */
const timings = [];
async function think(owner, sentence, deps, opts = {}) {
    const t0 = Date.now();
    let first = 0;
    const onText = opts.onText ? (p) => { if (!first) first = Date.now() - t0; opts.onText(p); } : null;
    const out = await thinkInner(owner, sentence, deps, { ...opts, onText });
    const total = Date.now() - t0;
    timings.push({ at: t0, first: first || total, total, tool: out.tool || "", routed: Boolean(out.routed), provider: out.provider || (out.routed ? "rules" : "") });
    if (timings.length > 60) timings.shift();
    return out;
}

/** { turns, firstMedianMs, totalMedianMs, routedShare, last } from `timings`. Pure apart from the array. */
function speed() {
    const med = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
    return { turns: timings.length, firstMedianMs: med(timings.map((t) => t.first)), totalMedianMs: med(timings.map((t) => t.total)), routedShare: timings.length ? Math.round((timings.filter((t) => t.routed).length / timings.length) * 100) : 0, last: timings.slice(-8).reverse() };
}

async function thinkInner(owner, sentence, deps, { now = Date.now(), onText = null } = {}) {
    const text = String(sentence || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_TEXT);
    if (!text) return { reply: "Say or type something first.", by: "jarvis" };
    const ctx = { ...(await deps.context(owner)), text };
    const say = (out) => { if (onText && !out.streamed) onText(out.reply); return out; };
    const keep = async (out) => { if (deps.memory) await deps.memory.addTurns(owner, [{ role: "user", content: text }, { role: "assistant", content: out.reply }], now).catch(() => {}); return out; };

    // A "yes" or "no" to the question Jarvis asked last.
    const waiting = takePending(owner, now), n = norm(text);
    // "Kahan chalau: tablet ya Mac?" -> "mac": the device answer runs the waiting request there.
    if (waiting && waiting.choose && deviceWord(text) && waiting.choose.includes(deviceWord(text))) {
        pending.delete(String(owner));
        const out = await runTool(owner, { tool: waiting.tool, args: { ...waiting.args, chosen: true } }, { ...ctx, text: DEVICE_SAY[deviceWord(text)] }, deps, { now });
        return keep(say({ ...out, by: "jarvis", tool: waiting.tool }));
    }
    if (waiting && YES.test(n)) {
        pending.delete(String(owner));
        let out;
        if (!waiting.phoneId) out = await runTool(owner, { tool: waiting.tool, args: waiting.args }, ctx, deps, { confirmed: true, now });
        else {
            const phone = ctx.phones.find((p) => String(p._id) === waiting.phoneId);
            out = phone ? await runTool(owner, { tool: waiting.tool, args: { ...waiting.args, person: labelOf(phone) } }, ctx, deps, { confirmed: true, now }) : { reply: "That phone is no longer ticked for Jarvis." };
        }
        return keep(say({ ...out, by: "jarvis" }));
    }
    if (waiting && NO.test(n)) { pending.delete(String(owner)); return keep(say({ reply: "Okay, cancelled.", by: "jarvis" })); }
    if (YES.test(n) || NO.test(n)) return say({ reply: "Okay.", by: "jarvis" });

    // Clear requests never depend on a model: the words decide the tool. Instant, and the same answer every time.
    // The built-in rules first, then the rules Jarvis learned from its own past answers (utils/jarvisLearn.js).
    let sure = intentOf(text, ctx), learned = false;
    if (!sure && deps.learned) { const call = await deps.learned(text).catch(() => null); if (call) { sure = { tool: call.tool, args: call.args || {} }; learned = true; } }
    if (sure) {
        // A live check takes a few seconds: say so at once, like a person would, then the answer.
        const ack = ackFor(sure, ctx);
        if (ack && onText) {
            onText(ack + " ");
            const out = await runTool(owner, sure, ctx, deps, { now });
            onText(out.reply);
            return keep({ ...out, reply: `${ack} ${out.reply}`, streamed: true, by: "jarvis", tool: sure.tool, routed: true });
        }
        return keep(say({ ...(await runTool(owner, sure, ctx, deps, { now })), by: "jarvis", tool: sure.tool, routed: true, learned }));
    }

    // "Make an itinerary and mail me the PDF", "send that to me on WhatsApp": made, then delivered to the owner (utils/jarvisDeliver.js).
    const delivery = deps.deliver ? require("./jarvisDeliver").parse(text) : null;
    if (delivery) {
        if (onText) onText(delivery.useLast ? "Sending it now. " : "On it. Give me a few seconds. ");
        const reply = await deps.deliver(delivery, ctx).catch((e) => `That did not work: ${e.message}.`);
        if (onText) onText(reply);
        return keep({ reply, by: "jarvis", tool: "deliver", streamed: Boolean(onText) });
    }
    // Fresh or expert questions (travel, routes, news, prices, plans, comparisons, "now"): live web research with Groq's browser
    // search, said with a quick "Let me look that up." first. Anything about Stashr itself stays with the agent and its tools.
    if (deps.research && needsResearch(text)) {
        try {
            if (onText) onText("Let me look that up. ");
            const mem = deps.memory ? await deps.memory.load(owner, now).catch(() => ({ turns: [] })) : { turns: [] };
            const out = await deps.research({ messages: [{ role: "system", content: researchSystem(ctx, now) }, ...(mem.turns || []).slice(-6), { role: "user", content: text }], onText });
            if (out.content) return keep({ reply: out.content, by: "jarvis", tool: "research", provider: out.provider, streamed: Boolean(onText) });
        } catch (e) { /* the agent below answers instead */ }
    }
    try {
        let streamed = false;
        const out = await agent(owner, text, ctx, deps, { now, onText: onText ? (piece) => { streamed = true; onText(piece); } : null });
        return keep({ ...out, by: "jarvis", tool: out.tools && out.tools[0], streamed });
    } catch (e) {
        return say({ reply: "My brain is not answering right now. Simple commands like “volume up” or “papa kahan hai” still work.", by: "jarvis", modelDown: true });
    }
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
    return { settings, phones, aliases, home: (settings.weather && settings.weather.city) || "", cloudPrivate: Boolean((settings.jarvis || {}).cloudPrivate) };
}

/** Wakes a phone through Firebase (a "now" asks for a fresh location). -> true when Firebase took it. */
async function realPush(phone, data) {
    const fcm = require("./fcm");
    if (!fcm.enabled() || !phone.fcmToken) return false;
    const r = await fcm.sendData(phone.fcmToken, data, "120s").catch(() => ({ ok: false }));
    if (r.dead) await require("../models/homeDevice").updateOne({ _id: phone._id }, { $set: { fcmToken: "", fcmSet: false } }).catch(() => {});
    return Boolean(r.ok);
}

function realDeps(owner, { rules } = {}) {
    const automation = require("./homeAutomation");
    return {
        context: contextOf,
        // The owner's brain choice (Jarvis → Which brain answers) and the log the in-house model learns from (utils/jarvisBrain.js).
        brain: async (opts) => {
            const jb = require("./jarvisBrain");
            const mode = jb.modeOf(await automation.settingsOf(owner));
            return require("./jarvisLLM").chat({ ...opts, mode, graduated: jb.graduated(), log: (row) => jb.logTurn(owner, { ...row, brain: mode }) });
        },
        memory: require("./jarvisMemory"),
        news: (lang) => require("./homeNews").headlines(lang, 6).catch(() => []),
        web: async (q) => { const w = require("./jarvisWeb"); return w.asText(await w.search(q).catch(() => [])); },
        mail: (q) => mailText(owner, q),
        devicesOnline: async (o) => {
            const HomeDevice = require("../models/homeDevice"), home = require("./home"), now = Date.now();
            const ds = await HomeDevice.find({ owner: o, kind: { $in: ["hub", "tv"] } }).select("kind online lastSeen status").lean();
            const live = (k) => ds.some((d) => d.kind === k && d.online !== false && home.isOnline(d, now));
            return { tablet: live("hub"), tv: live("tv"), laptop: require("./laptopLink").status(o, now).online || require("./macLink").online(o) };
        },
        laptop: async (q, { music = false } = {}) => {
            const link = require("./laptopLink");
            const mac = require("./macLink");
            // The Mac agent opens it at once; the website tab only on its next check-in.
            if (mac.online(owner)) {
                const video = await require("./homeYoutube").firstVideo(q, { music }).catch(() => null);
                const url = video ? video.url : `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
                const r = await mac.send(owner, "open_url", { url });
                if (r.ok) return { reply: video && video.exact ? `Playing “${video.title}” on your Mac.` : `Opening YouTube for “${q}” on your Mac.`, sent: [{ device: "Mac", type: "open_url" }] };
            }
            if (!link.status(owner).online) return { reply: "Your laptop is not connected: open the Stashr website on it (any page, signed in) and ask again." };
            const video = await require("./homeYoutube").firstVideo(q, { music }).catch(() => null);
            const url = video ? video.url : `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
            const c = link.queue(owner, "open_url", { url, title: video ? video.title : q });
            if (!c) return { reply: "Your laptop just went offline. Open the Stashr website on it and ask again." };
            return { reply: video && video.exact ? `Playing “${video.title}” on your laptop.` : `Opening YouTube for “${q}” on your laptop.`, sent: [{ device: "Laptop", id: c.id, type: "open_url" }] };
        },
        laptopLine: () => (require("./macLink").online(owner) ? require("./macLink").line(owner) : require("./laptopLink").line(owner)),
        youtube: async (q) => {
            const HomeDevice = require("../models/homeDevice");
            const tv = await HomeDevice.findOne({ owner, kind: "tv" }).lean();
            if (!tv) return { reply: "No TV is added to Stashr Home yet." };
            const video = await require("./homeYoutube").firstVideo(q).catch(() => null);
            const entry = video && await automation.queue(tv, "open_url", { url: video.url });
            if (!entry) return { reply: "Could not send that to the TV." };
            return { reply: video.exact ? `Playing “${video.title}” on the TV.` : `Opening a YouTube search for “${q}” on the TV.`, sent: [{ device: tv.name, id: entry.id, type: "open_url" }] };
        },
        whereIs: (settings, phone, now) => automation.whereIs(settings, phone, now),
        // Live: wakes the phones, waits a few seconds for a fresh fix, then names the area (utils/jarvisLive.js).
        liveWhere: (phones, opts) => require("./jarvisLive").where(owner, phones, { push: (p, d) => realPush(p, d) }, opts),
        liveTogether: (a, b, opts) => require("./jarvisLive").together(owner, a, b, { push: (p, d) => realPush(p, d) }, opts),
        push: (phone, data) => realPush(phone, data),
        // Whom a phone should call: a family contact ("mummy", "papa", "me") or digits. -> { phone, name } | null
        contact: (to) => { const c = require("./jarvisActions").phoneOf(to); return c && c.phone ? c : null; },
        notice: (phone, text) => automation.queue(phone, "notice", { text }, { note: `Jarvis: message to ${phone.name}` }),
        note: (o, phone, text) => require("./homeEvents").record({ owner: o, device: phone._id, deviceName: phone.name, kind: "command", text }).catch(() => {}),
        rules: rules || (async () => ({ reply: "I can't control the devices from here." })),
        history: (q) => require("./homeAsk").answer(owner, q).catch(() => null),
        data: (area) => require("./jarvisData").read(owner, area),
        learned: (text) => require("./jarvisLearn").match(owner, text),
        research: (opts) => require("./jarvisLLM").research(opts),
        deliver: (p, ctx) => require("./jarvisDeliver").run(owner, p, {
            research: (opts) => require("./jarvisLLM").research(opts),
            lastAnswer: async () => { const m = await require("./jarvisMemory").load(owner); return ([...(m.turns || [])].reverse().find((t) => t.role === "assistant") || {}).content || ""; },
            userEmail: async () => ((await require("../models/schema").findById(owner).select("email").lean()) || {}).email || "",
            mail: (o) => require("./mailer").sendMail(o),
            telegram: (t) => require("./homeAutomation").sendTelegram(owner, t),
            whatsapp: async (t) => { const me = require("./reminders").CONTACTS.find((c) => c.key === "tanush"); const r = me && await require("./stashrSelf").call(owner, "POST", "/wa/test", { phone: me.phone, text: t }); return Boolean(r && r.status >= 200 && r.status < 300); }
        }, ctx),
        checkReminder: (f, now) => { const r = require("./reminders"); return r.checkFields(f, now, r.DEFAULT_TZ); },
        addReminder: (f, now) => require("./reminders").createScheduled(owner, f, "Jarvis", "jarvis", now),
        fmtWhen: (ms) => { const r = require("./reminders"); return r.fmtWhen(ms, r.DEFAULT_TZ); },
        stashrDo: (o, args, opts) => require("./jarvisActions").run(o, args, opts),
        weather: async (settings, city = "", day = "today") => {
            const w = require("./homeWeather");
            const place = !city || isHomeCity(city, settings.weather) ? settings.weather : await bestPlace(city).catch(() => null);
            if (!place || !Number.isFinite(place.lat)) return "";
            const f = await w.forecast(place, settings.timezone).catch(() => null);
            return f ? w.line(f, day) : "";
        }
    };
}

/** "gurgaon" for a home saved as "Gurugram, Haryana" (old and new names count): home's own coordinates are used then. Pure. */
const CITY_TWINS = [["gurgaon", "gurugram"], ["bombay", "mumbai"], ["calcutta", "kolkata"], ["madras", "chennai"], ["bangalore", "bengaluru"], ["delhi", "new delhi"]];
function isHomeCity(city, home) {
    const c = norm(city), h = norm(home && home.city);
    if (!c || !h) return false;
    if (h.split(" ").includes(c) || h.startsWith(c)) return true;
    return CITY_TWINS.some((pair) => pair.includes(c) && pair.some((x) => h.startsWith(x)));
}

/** A city by name, the most populated match (open-meteo's first hit for "Gurgaon" is a village in Maharashtra). */
async function bestPlace(city, fetchImpl = fetch) {
    const r = await fetchImpl(`https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&format=json&name=${encodeURIComponent(String(city).slice(0, 80))}`, { signal: AbortSignal.timeout(10000) });
    const hits = ((await r.json()).results || []).sort((a, b) => (b.population || 0) - (a.population || 0) || (a.country_code === "IN" ? -1 : 1));
    const h = hits[0];
    return h ? { city: [h.name, h.admin1, h.country].filter(Boolean).join(", ").slice(0, 80), lat: h.latitude, lon: h.longitude } : null;
}

/**
 * The owner's mail through the Gmail connection Money already has (read-only): sender, subject and when, for unread mail of the last
 * two days or a search. Bodies are never read here. -> text
 */
async function mailText(owner, query = "", fetchImpl = fetch) {
    const GmailLink = require("../models/gmailLink");
    const gm = require("./gmailStatements");
    const link = await GmailLink.findOne({ owner }).lean();
    if (!link || !link.enc) return "Gmail is not connected. Connect it once on the Stashr website (Money → Gmail).";
    const User = require("../models/schema");
    const user = await User.findById(owner).select("dataKey");
    const { refreshToken } = gm.open(await user.getDataKey(), link.enc) || {};
    if (!refreshToken) return "The Gmail connection needs to be made again (Money → Gmail).";
    const token = await gm.accessToken(refreshToken, fetchImpl);
    const q = String(query || "").trim() ? String(query).slice(0, 120) : "is:unread newer_than:2d -category:promotions -category:social";
    const list = await (await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=8&q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000) })).json();
    const ids = (list.messages || []).map((m) => m.id);
    if (!ids.length) return query ? `No mail found for “${query}”.` : "No unread mail in the last two days.";
    const rows = await Promise.all(ids.map(async (id) => {
        const m = await (await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000) })).json().catch(() => ({}));
        const h = Object.fromEntries(((m.payload && m.payload.headers) || []).map((x) => [x.name.toLowerCase(), x.value]));
        const from = String(h.from || "").replace(/<[^>]+>/, "").replace(/"/g, "").trim();
        return `${from || "someone"}: ${String(h.subject || "(no subject)").slice(0, 120)}`;
    }));
    return `${ids.length} mail${ids.length > 1 ? "s" : ""}: ` + rows.join("; ");
}

/** "Hey Jarvis, …" / "Jarvis …": the name is not part of the request. */
const stripWake = (t) => String(t || "").replace(/^\s*(hey|hi|ok|okay|hello)?\s*jarvis\b[\s,.:!-]*/i, "").trim();

/** About a family phone ("papa ka phone bajao", "lock mukta's mobile", "mukta ko bolo …"): Jarvis, not the TV and music rules. */
const PHONE_WORDS = /\b(phone|fone|mobile|mobail)\b|\b(ring|lock)\b|\bko (bolo|bol do|batao|bata do|message|msg|likho)\b|\b(message|msg) (karo|bhejo|send)\b/;
// Stashr data and reminders ("is mahine kitna kharch hua", "koi bill due hai", "papa ko kal 9 baje yaad dilana"): also Jarvis.
const DATA_WORDS = /\b(kharch|kharcha|spend|spent|spending|expenses?|salary|balance|bills?|reminders?|remind|yaad dila\w*|linkedin|naukri|jobs?|servers?|websites?|deploy|whatsapp|watsapp|sms|sender|telegram|incidents?|camera|speed test|scenes?|share link|live link|voice|awaaz badlo)\b/;
// The laptop ("mac pe gaana chalao", "laptop ki battery") is Jarvis's: the TV and tablet rules would take the song.
const wantsJarvis = (sentence) => PHONE_WORDS.test(norm(sentence)) || DATA_WORDS.test(norm(sentence)) || /\b(laptop|mac|macbook)\b/.test(norm(sentence));

/** True when this sentence answers the question Jarvis asked last (so "stop" / "ok" are not taken as TV commands). */
function answersPending(owner, sentence, now = Date.now()) {
    const n = norm(sentence);
    return Boolean(takePending(owner, now)) && (YES.test(n) || NO.test(n));
}

/**
 * think() with a time budget: when the model has not answered within `budgetMs`, this returns "thinking" at once and hands the
 * real answer to `late(out)` when it comes (the tablet's request gives up after 20 s; the answer is then shown on the tablet).
 */
async function ask(owner, sentence, { deps, budgetMs = 0, late = null, onText = null } = {}) {
    const work = think(owner, stripWake(sentence), deps, { onText });
    if (!budgetMs) return work;
    let timer;
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); });
    const first = await Promise.race([work, slow]);
    clearTimeout(timer);
    if (first) return first;
    work.then((out) => (late ? late(out) : null)).catch(() => {});
    return { reply: "Jarvis is thinking… the answer will show on the tablet in a moment.", by: "jarvis", later: true };
}

/** Is a brain there? -> { ready, model, brains } (for the page). Groq counts as ready when it has keys. */
async function modelStatus(fetchImpl = fetch) {
    const llm = require("./jarvisLLM");
    const groq = llm.groqKeys().length;
    const local = await localStatus(fetchImpl);
    return { ...local, ready: Boolean(groq) || local.ready, groq: groq ? { keys: groq, model: llm.groqModel() } : null, local };
}

async function localStatus(fetchImpl) {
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

module.exports = { needsResearch, speed, timings, HOME_WORDS, macIntent, ackFor, localForm, allToolsCompact, deviceWord, schemasFor, isHomeCity, bestPlace, onLaptop, roleLabel, agent, persona, cleanReply, mailText, TOOL_SCHEMAS, intentOf, messageText, aliasMap, withAliases, ask, answersPending, wantsJarvis, stripWake, think, runTool, parseReply, matchPhone, phoneLine, realDeps, contextOf, modelStatus, TOOLS, pending, CONFIRM_MS };
