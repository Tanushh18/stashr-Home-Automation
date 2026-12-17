/**
 * The resume written for ONE application (a different headline, summary, skill order and project order for each posting), made while
 * the form waits in line, so the tablet never waits for a model:
 *
 *   prewarm(owner)      every scheduler tick, a few queued applications get their resume: Groq reads the posting and picks the wording and
 *                       order from the resume's own facts (resumeBuilder.buildForAI; whatever is not true to the resume is dropped).
 *   forFill(owner, app) when the tablet asks for the file: the ready one at once; one still being written is waited for a few seconds;
 *                       none yet: the rule-based one (headline from the posting's role, skills and projects ordered) right now, no model.
 * A model that is late, over its limit or wrong never holds a submission: the rule-based resume goes instead.
 */
const crypto = require("crypto");
const GeneratedResume = require("../../models/generatedResume");
const JobApplication = require("../../models/jobApplication");
const JobPosting = require("../../models/jobPosting");
const resumeBuilder = require("./resumeBuilder");

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const bytesOf = (data) => Buffer.from(data && data.buffer ? data.buffer : data || []);
const inflight = new Map();           // application id -> Promise<doc>
const SELECT = "+data fileName mime sha256 size kind";

async function existing(owner, a) {
    const have = await GeneratedResume.findOne({ owner, application: a._id }).select(SELECT).lean();
    return have ? { ...have, data: bytesOf(have.data) } : null;
}

async function make(owner, a, { ai, aiMs }) {
    const s = await require("./discovery").settingsOf(owner);
    if (!s.resumeSource || !s.resumeSource.name) throw Object.assign(new Error("no source"), { quiet: true });
    const p = a.posting ? await JobPosting.findById(a.posting).select("description location country").lean() : null;
    const job = { title: a.title, company: a.company, location: (p && p.location) || a.location || "", description: (p && p.description) || "" };
    let built;
    if (ai) {
        let late;
        built = await Promise.race([
            resumeBuilder.buildForAI(s.resumeSource, job, { chain: ["groq"] }),
            new Promise((done) => { late = setTimeout(() => done({ ...resumeBuilder.buildFor(s.resumeSource, job), ai: false }), aiMs); })
        ]).finally(() => clearTimeout(late));
    } else built = { ...resumeBuilder.buildFor(s.resumeSource, job), ai: false };
    const data = await resumeBuilder.renderPdf(built.resume);
    const doc = await GeneratedResume.findOneAndUpdate({ owner, application: a._id }, { $setOnInsert: { owner, application: a._id, company: a.company, title: a.title, category: built.category, matched: built.matched, fileName: resumeBuilder.fileNameFor(built.resume, { company: a.company }), mime: "application/pdf", kind: "pdf", size: data.length, sha256: sha(data), data, latex: resumeBuilder.renderLatex(built.resume) } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).select(SELECT).lean();
    await JobApplication.updateOne({ _id: a._id, owner }, { $set: { generatedResume: doc._id, resumeFileName: doc.fileName, resumeByModel: Boolean(built.ai) } });
    return { ...doc, data: bytesOf(doc.data) };
}

/** Writes (once) the resume of one application. ai=false: rules only. Several callers at once share one run. */
function prepare(owner, a, { ai = true, aiMs = 25000 } = {}) {
    const k = String(a._id);
    if (!inflight.has(k)) {
        const run = make(owner, a, { ai, aiMs }).finally(() => inflight.delete(k));
        inflight.set(k, run);
    }
    return inflight.get(k);
}

/** For the tablet: never waits long, never fails the form. -> doc | null (null: no resume data saved; the uploaded one goes). */
async function forFill(owner, a, { waitMs = 4000 } = {}) {
    const have = await existing(owner, a);
    if (have) return have;
    const run = inflight.get(String(a._id));
    if (run) {
        let t;
        const got = await Promise.race([run.catch(() => null), new Promise((r) => { t = setTimeout(() => r(null), waitMs); })]);
        clearTimeout(t);
        if (got) return got;
        const again = await existing(owner, a);
        if (again) return again;
    }
    return prepare(owner, a, { ai: false });
}

let busy = false;
/** Resumes for the applications waiting in line that have none yet (a few per call, two at a time, newest line first by queue order). */
async function prewarm(owner, { limit = 4 } = {}) {
    if (busy) return 0;
    busy = true;
    try {
        const waiting = await JobApplication.find({ owner, status: "ready_to_apply", generatedResume: null }).sort({ createdAt: 1 }).limit(limit).lean();
        let made = 0;
        for (let i = 0; i < waiting.length; i += 2) {
            const res = await Promise.all(waiting.slice(i, i + 2).map((a) => prepare(owner, a).then(() => 1, () => 0)));
            made += res.reduce((x, y) => x + y, 0);
        }
        return made;
    } finally { busy = false; }
}

module.exports = { prepare, forFill, prewarm, existing };
