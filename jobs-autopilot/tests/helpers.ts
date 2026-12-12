import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import type { StashrApi, ReviewResult } from "../src/api/client.ts";
import type { Evidence } from "../src/core/types.ts";
import { PersonaAnswerer } from "../src/field-mapping/answerers.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIX = path.join(here, "..", "fixtures");
export const RESUME = path.join(FIX, "files", "Test_Candidate_Resume.pdf");
export const persona = () => new PersonaAnswerer(path.join(FIX, "test-persona.json"));
export const BASE = "http://127.0.0.1:4600";
export const submits = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem("sja-submits") || 0));
export const job = { title: "Test role", company: "Testco", country: "india", location: "Bengaluru, India" };

/** An in-memory stand-in for the Stashr server's worker API with the same fence rule: one submit intent per application. */
export class FakeApi {
    calls: { method: string; args: unknown[] }[] = [];
    intentGiven = false;
    polls = 0;
    constructor(public o: { review?: Partial<ReviewResult>; approveAfterPolls?: number; refuseFence?: boolean } = {}) {}
    private rec(method: string, ...args: unknown[]) { this.calls.push({ method, args }); }
    called(m: string) { return this.calls.filter((c) => c.method === m); }
    async progress(...a: unknown[]) { this.rec("progress", ...a); return { ok: true }; }
    async review(id: string, body: unknown) {
        this.rec("review", id, body);
        return { action: "submit", hash: "h1", blockers: [], auto: true, ...this.o.review } as ReviewResult;
    }
    async approval(id: string) {
        this.rec("approval", id); this.polls++;
        const ok = this.o.approveAfterPolls !== undefined && this.polls >= this.o.approveAfterPolls;
        return { status: "awaiting_approval", approved: ok, approvedHash: ok ? "h1" : "", reviewHash: "h1", withdrawn: false };
    }
    async submitIntent(id: string, hash: string, auto: boolean) {
        this.rec("submitIntent", id, hash, auto);
        if (this.o.refuseFence) return { ok: false, reason: "not approved" };
        if (this.intentGiven) return { ok: false, reason: "a submit was already attempted (never repeated)" };
        this.intentGiven = true;
        return { ok: true };
    }
    async submitted(id: string, evidence: Evidence, confirmed: boolean) { this.rec("submitted", id, evidence, confirmed); return { status: confirmed ? "submitted" : "submission_unconfirmed" }; }
    async fail(id: string, category: string, message: string, retry: boolean) { this.rec("fail", id, category, message, retry); return { status: "failed" }; }
    async log() { return { ok: true }; }
    async heartbeat() { return { ok: true }; }
    asApi() { return this as unknown as StashrApi; }
}
