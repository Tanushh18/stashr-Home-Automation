/*
 * The company finder: every company name your LinkedIn searches have shown is looked up on the public job boards (Greenhouse,
 * Lever, Ashby). A board that has an opening for one of your roles in India becomes a job source, so its new jobs are read from
 * then on like the others. A few names a minute, each name once. No pages are scraped and nothing is signed in to.
 */
const LiJob = require("../../models/liJob");
const JobSource = require("../../models/jobSource");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const { fetchSource } = require("./sources");
const { countryOf } = require("./text");

const PER_RUN = 3;
const KEEP = 5000;
const SUFFIX = /\b(pvt|private|ltd|limited|llp|llc|inc|incorporated|corp|corporation|technologies|technology|software|solutions|services|labs|india|group|global|hq)\b/g;

/** "Acme Technologies Pvt. Ltd." -> "acme" (the usual board name). "" when nothing usable is left. */
function slugOf(company) {
    const s = String(company || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(SUFFIX, " ").replace(/\s+/g, "");
    return s.length >= 3 && s.length <= 40 ? s : "";
}

async function run(owner, { settings, fetchImpl, perRun = PER_RUN } = {}) {
    const done = new Set((await JobAutopilotSettings.findOne({ owner }).select("probed").lean() || {}).probed || []);
    const have = new Set((await JobSource.find({ owner }).select("board company").lean()).flatMap((s) => [String(s.board).toLowerCase(), slugOf(s.company)]));
    const names = await LiJob.distinct("company", { owner, platform: { $ne: "naukri" } });
    const next = [];
    for (const name of names) {
        const slug = slugOf(name);
        if (!slug || done.has(slug) || have.has(slug) || next.some((n) => n.slug === slug)) continue;
        next.push({ slug, name });
        if (next.length >= perRun) break;
    }
    if (!next.length) return { probed: 0, added: 0 };
    const { prefilter } = require("./discovery");
    let added = 0;
    for (const { slug, name } of next) {
        for (const type of ["greenhouse", "lever", "ashby"]) {
            let list = [];
            try { list = await fetchSource({ type, board: slug, company: name }, { fetchImpl }); } catch { continue; }
            // An opening in India for one of your roles: another company that happens to share the name is unlikely to have one.
            if (!list.some((p) => countryOf(p.location) === "india" && !prefilter(p, settings.preferences || {}, 60))) continue;
            await JobSource.updateOne({ owner, type, board: slug, url: "" }, { $setOnInsert: { owner, type, board: slug, url: "", company: name } }, { upsert: true }).catch(() => {});
            added++;
            break;
        }
    }
    await JobAutopilotSettings.updateOne({ owner }, { $push: { probed: { $each: next.map((n) => n.slug), $slice: -KEEP } } });
    return { probed: next.length, added };
}

module.exports = { run, slugOf };
