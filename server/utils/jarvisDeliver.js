/**
 * "Make a 3-day itinerary for Rishikesh and mail me the PDF", "send that to me on WhatsApp", "telegram me today's news":
 * Jarvis makes the content (live web research for anything new, or its last answer for "that / it"), then delivers it to the
 * owner only: e-mail (Brevo, with a PDF attached), WhatsApp from the home tablet to the owner's own number, Telegram, and a notice
 * on the owner's own phone (Stashr Location).
 * Only ever to the owner himself, so no "yes" is needed; anything to someone else stays with the confirmed WhatsApp tools.
 */
const CHANNEL_WORDS = { email: /\b(e-?mail|mail|gmail|inbox)\b/, whatsapp: /\b(whatsapp|whats app|watsapp|wa)\b/, telegram: /\b(telegram|tg)\b/, phone: /\b(phone|mobile|fone)\b/ };
const SEND = /\b(send|mail|email|e-mail|whatsapp|telegram|share|forward|bhejo|bhej do|bhej)\b/;
const TO_ME = /\b(me|mujhe|myself|my|mere|mera|meri)\b/;

/** -> { channels: [..], pdf, task, useLast } or null when the sentence is not a "send it to me". Pure. */
function parse(text) {
    const n = String(text || "").toLowerCase();
    if (!SEND.test(n) || !TO_ME.test(n)) return null;
    let channels = Object.keys(CHANNEL_WORDS).filter((c) => CHANNEL_WORDS[c].test(n));
    // "Send it to my phone on WhatsApp": the app named wins; "send this to my phone": a notice on the owner's own phone.
    if (channels.length > 1) channels = channels.filter((c) => c !== "phone");
    if (!channels.length) return null;
    if (/\b(mummy|papa|mom|dad|family|group|parveen|mukta)\b/.test(n)) return null;          // to someone else: not this path
    const pdf = /\bpdf\b/.test(n) || /\b(document|doc|file)\b/.test(n);
    // The task is what is left after the delivery words: "make an itinerary for goa" from "... and mail me the pdf".
    const task = n.replace(/\b(and\s+)?(then\s+)?(please\s+)?(send|mail|email|e-mail|whatsapp|telegram|share|forward|bhejo|bhej do|bhej)\b.*$/, "")
        .replace(/^\s*(hey|ok|okay)\s+jarvis[\s,]*/, "").replace(/\s+/g, " ").trim();
    const useLast = task.split(" ").filter((w) => w.length > 2).length < 3 || /^(it|that|this|the (answer|details|above)|isko|ye|yeh)\b/.test(task);
    return { channels: [...new Set(channels)], pdf, task: useLast ? "" : task, useLast };
}

/* ───────── a small, dependency-free PDF (text pages, Helvetica) ───────── */
function pdfOf(title, body) {
    const ascii = (s) => String(s).replace(/₹/g, "Rs. ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[^\x20-\x7E\n]/g, "");
    const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const wrap = (line, max) => { const out = []; let cur = ""; for (const w of line.split(" ")) { if ((cur + " " + w).trim().length > max) { if (cur) out.push(cur); cur = w; } else cur = (cur + " " + w).trim(); } out.push(cur); return out; };
    const lines = [];
    for (const para of ascii(body).split("\n")) { if (!para.trim()) { lines.push(""); continue; } lines.push(...wrap(para.trim(), 92)); }
    const perPage = 52, pages = [];
    for (let i = 0; i < Math.max(1, lines.length); i += perPage) pages.push(lines.slice(i, i + perPage));
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
    const pagesId = objs.length + 1; objs.push(null);
    const kids = [];
    pages.forEach((pl, pi) => {
        let s = "BT\n";
        if (pi === 0) s += `/F2 16 Tf 50 800 Td (${esc(ascii(title).slice(0, 80))}) Tj\n/F1 10.5 Tf 0 -26 Td\n`; else s += "/F1 10.5 Tf 50 800 Td\n";
        for (const l of pl) s += `(${esc(l)}) Tj 0 -14.5 Td\n`;
        s += "ET";
        const content = add(`<< /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`);
        kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
    const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    let out = "%PDF-1.4\n";
    const offsets = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out);
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(out, "binary");
}

const htmlOf = (title, body) => `<h2 style="font-family:Arial">${title.replace(/</g, "&lt;")}</h2><div style="font-family:Arial;font-size:14px;line-height:1.5">${body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</div><p style="color:#888;font-size:12px">Sent by Jarvis (Stashr)</p>`;
const titleOf = (task) => { const t = task.replace(/^(make|create|prepare|write|plan|give me|find|get)\s+(me\s+)?(a|an|the)?\s*/i, ""); return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 70) || "From Jarvis"; };

/** Makes (if needed) and delivers. deps: { research, lastAnswer, mail, telegram, whatsapp, userEmail }. -> spoken reply. */
async function run(owner, p, deps, ctx) {
    let body = "", title = "From Jarvis";
    if (p.useLast) {
        body = (await deps.lastAnswer()) || "";
        if (!body) return "There's nothing to send yet. Ask me something first, then say: send that to me on WhatsApp.";
    } else {
        title = titleOf(p.task);
        const sys = `You are Jarvis, Tanush's personal assistant (India). Search the web for current facts. Write a complete, practical document for: ${p.task}. Use clear section titles on their own lines and short lines under them (times, places, costs in rupees, tips). No markdown symbols, no tables.`;
        const out = await deps.research({ messages: [{ role: "system", content: sys }, { role: "user", content: p.task }] });
        body = out.content || "";
        if (!body) return "I couldn't put that together right now. Try again in a minute.";
    }
    const done = [], failed = [];
    for (const ch of p.channels) {
        try {
            if (ch === "email") {
                const to = await deps.userEmail();
                if (!to) { failed.push("email (no address on your account)"); continue; }
                const attach = p.pdf || !p.useLast ? [{ name: `${title.replace(/[^\w -]/g, "").slice(0, 40) || "Jarvis"}.pdf`, content: pdfOf(title, body).toString("base64") }] : [];
                const r = await deps.mail({ to, subject: `Jarvis: ${title}`, html: htmlOf(title, body), text: body, attachment: attach });
                (r && r.ok ? done : failed).push(attach.length ? "your email as a PDF" : "your email");
            } else if (ch === "telegram") {
                let ok = true;
                for (let i = 0; i < body.length; i += 3500) ok = (await deps.telegram((i ? "" : `${title}\n\n`) + body.slice(i, i + 3500))) && ok;
                (ok ? done : failed).push("Telegram");
            } else if (ch === "whatsapp") {
                const r = await deps.whatsapp(`${title}\n\n${body}`.slice(0, 3000));
                (r ? done : failed).push("WhatsApp");
            } else if (ch === "phone") {
                const r = deps.phone ? await deps.phone(p.useLast ? body : `${title}: ${body}`) : false;
                (r ? done : failed).push(r && body.length > 195 ? "your phone (the start of it; say “send it to me on Telegram” for all of it)" : r ? "your phone" : "your phone (no phone of yours is linked to Stashr Location)");
            }
        } catch (e) { failed.push(ch); }
    }
    const list = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
    const what = p.useLast ? "it" : `the ${title.toLowerCase().split(" ").slice(0, 6).join(" ")}`;
    const first = body.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
    if (!done.length) return `I made ${what}, but couldn't send it: ${list(failed)}.`;
    return `Done. I sent ${what} to ${list(done)}.${failed.length ? ` ${list(failed)} didn't work.` : ""}${p.useLast ? "" : ` In short: ${first}`}`;
}

module.exports = { parse, run, pdfOf, titleOf };
