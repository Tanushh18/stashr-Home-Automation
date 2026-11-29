/*
 * The big Jarvis training set (docs/JARVIS_PLAN_2.md §2), built on the server (it has the Groq key and the data).
 *   node ml/jarvis/buildBig.js [outDir]          default ~/stashr-jarvis/big
 * Every Groq answer is cached in outDir/cache, so a re-run only asks for what is missing (and survives Groq's limits).
 *
 * Parts (each example is in the exact shape Jarvis uses: its system message, the tools that sentence would get, the answer):
 *   stashr   every Jarvis tool and every Stashr action, ~24 ways to ask each (Hinglish, English, Hindi script), with the right call
 *   howto    "how do I … in Stashr" questions answered from docs/STASHR_FUNCTIONS.md
 *   persona  huggingface.co/datasets/Anant1/Jarvis-Training-Data, rewritten as Stashr's Jarvis (made by Tanush)
 *   general  general questions (databricks-dolly-15k, CC BY-SA) answered short and warm by Groq, some in Hinglish
 *   tools    NousResearch/hermes-function-calling-v1 single-turn calls (Apache-2.0): general function calling
 *   real     the owner's own conversations with Groq's answers (models/jarvisTurn.js)
 * 10% of the Stashr part is held out (test-cases.jsonl) for the score: does the model pick the same tool/action?
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const OUT = process.argv[2] || path.join(os.homedir(), "stashr-jarvis", "big");
const CACHE = path.join(OUT, "cache");
const HF = "https://datasets-server.huggingface.co/rows";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 16);
let rnd = 11; const random = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

/** Runs `fn` over items, `limit` at a time (one per Groq key), keeping the order of the results. */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length); let next = 0;
    await Promise.all(Array.from({ length: Math.max(1, limit) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
    return out;
}
const PARALLEL = () => Math.max(1, require("../../utils/aiAssistant").keysOf({ key: "GROQ_API_KEY" }).length);
const GROQ_MODELS = (process.env.JARVIS_DATA_MODELS || "openai/gpt-oss-120b,openai/gpt-oss-20b").split(",").map((m) => m.trim()).filter(Boolean);
let turn = 0;
/** One Groq call with a JSON answer, cached by its prompt. Waits and retries through rate limits. */
async function groqJson(key, system, prompt, { maxTokens = 3000 } = {}) {
    const file = path.join(CACHE, key + ".json");
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    const ai = require("../../utils/aiAssistant");
    for (let attempt = 0; attempt < 9; attempt++) {
        // Groq's free limits are per model: taking the models in turn triples how fast the set is written.
        process.env.GROQ_MODEL = GROQ_MODELS[turn++ % GROQ_MODELS.length];
        const r = await ai.complete(system, prompt, { maxTokens, exclude: "local" }).catch(() => null);
        const text = r && r.text;
        const m = text && text.match(/\{[\s\S]*\}/);
        if (m) {
            try { const j = JSON.parse(m[0]); fs.writeFileSync(file, JSON.stringify(j)); await sleep(800); return j; } catch { /* retry */ }
        }
        await sleep(attempt < GROQ_MODELS.length ? 2000 : 20000 * attempt);   // limited or bad JSON: the next model, then wait
    }
    return null;
}

async function hfRows(dataset, config, split, total, step = 100) {
    const file = path.join(CACHE, "hf-" + hash(dataset + config + total) + ".json");
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    const rows = [];
    for (let off = 0; off < total; off += step) {
        const r = await fetch(`${HF}?dataset=${encodeURIComponent(dataset)}&config=${config}&split=${split}&offset=${off}&length=${step}`, { signal: AbortSignal.timeout(60000) });
        const j = await r.json().catch(() => ({}));
        if (!j.rows || !j.rows.length) break;
        rows.push(...j.rows.map((x) => x.row));
        await sleep(400);
    }
    fs.writeFileSync(file, JSON.stringify(rows));
    return rows;
}

const MAKER = "You write training data for Jarvis, the voice assistant inside Stashr, a home app made by Tanush for his family in Gurugram, India (Papa = Parveen, Mummy = Mukta). Reply with ONE JSON object only.";

/** The system message Jarvis really sends (persona with family names), at a fixed moment so examples are stable. */
function systemFor() {
    const j = require("../../utils/jarvis");
    return j.persona({ people: ["Papa", "Mummy", "Tanush"], aliases: {}, facts: [], home: "Gurugram", now: Date.parse("2026-11-29T10:30:00+05:30"), tz: "Asia/Kolkata" });
}

/** A Qwen chat example: the conversation, the tools that sentence gets, and the answer (a tool call or words). */
function example(q, target, { tools = null, system = systemFor() } = {}) {
    const answer = target.call
        ? { role: "assistant", content: "", tool_calls: [{ type: "function", function: { name: target.call.name, arguments: target.call.args || {} } }] }
        : { role: "assistant", content: String(target.text || "").trim() };
    return { messages: [{ role: "system", content: system }, { role: "user", content: q }, answer], ...(tools ? { tools } : {}) };
}

/* ── 1. Stashr tools and actions ── */
async function partStashr() {
    const j = require("../../utils/jarvis");
    const acts = require("../../utils/jarvisActions");
    const items = [
        ...j.TOOLS.filter((t) => t.name !== "stashr_do").map((t) => ({ key: t.name, tool: t.name, what: t.use, params: Object.keys(t.params || {}) })),
        ...acts.ACTIONS.map((a) => ({ key: "a-" + a.name, tool: "stashr_do", action: a.name, what: a.say, params: ["value", "to", "text"] }))
    ];
    const out = [], missed = [];
    const results = await mapLimit(items, PARALLEL(), (it) => {
        const prompt = `Function: ${it.action || it.tool}\nWhat it does: ${it.what}\nArguments it can take: ${it.params.join(", ") || "none"}${it.action ? " (fill only the ones the sentence gives)" : ""}.\n\n` +
            `Write 24 different things a family member might SAY or TYPE to Jarvis that should run exactly this function: 10 in Hinglish (Hindi in Roman letters, like "papa ka phone bajao"), 8 in English, 6 in Hindi script (Devanagari). ` +
            `Make them natural and varied: short voice commands, polite requests, questions, a few with small typos; mention Stashr words (WhatsApp sender, tablet, bill, LinkedIn…) the way a person would. ` +
            `Return {"items":[{"q":"the sentence","args":{${it.params.length ? it.params.map((p) => `"${p}":"…"`).join(",") : ""}}}]} using exactly these argument names, with only the ones the sentence gives (e.g. ${it.params[0] ? `"${it.params[0]}":"papa"` : "{}"}).`;
        return groqJson("p2-" + it.key, MAKER, prompt).then((r) => { process.stdout.write("."); return r; });
    });
    for (const [idx, it] of items.entries()) {
        const res = results[idx];
        for (const row of (res && res.items) || []) {
            const q = String(row.q || "").trim();
            if (!q || q.length > 200) continue;
            const args = row.args && typeof row.args === "object" ? Object.fromEntries(Object.entries(row.args).filter(([k, v]) => it.params.includes(k) && v !== "" && v !== null)) : {};
            const tools = j.schemasFor(q);
            if (it.action) {
                // The model is only shown the actions a sentence's words point to: an example whose action is not shown would teach a guess.
                if (!acts.actionsFor(q).some((a) => a.name === it.action)) { missed.push(`${it.action}: ${q}`); continue; }
                out.push({ part: "stashr", expect: it.action, ex: example(q, { call: { name: "stashr_do", args: { action: it.action, ...args } } }, { tools }) });
            } else {
                out.push({ part: "stashr", expect: it.tool, ex: example(q, { call: { name: it.tool, args } }, { tools }) });
            }
        }
    }
    console.log(`\nstashr: ${out.length} examples from ${items.length} functions; ${missed.length} sentences dropped (their words did not point to the action's area)`);
    fs.writeFileSync(path.join(OUT, "missed-areas.txt"), missed.join("\n"));
    return out;
}

/* ── 2. How Stashr works ── */
async function partHowto() {
    const doc = require("./functionsDoc").build();
    const chunks = doc.split(/\n(?=## |### )/).filter((c) => c.length > 200);
    const out = [];
    const got = await mapLimit(chunks, PARALLEL(), (c, i) => groqJson("p2-howto-" + i, MAKER, `From this part of Stashr's guide, write 25 questions a family member might ask Jarvis about how Stashr works (Hinglish and English mixed), each with a short, correct answer (1-3 sentences, same language as the question, Hinglish in Roman letters, never Devanagari in answers) based ONLY on the text.\n\n${c.slice(0, 6000)}\n\nReturn {"items":[{"q":"…","a":"…"}]}`));
    for (const res of got) {
        for (const row of (res && res.items) || []) if (row.q && row.a) out.push({ part: "howto", ex: example(String(row.q), { text: row.a }, { tools: require("../../utils/jarvis").schemasFor(String(row.q)) }) });
    }
    console.log(`howto: ${out.length}`);
    return out;
}

/* ── 3. Persona ── */
async function partPersona() {
    // Rewritten by code (no Groq calls): the answers keep their meaning, the maker becomes Tanush and the app Stashr.
    const rows = await hfRows("Anant1/Jarvis-Training-Data", "default", "train", 600);
    const fix = (t) => String(t || "")
        .replace(/Anant\s*Sharma|Anant/gi, "Tanush")
        .replace(/Virtual Artificial Intelligence|J\.?A\.?R\.?V\.?I\.?S\.?(?=[\s,.])/g, "Jarvis")
        .replace(/OpenAI|Google|Microsoft|Meta/g, "Tanush")
        .replace(/\s+,/g, ",").replace(/\s{2,}/g, " ").trim();
    const out = rows.map((r) => ({ q: [r.instruction, r.input].filter(Boolean).join("\n"), a: fix(r.output) }))
        .filter((x) => x.q && x.a && x.a.length < 600 && !/terabyte|training data|parameters/i.test(x.a))
        .map((x) => ({ part: "persona", ex: example(x.q, { text: x.a }) }));
    console.log(`persona: ${out.length} (from ${rows.length})`);
    return out;
}

/* ── 4. General questions ── */
async function partGeneral() {
    const rows = await hfRows("databricks/databricks-dolly-15k", "default", "train", 3000);
    const qs = shuffle(rows.filter((r) => ["open_qa", "general_qa", "brainstorming", "classification", "creative_writing"].includes(r.category) && !r.context && String(r.instruction).length < 220)).slice(0, Number(process.env.JARVIS_GENERAL || 150));
    const out = [];
    const starts = []; for (let i = 0; i < qs.length; i += 10) starts.push(i);
    const got = await mapLimit(starts, PARALLEL(), (i) => {
        const batch = qs.slice(i, i + 10).map((r) => r.instruction);
        return groqJson("p2-general-" + i, MAKER, `Answer each question as Jarvis would SAY it out loud: correct, warm, 1-4 short sentences, no lists or markdown. Then also give the same question asked in Hinglish with a Hinglish answer (Roman letters).\n\n${JSON.stringify(batch)}\n\nReturn {"items":[{"q":"…","a":"…"}]} with both versions of every question.`);
    });
    for (const res of got) {
        for (const row of (res && res.items) || []) if (row.q && row.a) out.push({ part: "general", ex: example(String(row.q), { text: row.a }, { tools: require("../../utils/jarvis").schemasFor(String(row.q)) }) });
    }
    console.log(`general: ${out.length}`);
    return out;
}

/* ── 5. General function calling (Hermes) ── */
async function partTools() {
    // Hermes single-turn calls plus Glaive function calling (both Apache-2.0, same conversation format).
    const rows = [...shuffle(await hfRows("NousResearch/hermes-function-calling-v1", "func_calling_singleturn", "train", 1900)).slice(0, 900),
        ...shuffle(await hfRows("NousResearch/hermes-function-calling-v1", "glaive_func_calling", "train", 5300)).slice(0, Number(process.env.JARVIS_GLAIVE || 900))];
    const out = [];
    for (const r of rows) {
        try {
            const conv = r.conversations || [];
            const human = conv.find((c) => c.from === "human"), gpt = conv.find((c) => c.from === "gpt");
            const tools = typeof r.tools === "string" ? JSON.parse(r.tools) : r.tools;
            const calls = [...String((gpt && gpt.value) || "").matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)].map((m) => JSON.parse(m[1].replace(/'/g, '"')));
            if (!human || !calls.length || !Array.isArray(tools) || JSON.stringify(tools).length > 6000) continue;
            const ex = { messages: [{ role: "system", content: "You are Jarvis, a helpful assistant. Use the tools when they fit." }, { role: "user", content: human.value }, { role: "assistant", content: "", tool_calls: calls.map((c) => ({ type: "function", function: { name: c.name, arguments: c.arguments || {} } })) }], tools };
            out.push({ part: "tools", ex });
        } catch { /* a row that does not parse is skipped */ }
    }
    console.log(`tools: ${out.length}`);
    return out;
}

/** Groq answering with Jarvis's real tool list (the teacher): -> { name, args } | { text } | null. Cached. */
async function teacher(key, q) {
    const file = path.join(CACHE, key + ".json");
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    const llm = require("../../utils/jarvisLLM");
    const tools = require("../../utils/jarvis").schemasFor(q);
    for (let attempt = 0; attempt < 6; attempt++) {
        try {
            const r = await llm.chat({ messages: [{ role: "system", content: systemFor() }, { role: "user", content: q }], tools, mode: "cloud", maxTokens: 300 });
            if (r.provider !== "groq") throw new Error("not groq");
            const c = (r.toolCalls || [])[0];
            const out = c ? { name: c.name, args: c.args || {} } : (r.content ? { text: String(r.content).trim() } : null);
            fs.writeFileSync(file, JSON.stringify(out)); return out;
        } catch { await sleep(3000 * (attempt + 1)); }
    }
    return null;
}

/* ── 7. Voice-assistant commands (Amazon MASSIVE, English + Hindi; Apache-2.0), labelled by Groq with Jarvis's tools ── */
async function partMassive() {
    const KEEP = /^(weather_query|news_query|play_music|music_query|email_query|email_querycontact|qa_factoid|qa_definition|qa_maths|qa_currency|general_quirky|general_joke|datetime_query|recommendation_|social_query|transport_query|iot_|calendar_query|lists_query|play_podcasts|play_radio|audio_volume)/;
    const out = [];
    for (const lang of ["hi", "en"]) {
        const rows = await hfRows("mteb/amazon_massive_intent", lang, "train", 4000);
        const picked = shuffle(rows.filter((r) => KEEP.test(r.label_text))).slice(0, Number(process.env.JARVIS_MASSIVE || 350));
        const got = await mapLimit(picked, PARALLEL(), (r) => teacher("m-" + lang + "-" + hash(r.text), r.text));
        picked.forEach((r, i) => {
            const t = got[i];
            if (!t) return;
            const tools = require("../../utils/jarvis").schemasFor(r.text);
            if (t.name && !tools.some((x) => x.function.name === t.name)) return;
            out.push({ part: "massive", expect: t.name === "stashr_do" ? (t.args || {}).action : t.name || "answer", ex: example(r.text, t.name ? { call: { name: t.name, args: t.args } } : { text: t.text }, { tools }) });
        });
    }
    console.log(`massive: ${out.length}`);
    return out;
}

/* ── 8. Hinglish chat (DSMJ910/hinglish-instruct-10k, Apache-2.0): short answers only, as they are ── */
async function partHinglish() {
    const rows = await hfRows("DSMJ910/hinglish-instruct-10k", "default", "train", 3000);
    const out = shuffle(rows.filter((r) => r.user_message && r.assistant_response && r.assistant_response.length < 500 && !/[\u0900-\u097F]/.test(r.assistant_response)))
        .slice(0, Number(process.env.JARVIS_HINGLISH || 400))
        .map((r) => ({ part: "hinglish", ex: example(r.user_message, { text: r.assistant_response }, { tools: require("../../utils/jarvis").schemasFor(r.user_message) }) }));
    console.log(`hinglish: ${out.length}`);
    return out;
}

/* ── 9. General conversation (HuggingFaceH4/ultrachat_200k, MIT): first questions, answered short by Groq as Jarvis ── */
async function partUltra() {
    const rows = await hfRows("HuggingFaceH4/ultrachat_200k", "default", "train_sft", 1500);
    const qs = shuffle(rows.map((r) => String(r.prompt || "")).filter((q) => q.length > 15 && q.length < 300)).slice(0, Number(process.env.JARVIS_ULTRA || 300));
    const starts = []; for (let i = 0; i < qs.length; i += 10) starts.push(i);
    const got = await mapLimit(starts, PARALLEL(), (i) => groqJson("p3-ultra-" + i, MAKER, `Answer each question as Jarvis would SAY it: correct, helpful, warm, 2-5 short sentences, no lists or markdown.\n\n${JSON.stringify(qs.slice(i, i + 10))}\n\nReturn {"items":[{"q":"…","a":"…"}]}`));
    const out = [];
    for (const res of got) for (const row of (res && res.items) || []) if (row.q && row.a) out.push({ part: "ultra", ex: example(String(row.q), { text: row.a }, { tools: require("../../utils/jarvis").schemasFor(String(row.q)) }) });
    console.log(`ultra: ${out.length}`);
    return out;
}

/* ── 10. Precision: look-alike requests per area (status vs on vs off, tablet vs TV vs Mac, papa vs mummy) and asking back ── */
async function partContrast() {
    const acts = require("../../utils/jarvisActions");
    const j = require("../../utils/jarvis");
    const areas = [...new Set(acts.ACTIONS.map((a) => a.area))];
    const groups = [...areas.map((area) => ({ key: "area-" + area, list: acts.ACTIONS.filter((a) => a.area === area).map((a) => ({ id: a.name, what: a.say })) })),
        { key: "phones", list: j.TOOLS.filter((t) => /where_is|refresh_location|ring_phone|message_phone|lock_phone|family_status|history|call_from_phone|open_on_phone/.test(t.name)).map((t) => ({ id: t.name, what: t.use })) },
        { key: "media", list: j.TOOLS.filter((t) => /play_music|play_youtube|media|home$|home_status|laptop_status/.test(t.name)).map((t) => ({ id: t.name, what: t.use })) }];
    const got = await mapLimit(groups, PARALLEL(), (g) => groqJson("p3-contrast-" + g.key, MAKER, `These Jarvis functions are easy to confuse:\n${g.list.map((x) => `- ${x.id}: ${x.what}`).join("\n")}\n\nWrite 40 short requests (Hinglish, English, a few Hindi script) that a person would say, where each one clearly needs exactly ONE of these functions — make neighbouring requests differ by one word (status vs on vs off, papa vs mummy, tablet vs TV vs Mac). Also add 6 requests that are missing needed information (e.g. "message bhejo" without whom); for those the right answer is a short question back (id "ask", and give "a": the question in the same language).\n\nReturn {"items":[{"q":"…","id":"<function id or ask>","args":{…},"a":"only for ask"}]}`));
    const out = [];
    groups.forEach((g, gi) => {
        for (const row of (got[gi] && got[gi].items) || []) {
            const q = String(row.q || "").trim(); if (!q) continue;
            const tools = j.schemasFor(q);
            if (row.id === "ask") { if (row.a) out.push({ part: "contrast", expect: "answer", ex: example(q, { text: row.a }, { tools }) }); continue; }
            const isAction = acts.ACTION[row.id];
            if (isAction) {
                if (!acts.actionsFor(q).some((a) => a.name === row.id)) continue;
                out.push({ part: "contrast", expect: row.id, ex: example(q, { call: { name: "stashr_do", args: { action: row.id, ...(row.args || {}) } } }, { tools }) });
            } else if (tools.some((x) => x.function.name === row.id)) {
                out.push({ part: "contrast", expect: row.id, ex: example(q, { call: { name: row.id, args: row.args || {} } }, { tools }) });
            }
        }
    });
    console.log(`contrast: ${out.length}`);
    return out;
}

/* ── 11. Follow-ups: a second question that only makes sense after the first ("aur mummy?") ── */
async function partFollowups() {
    const res = await groqJson("p3-followups", MAKER, `Write 60 two-turn conversations with Jarvis where the SECOND user message only makes sense after the first (Hinglish mostly). Use only these functions: where_is(person), weather(city, day), play_music(query, where), stashr_do(action) with actions bills_due, whatsapp_status, jobs_status, sms_status, reminders_list, servers_overview. Example: "papa kahan hai?" -> where_is {person:"papa"}; Jarvis says "Papa office mein hain."; then "aur mummy?" -> where_is {person:"mummy"}.\n\nReturn {"items":[{"q1":"…","call1":{"name":"…","args":{}},"reply1":"what Jarvis said","q2":"…","call2":{"name":"…","args":{}}}]}`, { maxTokens: 6000 });
    const out = [];
    for (const it of (res && res.items) || []) {
        if (!it.q1 || !it.q2 || !it.call2 || !it.call2.name || !it.reply1) continue;
        const tools = require("../../utils/jarvis").schemasFor(it.q1 + " " + it.q2);
        if (!tools.some((x) => x.function.name === it.call2.name)) continue;
        out.push({ part: "followup", ex: { messages: [{ role: "system", content: systemFor() }, { role: "user", content: it.q1 }, { role: "assistant", content: String(it.reply1) }, { role: "user", content: it.q2 }, { role: "assistant", content: "", tool_calls: [{ type: "function", function: { name: it.call2.name, arguments: it.call2.args || {} } }] }], tools } });
    }
    console.log(`followups: ${out.length}`);
    return out;
}

/* ── 12. CLINC150 (CC-BY-3.0): assistant requests incl. "out of scope" ones, and SNIPS (Apache-2.0): voice commands.
 *  Groq labels each with Jarvis's real tools, so an out-of-scope request teaches "answer, do not fire an action". ── */
async function partIntents() {
    const clinc = await hfRows("clinc/clinc_oos", "plus", "train", 4000);
    const snips = (await hfRows("benayas/snips", "default", "train", 4000)).filter((r) => /GetWeather|PlayMusic|SearchCreativeWork|AddToPlaylist/.test(r.category));
    const picked = [...shuffle(clinc).slice(0, Number(process.env.JARVIS_CLINC || 400)), ...shuffle(snips).slice(0, Number(process.env.JARVIS_SNIPS || 200))].map((r) => String(r.text || "")).filter((t) => t.length > 3);
    const got = await mapLimit(picked, PARALLEL(), (q) => teacher("i-" + hash(q), q));
    const out = [];
    picked.forEach((q, i) => {
        const t = got[i]; if (!t) return;
        const tools = require("../../utils/jarvis").schemasFor(q);
        if (t.name && !tools.some((x) => x.function.name === t.name)) return;
        out.push({ part: "intents", expect: t.name === "stashr_do" ? (t.args || {}).action : t.name || "answer", ex: example(q, t.name ? { call: { name: t.name, args: t.args } } : { text: t.text }, { tools }) });
    });
    console.log(`intents: ${out.length}`);
    return out;
}

/* ── 13. Kaggle (downloaded to ~/stashr-jarvis/kaggle with the owner's Kaggle token): smart-home commands (CC0), vague
 *  smart-home commands (Apache-2.0: teaches asking back), voice-search queries (Apache-2.0). Labelled by Groq for Stashr. ── */
async function partKaggle() {
    const K = path.join(os.homedir(), "stashr-jarvis", "kaggle");
    const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean) : []);
    const csvCol = (f, col) => { const L = lines(f); const head = (L[0] || "").split(","); const i = head.indexOf(col); return i < 0 ? [] : L.slice(1).map((l) => l.split(",")[i]).filter(Boolean); };
    const home = shuffle([...new Set(csvCol(path.join(K, "smart-home-commands-dataset", "dataset.csv"), "Sentence"))]).slice(0, Number(process.env.JARVIS_KAGGLE_HOME || 150));
    const vague = shuffle([...new Set(lines(path.join(K, "on-device-vcu-llm-vague-smart-home-commands", "dataset", "home_assistant_train_after_filter.jsonl")).map((l) => {
        try {
            const u = (JSON.parse(l).conversations || []).find((c) => c.from === "user");
            const v = String((u && u.value) || "");
            const m = /User command:\s*(.+?)(\n|$)/.exec(v);
            return m ? m[1].trim() : v.length < 200 && !v.includes("\n") ? v.trim() : "";
        } catch { return ""; }
    }).filter(Boolean))]).slice(0, Number(process.env.JARVIS_KAGGLE_VAGUE || 250));
    const voice = [...new Set(csvCol(path.join(K, "voice-search-1500-conversational-queries-2025", "voice_search_query_captures.csv"), "query_text"))];
    const picked = [...home, ...vague, ...voice].filter((q) => q.length > 3 && q.length < 250);
    const got = await mapLimit(picked, PARALLEL(), (q) => teacher("k-" + hash(q), q));
    const out = [];
    picked.forEach((q, i) => {
        const t = got[i]; if (!t) return;
        const tools = require("../../utils/jarvis").schemasFor(q);
        if (t.name && !tools.some((x) => x.function.name === t.name)) return;
        out.push({ part: "kaggle", expect: t.name === "stashr_do" ? (t.args || {}).action : t.name || "answer", ex: example(q, t.name ? { call: { name: t.name, args: t.args } } : { text: t.text }, { tools }) });
    });
    console.log(`kaggle: ${out.length} (home ${home.length}, vague ${vague.length}, voice ${voice.length})`);
    return out;
}

/* ── 6. Real conversations ── */
async function partReal() {
    require("dotenv").config({ path: path.join(__dirname, "../../config.env"), quiet: true });
    const mongoose = require("mongoose");
    if (mongoose.connection.readyState !== 1) await mongoose.connect(process.env.MONGO_URL);
    const rows = await require("../../models/jarvisTurn").find({ provider: "groq" }).sort({ at: -1 }).limit(6000).lean();
    const { train } = require("./buildData").build(rows, require("../../utils/jarvis").schemasFor);
    console.log(`real: ${train.length}`);
    return train.map((ex) => ({ part: "real", ex }));
}

async function main() {
    fs.mkdirSync(CACHE, { recursive: true });
    require("dotenv").config({ path: path.join(__dirname, "../../config.env"), quiet: true });
    const parts = [await partStashr(), await partHowto(), await partPersona(), await partGeneral(), await partTools(), await partReal(),
        await partMassive(), await partHinglish(), await partUltra(), await partContrast(), await partFollowups(), await partIntents(), await partKaggle()];
    const all = parts.flat();
    const train = [], test = [];
    for (const it of all) {
        if (["stashr", "contrast", "massive", "intents", "kaggle"].includes(it.part) && it.expect && parseInt(hash(JSON.stringify(it.ex.messages[1])).slice(0, 6), 16) % 10 === 0) {
            test.push({ messages: it.ex.messages.slice(0, -1), tools: it.ex.tools, expect: it.expect });
        } else train.push(it.ex);
    }
    const w = (f, list) => fs.writeFileSync(path.join(OUT, f), list.map((x) => JSON.stringify(x)).join("\n") + "\n");
    w("train.jsonl", shuffle(train));
    // The focused set for the first (Mac) training: every Stashr function a few ways, some how-to, general and persona, all real
    // conversations. The full set stays for the server's nightly training.
    const held = new Set(test.map((t) => JSON.stringify(t.messages[1])));
    const perFn = {}, cap = { howto: 120, general: 120, persona: 80, tools: 0 }, taken = {};
    const focused = all.filter((it) => {
        if (held.has(JSON.stringify(it.ex.messages[1]))) return false;
        if (it.part === "stashr") return (perFn[it.expect] = (perFn[it.expect] || 0) + 1) <= 6;
        if (it.part === "real") return true;
        return (taken[it.part] = (taken[it.part] || 0) + 1) <= (cap[it.part] ?? 0);
    }).map((it) => it.ex);
    w("focused.jsonl", shuffle(focused));
    console.log(`focused set: ${focused.length}`);
    w("test-cases.jsonl", test);
    const counts = Object.fromEntries(["stashr", "howto", "persona", "general", "tools", "real", "massive", "hinglish", "ultra", "contrast", "followup", "intents", "kaggle"].map((p) => [p, all.filter((x) => x.part === p).length]));
    // What is new since the first sets (for the next training round on top of run 2).
    w("more.jsonl", shuffle(train.filter((ex) => !["stashr", "howto", "persona", "general", "tools", "real"].includes((all.find((x) => x.ex === ex) || {}).part))));
    fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify({ at: new Date().toISOString(), train: train.length, focused: focused.length, test: test.length, counts }, null, 2));
    console.log(`DONE train ${train.length}, held out ${test.length}`, counts);
    process.exit(0);
}

if (require.main === module) main().catch((e) => { console.error("buildBig failed:", e); process.exit(1); });
module.exports = { example, systemFor };
