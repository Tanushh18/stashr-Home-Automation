/*
 * The laptop worker loop: say hello, claim the next application (the server leases it to this laptop), download the resume chosen for
 * it (its SHA-256 is checked), run it in a fresh browser, repeat. One application at a time. Ctrl+C stops after the current step; an
 * application left half-filled goes back in line when its lease expires (the server's recovery), and one stopped during Submit is
 * marked unconfirmed, never retried.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { StashrApi, ApiError } from "../api/client.ts";
import type { WorkerConfig } from "../core/config.ts";
import { Logger, log } from "../core/logger.ts";
import { openSession } from "../browser/session.ts";
import { ServerAnswerer } from "../field-mapping/answerers.ts";
import { Checkpoints } from "../recovery/checkpoint.ts";
import { runApplication } from "./runner.ts";

export const VERSION = "0.1.0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function resumeFile(api: StashrApi, cfg: WorkerConfig, appId: string, expected: { sha256: string; fileName: string }) {
    const dir = path.join(cfg.home, "resumes", expected.sha256.slice(0, 16));
    const file = path.join(dir, expected.fileName.replace(/[\\/:*?"<>|]/g, "_"));
    if (fs.existsSync(file) && crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === expected.sha256) return file;
    const r = await api.resume(appId);
    const got = crypto.createHash("sha256").update(r.data).digest("hex");
    if (got !== expected.sha256) throw new Error("The downloaded resume does not match its checksum.");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, r.data, { mode: 0o600 });
    return file;
}

export async function runWorker(cfg: WorkerConfig, { once = false } = {}) {
    const api = new StashrApi(cfg);
    const checkpoints = new Checkpoints(path.join(cfg.home, "checkpoints"));
    let stopping = false;
    process.once("SIGINT", () => { stopping = true; log.warn("stopping after the current application…"); });
    const hello = await api.hello("idle", VERSION);
    log.info(`connected: mode ${hello.mode}, automatic submission ${hello.autoSubmitEnabled ? "on" : "off"}`);
    while (!stopping) {
        let claim;
        try { claim = await api.claim(cfg.ats); }
        catch (e) { log.error(`claim failed: ${(e as Error).message}`); if (e instanceof ApiError && e.status === 401) throw e; await sleep(cfg.pollSec * 1000); continue; }
        if (!claim.application) { if (once) return { ran: 0 }; await sleep(cfg.pollSec * 1000); continue; }
        const app = claim.application;
        const runDir = path.join(cfg.home, "runs", `${new Date().toISOString().slice(0, 10)}-${app.id}`);
        fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
        const runLog = new Logger(path.join(runDir, "run.log"));
        runLog.info(`application ${app.id}: ${app.title} at ${app.company} (${app.ats}, ${app.mode}, attempt ${app.attempts})`);
        checkpoints.write(app.id, "claimed");
        if (!claim.resume) { await api.fail(app.id, "no_resume", "Upload a resume on the Jobs page first.", false); continue; }
        let resumePath = "";
        try { resumePath = await resumeFile(api, cfg, app.id, claim.resume); }
        catch (e) { await api.fail(app.id, "resume_download", (e as Error).message, true); continue; }
        const session = await openSession({ headless: cfg.headless, slowMo: cfg.slowMo, navigationTimeoutMs: cfg.navigationTimeoutMs });
        const beat = setInterval(() => { api.heartbeat(app.id).catch(() => {}); }, 60000);
        try {
            const report = await runApplication(session.page, {
                mode: app.mode, url: app.applyUrl || app.url, atsHint: app.ats, job: { title: app.title, company: app.company, country: app.country, location: app.location },
                answerer: new ServerAnswerer(api, app.id), resumePath, resumeSha: claim.resume.sha256, runDir, logger: runLog, api, applicationId: app.id, checkpoints,
                approvalWaitMin: cfg.approvalWaitMin, navigationTimeoutMs: cfg.navigationTimeoutMs
            });
            runLog.info(`done: ${report.outcome}`);
        } catch (e) {
            runLog.error(`run crashed: ${(e as Error).message}`);
            await api.fail(app.id, "crash", String((e as Error).message).slice(0, 300), !checkpoints.submitWasClicked(app.id)).catch(() => {});
        } finally {
            clearInterval(beat);
            await session.close();
        }
        if (once) return { ran: 1 };
    }
    return { ran: -1 };
}
