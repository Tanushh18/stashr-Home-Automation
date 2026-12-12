/*
 * Worker configuration. The server address and the Mac token come from (in order) STASHR_SERVER / STASHR_TOKEN, or the Mac agent's own
 * pairing file ~/.stashr-mac.json (written when the Mac is paired on the Jarvis page). The token is read, never printed or logged.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface WorkerConfig {
    server: string;
    token: string;
    workerId: string;
    home: string;                 // ~/.stashr-jobs: runs (screenshots, logs), checkpoints, downloaded resumes
    headless: boolean;
    slowMo: number;
    approvalWaitMin: number;      // how long a filled form stays open waiting for your approval before it is closed (it can be re-filled later)
    pollSec: number;              // how often an idle worker asks for work
    ats: string[] | null;         // only these ATS types (null = all)
    navigationTimeoutMs: number;
}

export function readPairing(): { server: string; token: string } {
    const env = { server: process.env.STASHR_SERVER || "", token: process.env.STASHR_TOKEN || "" };
    if (env.server && env.token) return env;
    const file = path.join(os.homedir(), ".stashr-mac.json");
    try {
        const j = JSON.parse(fs.readFileSync(file, "utf8"));
        return { server: env.server || String(j.server || ""), token: env.token || String(j.token || "") };
    } catch { return env; }
}

export function loadConfig(over: Partial<WorkerConfig> = {}): WorkerConfig {
    const { server, token } = readPairing();
    const home = process.env.SJA_HOME || path.join(os.homedir(), ".stashr-jobs");
    for (const d of ["runs", "checkpoints", "resumes"]) fs.mkdirSync(path.join(home, d), { recursive: true, mode: 0o700 });
    return {
        server: server.replace(/\/+$/, ""),
        token,
        workerId: (process.env.SJA_WORKER_ID || os.hostname().split(".")[0] || "laptop").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 40),
        home,
        headless: process.env.SJA_HEADED !== "1",
        slowMo: Number(process.env.SJA_SLOWMO || 0),
        approvalWaitMin: Number(process.env.SJA_APPROVAL_WAIT_MIN || 20),
        pollSec: Number(process.env.SJA_POLL_SEC || 60),
        ats: process.env.SJA_ATS ? process.env.SJA_ATS.split(",") : null,
        navigationTimeoutMs: Number(process.env.SJA_NAV_TIMEOUT_MS || 45000),
        ...over
    };
}

/** Safe to print: never the token itself. */
export const describeConfig = (c: WorkerConfig) => ({ server: c.server || "(not set)", token: c.token ? "set" : "missing", workerId: c.workerId, home: c.home, headless: c.headless });
