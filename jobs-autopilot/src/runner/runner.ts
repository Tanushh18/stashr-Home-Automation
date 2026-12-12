/*
 * One application, start to finish:
 *   open (adapter) → for each step: detect fields → get answers → fill and verify → resume upload → validation → next step
 *   → on the last page: stop (dry run), or ask the server (review): needs your input / wait for your approval / submit.
 *
 * Submission rules, all enforced here AND on the server:
 *   - a dry run never clicks the final submit button (it is located and reported, nothing more);
 *   - the final submit is clicked at most ONCE, only after the server's fence (submit-intent) said yes for exactly this reviewed form,
 *     and only after the local checkpoint "submit_clicked" was written, so a crash can never lead to a second click;
 *   - no confirmation on the page → submission_unconfirmed, never "submitted";
 *   - a CAPTCHA, sign-in wall or emailed code stops the run for you; nothing is bypassed.
 */
import fs from "node:fs";
import path from "node:path";
import type { Frame, Locator, Page } from "playwright";
import type { Answer, Blocker, DetectedField, Evidence, FillResult, PendingQuestion, RunMode, RunReport, StepReport } from "../core/types.ts";
import { Logger } from "../core/logger.ts";
import { resolveAndOpen } from "../adapters/ats.ts";
import type { Adapter } from "../adapters/base.ts";
import { detectFields, detectWithOptions } from "../form-detection/detect.ts";
import { fillField } from "../fill/fill.ts";
import { blockers as pageBlockers, validationErrors } from "../validation/pageChecks.ts";
import type { Answerer } from "../field-mapping/answerers.ts";
import type { StashrApi } from "../api/client.ts";
import type { Checkpoints } from "../recovery/checkpoint.ts";

export interface RunOptions {
    mode: RunMode;
    url: string;
    atsHint?: string;
    job: { title: string; company: string; country: string; location: string };
    answerer: Answerer;
    resumePath: string;
    resumeSha?: string;
    runDir: string;
    logger?: Logger;
    api?: StashrApi;
    applicationId?: string;
    checkpoints?: Checkpoints;
    approvalWaitMin?: number;
    approvalPollMs?: number;
    navigationTimeoutMs?: number;
    maxSteps?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isEmpty = (f: DetectedField) => !String(f.value ?? "").trim();

async function shot(page: Page, dir: string, name: string): Promise<string> {
    const file = path.join(dir, `${String(Date.now()).slice(-7)}-${name.replace(/[^a-z0-9]+/gi, "_").slice(0, 40)}.png`);
    await page.screenshot({ path: file, fullPage: true }).catch(() => {});
    return fs.existsSync(file) ? file : "";
}

function missingOf(fields: DetectedField[]): string[] {
    return fields.filter((f) => f.required && !f.honeypot && !f.disabled && isEmpty(f)).map((f) => f.label || f.key);
}

export async function runApplication(page: Page, o: RunOptions): Promise<RunReport> {
    fs.mkdirSync(o.runDir, { recursive: true, mode: 0o700 });
    const log = o.logger ?? new Logger(path.join(o.runDir, "run.log"), true);
    const report: RunReport = { url: o.url, adapter: "", mode: o.mode, startedAt: new Date().toISOString(), finishedAt: "", steps: [], resumeUploaded: false, resumeShownAs: "", blockers: [], reachedReview: false, submitted: false, outcome: "", evidence: null, notes: [] };
    const server = o.mode !== "dry" && o.api && o.applicationId ? { api: o.api, id: o.applicationId } : null;
    const cp = o.checkpoints && o.applicationId ? { c: o.checkpoints, id: o.applicationId } : null;
    const finish = (outcome: string) => { report.outcome = outcome; report.finishedAt = new Date().toISOString(); fs.writeFileSync(path.join(o.runDir, "report.json"), JSON.stringify(report, null, 1)); log.info(`outcome ${outcome}`); return report; };
    const stopFor = async (b: Blocker) => {
        if (!report.blockers.some((x) => x.kind === b.kind)) report.blockers.push(b);
        if (server) await server.api.fail(server.id, b.kind, b.text, false).catch(() => {});
        return finish(`blocked:${b.kind}`);
    };

    if (o.mode !== "dry" && !server) throw new Error("A real run needs the server (api + applicationId).");
    if (cp && cp.c.submitWasClicked(cp.id)) {
        // This laptop already clicked Submit once for this application: never again.
        report.notes.push("Submit was already clicked for this application on this laptop: not repeated.");
        if (server) await server.api.fail(server.id, "already_clicked", "Submit was clicked before (restart); check the outcome yourself.", false).catch(() => {});
        return finish("submission_unconfirmed");
    }

    // 1. Open the form.
    let adapter: Adapter;
    try { adapter = await resolveAndOpen(page, o.url, o.atsHint || "", o.navigationTimeoutMs ?? 45000); }
    catch (e) { return stopFor({ kind: "error_page", text: `Could not open the page: ${String((e as Error).message).split("\n")[0]}`, fatal: true }); }
    report.adapter = adapter.name;
    log.info(`opened with the ${adapter.name} adapter`);
    cp?.c.write(cp.id, "filling", { step: 0 });

    const all: FillResult[] = [];
    const pending: PendingQuestion[] = [];
    const answerBlockers: string[] = [];
    let lastTarget: Page | Frame = page;
    const maxSteps = o.maxSteps ?? 12;

    // 2. Steps.
    for (let i = 0; i < maxSteps; i++) {
        const first = await pageBlockers(page);
        report.blockers.push(...first.filter((b) => !report.blockers.some((x) => x.kind === b.kind)));
        const fatal = first.find((b) => b.fatal);
        if (fatal) { report.steps.push({ index: i, name: "", fields: [], results: [], missingRequired: [], validationErrors: [], blockers: first, screenshot: await shot(page, o.runDir, `blocked-${fatal.kind}`) }); return stopFor(fatal); }

        let { target, root } = await adapter.formTarget(page);
        let fields = await detectWithOptions(target, root);
        // Forms drawn by JavaScript (Ashby, SmartRecruiters, embedded boards) can appear seconds after the page loads.
        for (let wait = 0; !fields.length && i === 0 && wait < 5; wait++) {
            await page.waitForTimeout(3000);
            // A CAPTCHA / bot check / sign-in page can also arrive late (Cloudflare on Workday): stop for it, never type into it.
            const late = (await pageBlockers(page)).find((b) => b.fatal);
            if (late) { report.steps.push({ index: i, name: "", fields: [], results: [], missingRequired: [], validationErrors: [], blockers: [late], screenshot: await shot(page, o.runDir, `blocked-${late.kind}`) }); return stopFor(late); }
            ({ target, root } = await adapter.formTarget(page));
            fields = await detectWithOptions(target, root);
        }
        lastTarget = target;
        const stepName = await adapter.stepName(target);
        if (!fields.length) {
            report.notes.push(`No form fields found on step "${stepName}".`);
            if (i === 0) { report.steps.push({ index: i, name: stepName, fields: [], results: [], missingRequired: [], validationErrors: [], blockers: [], screenshot: await shot(page, o.runDir, "no-form") }); return stopFor({ kind: "unsupported", text: "No application form was found on the page.", fatal: true }); }
        }
        log.info(`step ${i + 1} "${stepName}": ${fields.length} fields`);

        const set = await o.answerer.answer(fields, o.job);
        pending.push(...set.pending);
        answerBlockers.push(...set.autoBlockers);
        const byKey = new Map<string, Answer>(set.answers.map((a) => [a.key, a]));
        const results: FillResult[] = [];
        for (const f of fields) {
            const a = byKey.get(f.key) ?? { key: f.key, label: f.label, kind: f.kind, required: f.required, action: f.honeypot ? "skip" : (f.required ? "manual" : "skip"), value: null, source: "none", confidence: 0, verified: false, sensitive: false, category: f.honeypot ? "honeypot" : "general", reason: "no answer" } as Answer;
            if ((f.disabled || f.readOnly) && f.kind !== "file") {
                results.push({ key: f.key, label: f.label, kind: f.kind, required: f.required, action: "skip", value: "", shownAs: f.value, ok: !f.required || !isEmpty(f), verified: true, source: "page", category: a.category, sensitive: false, confidence: 1, note: f.disabled ? "disabled on the page" : "read-only (set by the site)" });
                continue;
            }
            if (a.action === "fill" && !isEmpty(f) && f.kind !== "file" && String(f.value).trim().toLowerCase() === String(a.value ?? "").trim().toLowerCase()) {
                results.push({ key: f.key, label: f.label, kind: f.kind, required: f.required, action: a.action, value: String(a.value), shownAs: f.value, ok: true, verified: a.verified, source: a.source, category: a.category, sensitive: a.sensitive, confidence: a.confidence, note: "already filled" });
                continue;
            }
            const r = await fillField(target, f, a, { typing: adapter.typing, resumePath: o.resumePath });
            if ((a.action === "upload_resume" || f.kind === "file") && r.ok) { report.resumeUploaded = true; report.resumeShownAs = r.shownAs; }
            results.push(r);
        }
        all.push(...results);
        const after = await detectFields(target, root);
        const missing = missingOf(after);
        const errors = await validationErrors(target);
        const step: StepReport = { index: i, name: stepName, fields, results, missingRequired: missing, validationErrors: errors, blockers: await pageBlockers(page), screenshot: await shot(page, o.runDir, `step${i + 1}-${stepName}`) };
        report.steps.push(step);
        cp?.c.write(cp.id, "filling", { step: i, stepName, filledKeys: results.filter((r) => r.ok && r.action !== "skip").map((r) => r.key) });
        if (server) await server.api.progress(server.id, { step: stepName, stepIndex: i, fields: results, missingRequired: missing, validationErrors: errors, resumeUploaded: report.resumeUploaded, resumeShownAs: report.resumeShownAs, blockers: step.blockers.map((b) => ({ kind: b.kind, text: b.text })) }).catch((e) => log.warn(`progress not saved: ${(e as Error).message}`));

        // A required field the automation could not fill (not one waiting for you): fail this attempt so it can be retried.
        const fillFailed = results.filter((r) => r.required && r.action !== "manual" && r.action !== "skip" && !r.ok);
        if (fillFailed.length && server) {
            await server.api.fail(server.id, "fill_failed", `Could not fill: ${fillFailed.map((r) => `${r.label} (${r.note})`).join("; ").slice(0, 380)}`, true).catch(() => {});
            return finish("failed:fill_failed");
        }
        if (missing.length) { report.notes.push(`Step "${stepName}": ${missing.length} required field(s) empty: ${missing.slice(0, 6).join(", ")}`); break; }

        const next = await adapter.nextButton(target);
        if (!next) break;
        const before = page.url();
        await next.click({ timeout: 8000 });
        await adapter.waitStep(target, stepName);
        const nowName = await adapter.stepName(target);
        if (nowName === stepName && page.url() === before) {
            const errs = await validationErrors(target);
            if (errs.length) { report.notes.push(`Next did not advance: ${errs.slice(0, 3).join("; ")}`); step.validationErrors.push(...errs); break; }
        }
    }

    // 3. The last page.
    const submit: Locator | null = await adapter.submitButton(lastTarget);
    const finalMissing = report.steps.length ? report.steps[report.steps.length - 1].missingRequired : [];
    const finalErrors = report.steps.length ? report.steps[report.steps.length - 1].validationErrors : [];
    report.reachedReview = Boolean(submit) && !finalMissing.length;
    if (submit) report.notes.push(`Final submit button found: "${(await submit.innerText().catch(() => "")).trim() || (await submit.getAttribute("value").catch(() => "")) || "submit"}"`);
    else report.notes.push("No final submit button was found on the last page.");

    if (o.mode === "dry") {
        report.notes.push("Dry run: the final submit button was NOT clicked.");
        return finish(report.reachedReview && !finalErrors.length ? "dry_run_complete" : "dry_run_incomplete");
    }

    // 4. Review on the server: needs you / wait for approval / submit.
    const api = server!.api, id = server!.id;
    const reviewFields = all.filter((r) => r.action === "fill" || r.action === "upload_resume").map((r) => ({ key: r.key, label: r.label, action: r.action, value: r.action === "upload_resume" ? (o.resumeSha || "resume") : r.value, verified: r.verified }));
    const pendingQs = pending.filter((p) => p.questionId);
    if (!submit && !finalMissing.length && !pendingQs.length) {
        await api.fail(id, "no_submit_button", "The last page has no recognisable submit button.", false).catch(() => {});
        return finish("failed:no_submit_button");
    }
    let review = await api.review(id, { fields: reviewFields, answerBlockers, missingRequired: finalMissing, validationErrors: finalErrors, resumeUploaded: report.resumeUploaded, resumeSha: o.resumeSha || "", pendingQuestions: pendingQs });
    cp?.c.write(cp.id, "reviewed");
    log.info(`review: ${review.action}${review.blockers.length ? ` (${review.blockers.slice(0, 4).join("; ")})` : ""}`);
    if (review.action === "needs_input") return finish("needs_input");

    if (review.action === "wait_approval") {
        cp?.c.write(cp.id, "waiting_approval");
        const until = Date.now() + (o.approvalWaitMin ?? 20) * 60000;
        let approved = false;
        while (Date.now() < until) {
            await sleep(o.approvalPollMs ?? 15000);
            const s = await api.approval(id).catch(() => null);
            if (!s) continue;
            if (s.withdrawn || !["awaiting_approval"].includes(s.status)) return finish(s.withdrawn ? "withdrawn" : `stopped:${s.status}`);
            if (s.approved && s.approvedHash === review.hash) { approved = true; break; }
        }
        if (!approved) { report.notes.push("Not approved in time: the form was closed; once you approve it, the worker fills it again and submits."); return finish("awaiting_approval"); }
        review = { ...review, action: "submit", auto: false };
    }

    // 5. Submit: integrity check, fence, one click, confirmation.
    const { target, root } = await adapter.formTarget(page);
    const nowFields = await detectFields(target, root);
    const changed = all.filter((r) => r.ok && r.action === "fill" && ["text", "textarea", "number", "select"].includes(r.kind)).filter((r) => {
        const f = nowFields.find((x) => x.key === r.key);
        return f && String(f.value).trim() !== String(r.shownAs).trim();
    });
    if (changed.length) {
        await api.fail(id, "form_changed", `Values changed before submit: ${changed.map((c) => c.label).join(", ").slice(0, 300)}`, true).catch(() => {});
        return finish("failed:form_changed");
    }
    const button = await adapter.submitButton(target);
    if (!button) { await api.fail(id, "no_submit_button", "The submit button disappeared before submitting.", true).catch(() => {}); return finish("failed:no_submit_button"); }
    const fence = await api.submitIntent(id, review.hash, review.auto === true);
    if (!fence.ok) { report.notes.push(`The server refused to submit: ${fence.reason}`); return finish(`fence_refused:${fence.reason}`); }
    cp?.c.write(cp.id, "intent_granted");
    const beforeUrl = page.url();
    cp?.c.write(cp.id, "submit_clicked");                                   // written BEFORE the click: a crash afterwards never clicks again
    await button.click({ timeout: 10000 });
    log.info("submit clicked once");

    let evidence: Evidence | null = null;
    let blockedAfter: Blocker | null = null;
    for (let t = 0; t < 40 && !evidence; t++) {
        await sleep(750);
        evidence = await adapter.confirmation(page, { url: beforeUrl });
        if (evidence) break;
        const b = (await pageBlockers(page)).find((x) => x.fatal && ["captcha", "email_code", "mfa", "login_required", "already_applied", "application_cap"].includes(x.kind));
        if (b && t > 3) { blockedAfter = b; break; }
    }
    const proof = await shot(page, o.runDir, evidence ? "confirmation" : "after-submit");
    if (evidence) {
        evidence.screenshot = proof;
        report.evidence = evidence; report.submitted = true;
        await api.submitted(id, evidence, true);
        cp?.c.write(cp.id, "done");
        return finish("submitted");
    }
    const errs = await validationErrors(page);
    const formStill = await page.locator("form input:visible, form textarea:visible").count().catch(() => 0);
    if (errs.length && formStill) await api.fail(id, "rejected_on_submit", `The form showed errors after Submit: ${errs.slice(0, 3).join("; ")}`, false).catch(() => {});
    else await api.submitted(id, { kind: "none", url: page.url(), text: blockedAfter ? blockedAfter.text : "No confirmation was seen.", applicationId: "", screenshot: proof }, false).catch(() => {});
    if (blockedAfter) report.blockers.push(blockedAfter);
    cp?.c.write(cp.id, "done");
    return finish("submission_unconfirmed");
}
