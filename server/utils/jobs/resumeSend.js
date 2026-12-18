/**
 * "Send me my resume": the PDF of the saved resume data goes to your WhatsApp from the tablet (the same tablet document send the IDs page
 * uses). Started from the Telegram bot ("/resume" or "send resume ...") or the Jobs page button. Nothing is sent to anyone else:
 * the number is the one on your resume (your own).
 */
const discovery = require("./discovery");
const resumeBuilder = require("./resumeBuilder");

/** The resume written now: with a job title it follows that role's headline and skills, without one the default. -> { buf, fileName } | null */
const cache = new Map();   // "owner|title" -> { at, made }: the PDF is written once when queued, so the tablet's download is instant
async function pdfFor(owner, title = "") {
    const key = `${owner}|${String(title || "").slice(0, 200)}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60000) return hit.made;
    const s = await discovery.settingsOf(owner);
    if (!s || !s.resumeSource) return null;
    const built = resumeBuilder.buildFor(s.resumeSource, { title: String(title || "").slice(0, 200), company: "", description: "" });
    const made = { buf: await resumeBuilder.renderPdf(built.resume), fileName: resumeBuilder.fileNameFor(built.resume) };
    cache.set(key, { at: Date.now(), made });
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    return made;
}

/** Queues the document on the tablet. -> { ok, sendId, fileName } or { ok: false, reason } */
async function queue(owner, { title = "", now = Date.now() } = {}) {
    const wa = require("../waSender");
    const automation = require("../homeAutomation");
    const s = await discovery.settingsOf(owner);
    if (!s || !s.resumeSource) return { ok: false, reason: "Save your resume data first." };
    const phone = wa.normalizePhone(s.resumeSource.phone || "");
    if (!phone) return { ok: false, reason: "Your resume has no valid phone number." };
    const tablet = await wa.tabletOf(owner, now);
    if (!tablet) return { ok: false, reason: "The tablet is not online." };
    cache.delete(`${owner}|${String(title || "").slice(0, 200)}`);                // a changed resume is written again
    const made = await pdfFor(owner, title);
    const fileName = made.fileName;
    const settings = await wa.settingsOf(owner);
    const local = automation.localParts(now, settings.timezone);
    const send = await wa.dispatch({
        owner, tablet, sheet: null, recipient: null, phone, name: "Me", text: "Your resume: " + fileName,
        kind: "document", day: local.date, now, account: "normal", archiveAfter: false,
        document: { resumeDoc: true, resumeTitle: String(title || "").slice(0, 200), fileName, mimeType: "application/pdf", size: null }
    });
    if (!send) return { ok: false, reason: "The tablet's queue is full. Try again in a minute." };
    return { ok: true, sendId: String(send._id), fileName };
}

module.exports = { pdfFor, queue };
