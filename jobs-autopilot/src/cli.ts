/*
 * Stashr Jobs Autopilot (laptop worker).
 *
 *   npm run worker                       work through the applications queued on the Stashr Jobs page (assisted or auto, as set there)
 *   npm run worker -- --once             one application, then exit
 *   npm run setup -- --resume <file.pdf>   one-time setup: create the Jobs settings and the 15 company boards, upload your resume
 *   npm run scan -- <url>                list the fields the worker finds on a form (fills nothing)
 *   npm run dry -- <url> [--persona p.json] [--resume file.pdf] [--headed]
 *                                        fill a real form with the TEST persona and stop before submitting (never submits)
 *   SJA_HEADED=1                         show the browser window
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeConfig, loadConfig } from "./core/config.ts";
import { log } from "./core/logger.ts";
import { openSession } from "./browser/session.ts";
import { resolveAndOpen } from "./adapters/ats.ts";
import { detectWithOptions } from "./form-detection/detect.ts";
import { PersonaAnswerer } from "./field-mapping/answerers.ts";
import { runApplication } from "./runner/runner.ts";
import { runWorker } from "./runner/worker.ts";
import { StashrApi, ApiError } from "./api/client.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name: string, def = "") => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
    const [cmd, url] = process.argv.slice(2);
    const cfg = loadConfig(flag("headed") ? { headless: false } : {});
    if (cmd === "worker") { log.info("worker", describeConfig(cfg)); await runWorker(cfg, { once: flag("once") }); return; }
    if (cmd === "config") { console.log(describeConfig(cfg)); return; }
    if (cmd === "setup") {
        const api = new StashrApi(cfg);
        const h = await api.hello("setup", "setup");
        console.log(`Jobs settings ready (mode ${h.mode}, automatic submit ${h.autoSubmitEnabled ? "on" : "off"}).`);
        const file = arg("resume");
        if (!file) return;
        try {
            const r = await api.uploadResume(path.basename(file), fs.readFileSync(file));
            const sm = r.resume.summary;
            console.log(`Resume uploaded: ${r.resume.fileName}${sm ? ` (${sm.skills} skills, ${sm.experience} jobs, ${sm.education} education entries found)` : ""}.`);
        } catch (e) {
            if (e instanceof ApiError && e.code === "duplicate") { console.log("That resume is already uploaded."); return; }
            throw e;
        }
        return;
    }
    if (!url || !/^https?:\/\//.test(url)) { console.error("Give a job application URL."); process.exit(2); }
    const s = await openSession({ headless: cfg.headless, slowMo: cfg.slowMo, navigationTimeoutMs: cfg.navigationTimeoutMs });
    try {
        if (cmd === "scan") {
            const a2 = await resolveAndOpen(s.page, url, arg("ats"), cfg.navigationTimeoutMs);
            const { target, root } = await a2.formTarget(s.page);
            const fields = await detectWithOptions(target, root);
            console.log(JSON.stringify({ adapter: a2.name, url: s.page.url(), fields: fields.map((f) => ({ key: f.key, kind: f.kind, widget: f.widget, label: f.label, required: f.required, options: f.options.slice(0, 8), honeypot: f.honeypot })) }, null, 1));
            return;
        }
        if (cmd === "dry") {
            const persona = arg("persona", path.join(here, "..", "fixtures", "test-persona.json"));
            const resume = arg("resume", path.join(here, "..", "fixtures", "files", "Test_Candidate_Resume.pdf"));
            const runDir = arg("out", path.join(cfg.home, "runs", `dry-${new Date().toISOString().replace(/[:.]/g, "-")}`));
            const answerer = new PersonaAnswerer(persona);
            const report = await runApplication(s.page, { mode: "dry", url, atsHint: arg("ats"), job: { title: "", company: "", country: "", location: "" }, answerer, resumePath: resume, runDir });
            const summary = {
                outcome: report.outcome, adapter: report.adapter, steps: report.steps.map((st) => ({
                    name: st.name, fields: st.fields.length, filled: st.results.filter((r) => r.ok && r.action !== "skip").length,
                    failed: st.results.filter((r) => !r.ok && r.action !== "skip" && r.action !== "manual").map((r) => `${r.label}: ${r.note}`),
                    honeypots: st.fields.filter((f) => f.honeypot).length, missingRequired: st.missingRequired, validationErrors: st.validationErrors
                })),
                resumeUploaded: report.resumeUploaded, blockers: report.blockers.map((b) => `${b.kind}: ${b.text}`), notes: report.notes, report: path.join(runDir, "report.json")
            };
            console.log(JSON.stringify(summary, null, 1));
            return;
        }
        console.error(`Unknown command ${cmd}`);
        process.exit(2);
    } finally { await s.close(); }
}

main().catch((e) => { log.error(String((e as Error).message || e)); process.exit(1); });
