/*
 * A form the tablet's own rules cannot work out (no application form on the page, or no recognisable submit button): the model looks
 * at the page's buttons the way a person would and says which one to press. It only ever chooses one of the buttons the tablet
 * listed, never one that signs in, shares, saves, uploads or deletes; nothing personal is sent to it (page title and button texts).
 */
const ai = require("./aiOrchestrator");

const NEVER = /sign ?in|log ?in|sign ?up|log ?out|register|create (an )?account|continue with|with (google|linkedin|facebook|apple|indeed|seek)|google|facebook|upload|attach|delete|remove|share|\bsave\b|cancel|\bback\b|cookie|accept all|subscribe|job alert|refer|talent (community|network|pool)|follow|autofill|import/i;
const SENDS = /submit|apply|send|finish|complete|confirm/i;

/** The buttons a press is allowed on. -> [{ i, text }] */
function allowed(buttons, kind) {
    return (Array.isArray(buttons) ? buttons : []).slice(0, 60)
        .map((b, i) => ({ i, text: String((b && b.text) || "").replace(/\s+/g, " ").trim().slice(0, 80) }))
        .filter((b) => b.text && !NEVER.test(b.text) && (kind !== "submit" || SENDS.test(b.text)));
}

/** -> { i } of the button to press (its place in the tablet's list), or { i: -1 }. */
async function pickButton({ kind = "open", title = "", buttons = [] } = {}, opts = {}) {
    const list = allowed(buttons, kind);
    if (!list.length) return { i: -1 };
    const goal = kind === "submit" ? "sends the filled job application (the final submit button)" : "opens the job application form on this page";
    const r = await ai.run("pick_button", {
        system: `You are looking at a company's job page like a person who wants to apply. Choose the one button that ${goal}. If none does, answer -1. Reply {"choice": <number>}.`,
        untrusted: `Page: ${String(title).slice(0, 120)}\nButtons:\n${list.map((b, n) => `${n}. ${b.text}`).join("\n")}`,
        validate: (d) => (Number.isInteger(d.choice) && d.choice >= -1 && d.choice < list.length ? true : "choice out of range"),
        ...opts
    });
    const picked = r.ok ? list[r.data.choice] : null;
    return { i: picked ? picked.i : -1, text: picked ? picked.text : "" };
}

module.exports = { pickButton, allowed };
