/*
 * Puts training/test examples in the in-house model's fixed prompt form (utils/jarvis.js localForm): the same system message
 * and the full short tool list every time, the moment's context in [brackets] before the question. Training in exactly the
 * form the model is asked in is what makes its answers right; the fixed form is what makes them fast on the CPU.
 *   node ml/jarvis/toLocalForm.js in.jsonl out.jsonl
 * Examples with another system message (general function calling from public data) keep their own tools.
 */
const fs = require("fs");
const readline = require("readline");

const JARVIS = /^You are Jarvis, Tanush's personal assistant/;

/** One example ({ messages, tools?, expect? }) -> the same in local form. Pure apart from the tool list. */
function convert(ex) {
    const sys = ex && ex.messages && ex.messages[0];
    if (!sys || sys.role !== "system" || !JARVIS.test(String(sys.content || ""))) return ex;
    const { messages, tools } = require("../../utils/jarvis").localForm(ex.messages);
    return { ...ex, messages, tools };
}

async function file(input, output) {
    const out = fs.createWriteStream(output);
    let n = 0;
    for await (const line of readline.createInterface({ input: fs.createReadStream(input) })) {
        if (!line.trim()) continue;
        out.write(JSON.stringify(convert(JSON.parse(line))) + "\n"); n++;
    }
    await new Promise((r) => out.end(r));
    return n;
}

if (require.main === module) {
    const [i, o] = process.argv.slice(2);
    file(i, o).then((n) => console.log(`local form: ${n} examples -> ${o}`)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { convert, file };
