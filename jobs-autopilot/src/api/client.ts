/*
 * The Stashr server's worker API (server/router/jobsAutopilot.js, "/jobs/worker/*"), authenticated with the Mac token.
 * Every call has a timeout; errors carry the server's message (never the token).
 */
import type { AnswerSet, DetectedField, Evidence, FillResult, PendingQuestion } from "../core/types.ts";
import type { WorkerConfig } from "../core/config.ts";

export interface ClaimedApplication {
    id: string; status: string; applyUrl: string; url: string; ats: string; company: string; title: string; location: string; country: string;
    mode: "assisted" | "auto"; attempts: number; approval: { approvedAt?: string; approvedHash?: string } | null; reviewHash: string;
}
export interface Claim { application: ClaimedApplication | null; resume: { id: string; fileName: string; sha256: string; size: number; kind: string } | null }
export interface ReviewResult { action: "submit" | "wait_approval" | "needs_input"; hash: string; blockers: string[]; auto?: boolean }

export class ApiError extends Error { constructor(message: string, public status: number, public code = "") { super(message); } }

export class StashrApi {
    constructor(private cfg: WorkerConfig, private fetchImpl: typeof fetch = fetch) {
        if (!cfg.server || !cfg.token) throw new ApiError("The worker is not paired: pair the Mac on the Stashr Jarvis page (or set STASHR_SERVER and STASHR_TOKEN).", 0, "not_paired");
    }
    private async call<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
        const r = await this.fetchImpl(`${this.cfg.server}${path}`, {
            method,
            headers: { Authorization: `Bearer ${this.cfg.token}`, "X-Worker-Id": this.cfg.workerId, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(30000)
        });
        if (!r.ok) {
            const j = await r.json().catch(() => ({}) as Record<string, string>);
            throw new ApiError(String((j as Record<string, string>).error || `Server answered ${r.status}`), r.status, String((j as Record<string, string>).code || ""));
        }
        return (raw ? r : r.json()) as Promise<T>;
    }
    /** The one-time setup: your resume goes to Stashr (parsed on the server without AI). */
    uploadResume(fileName: string, data: Buffer) { return this.call<{ resume: { id: string; fileName: string; summary: { skills: number; experience: number; education: number } | null } }>("POST", "/jobs/worker/resume", { fileName, dataBase64: data.toString("base64") }); }
    hello(state: string, version: string) { return this.call<{ ok: boolean; mode: string; autoSubmitEnabled: boolean; leaseMs: number }>("POST", "/jobs/worker/hello", { state, version }); }
    claim(ats: string[] | null) { return this.call<Claim>("POST", "/jobs/worker/claim", { ats }); }
    async resume(id: string): Promise<{ data: Buffer; sha256: string; fileName: string }> {
        const r = await this.call<Response>("GET", `/jobs/worker/applications/${id}/resume`, undefined, true);
        return { data: Buffer.from(await r.arrayBuffer()), sha256: r.headers.get("x-resume-sha256") || "", fileName: decodeURIComponent(r.headers.get("x-resume-name") || "resume.pdf") };
    }
    heartbeat(id: string) { return this.call<{ ok: boolean }>("POST", `/jobs/worker/applications/${id}/heartbeat`, {}); }
    answers(id: string, fields: DetectedField[]) { return this.call<AnswerSet>("POST", `/jobs/worker/applications/${id}/answers`, { fields }); }
    progress(id: string, report: { step: string; stepIndex: number; fields: FillResult[]; missingRequired: string[]; validationErrors: string[]; resumeUploaded: boolean; resumeShownAs: string; blockers: { kind: string; text: string }[] }) {
        return this.call<{ ok: boolean }>("POST", `/jobs/worker/applications/${id}/progress`, report);
    }
    review(id: string, body: { fields: { key: string; label: string; action: string; value: string; verified: boolean }[]; answerBlockers: string[]; missingRequired: string[]; validationErrors: string[]; resumeUploaded: boolean; resumeSha: string; pendingQuestions: PendingQuestion[] }) {
        return this.call<ReviewResult>("POST", `/jobs/worker/applications/${id}/review`, body);
    }
    approval(id: string) { return this.call<{ status: string; approved: boolean; approvedHash: string; reviewHash: string; withdrawn: boolean }>("GET", `/jobs/worker/applications/${id}/approval`); }
    submitIntent(id: string, hash: string, auto: boolean) { return this.call<{ ok: boolean; reason?: string }>("POST", `/jobs/worker/applications/${id}/submit-intent`, { hash, auto }); }
    submitted(id: string, evidence: Evidence, confirmed: boolean) { return this.call<{ status: string }>("POST", `/jobs/worker/applications/${id}/submitted`, { evidence, confirmed }); }
    fail(id: string, category: string, message: string, retry: boolean) { return this.call<{ status: string }>("POST", `/jobs/worker/applications/${id}/fail`, { category, message, retry }); }
    log(id: string, level: "info" | "warn" | "error", step: string, msg: string) { return this.call<{ ok: boolean }>("POST", `/jobs/worker/applications/${id}/log`, { level, step, msg }).catch(() => ({ ok: false })); }
}
