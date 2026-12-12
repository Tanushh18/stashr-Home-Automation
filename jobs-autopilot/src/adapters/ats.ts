/*
 * ATS adapters. What each one adds to the generic adapter, and where it was learned (inspected open-source code, see
 * docs/jobs-autopilot/REPO_STUDY.md):
 *   Greenhouse      form #application-form / #application_form; React-Select dropdowns; confirmation URL ends in /confirmation;
 *                   after Submit it may email a security code (a blocker for you).
 *   Lever           form .application-form under /apply; hCaptcha often on Submit (a human must do it); thanks page /thanks.
 *   Ashby           React fields commit only on real keystrokes (typing "keys"); Yes/No buttons; success = the form unmounts and a
 *                   thank-you message shows; banners for duplicates / caps are failures.
 *   Workday         "Apply" (adventureButton) → "Apply Manually"; sign-in / account creation is a blocker (never automated);
 *                   multi-step with pageFooterNextButton / bottom-navigation-next-button; the same button says "Submit" on the
 *                   review page, so its TEXT decides; beecatcher honeypot; errors in errorMessage.
 *   SmartRecruiters "I'm interested" opens the one-click form; Submit is the final button.
 */
import type { Frame, Locator, Page } from "playwright";
import type { Evidence } from "../core/types.ts";
import { FINAL_TEXT, GenericAdapter, NEXT_TEXT, SUCCESS_TEXT, type Adapter } from "./base.ts";

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const host = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };

export class GreenhouseAdapter extends GenericAdapter {
    name = "greenhouse";
    formRoot = "#application-form, #application_form, form#application-form, [data-sja-ats=greenhouse] form";
    async matches(url: string, page: Page | null) {
        return /greenhouse\.io$/.test(host(url)) || /[?&]gh_jid=/.test(url) || (page ? (await page.locator("#application-form, #application_form, [data-sja-ats=greenhouse], iframe#grnhse_iframe").count()) > 0 : false);
    }
    async open(page: Page, url: string, timeoutMs: number) {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        // Company pages that embed the Greenhouse form in a frame (mongodb.com, many careers sites): open that form's own page.
        const embedded = async () => page.frames().find((f) => f !== page.mainFrame() && /greenhouse\.io\/(embed\/job_app|[^/]+\/jobs\/\d+)/.test(f.url()));
        let frame = await embedded();
        for (let t = 0; !frame && t < 4 && host(page.url()) !== "job-boards.greenhouse.io" && host(page.url()) !== "boards.greenhouse.io"; t++) { await page.waitForTimeout(1500); frame = await embedded(); }
        if (frame) { await page.goto(frame.url(), { waitUntil: "domcontentloaded", timeout: timeoutMs }); await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {}); }
        if (!(await page.locator("#application-form, #application_form, [data-sja-ats=greenhouse] form").count())) {
            const apply = page.locator("button:visible, a:visible").filter({ hasText: /^\s*apply( now| for this job)?\s*$/i }).first();
            if (await apply.count()) { await apply.click(); await page.waitForTimeout(800); }
        }
    }
    async formTarget(page: Page) {
        const root = (await page.locator("#application-form").count()) ? "#application-form" : (await page.locator("#application_form").count()) ? "#application_form" : "[data-sja-ats=greenhouse] form";
        return { target: page as Page | Frame, root };
    }
    async submitButton(target: Page | Frame) {
        const b = target.locator("#submit_app:visible, button[type=submit]:visible, input[type=submit]:visible").filter({ hasText: /submit|apply/i });
        if (await b.count()) return b.first();
        const any = target.locator("#submit_app:visible, input[type=submit]:visible");
        return (await any.count()) ? any.first() : super.submitButton(target);
    }
    async nextButton() { return null; }      // Greenhouse forms are one page
    async confirmation(page: Page, before: { url: string }): Promise<Evidence | null> {
        if (/\/confirmation\b/.test(page.url())) return { kind: "url", url: page.url(), text: clean(await page.locator("body").innerText().catch(() => "")).slice(0, 200), applicationId: "", screenshot: "" };
        return super.confirmation(page, before);
    }
}

export class LeverAdapter extends GenericAdapter {
    name = "lever";
    formRoot = "form#application-form, .application-form form, form.application-form, [data-sja-ats=lever] form";
    async matches(url: string, page: Page | null) { return /(^|\.)lever\.co$/.test(host(url)) || (page ? (await page.locator("[data-sja-ats=lever], .application-question, form[action*='lever']").count()) > 0 : false); }
    async open(page: Page, url: string, timeoutMs: number) {
        const target = /jobs\.lever\.co\/[^/]+\/[0-9a-f-]{36}\/?$/i.test(url) ? url.replace(/\/?$/, "/apply") : url;
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    }
    async formTarget(page: Page) {
        for (const r of ["form#application-form", ".application-form form", "form.application-form", "[data-sja-ats=lever] form"]) if (await page.locator(r).count()) return { target: page as Page | Frame, root: r };
        return { target: page as Page | Frame, root: null };
    }
    async nextButton() { return null; }
    async submitButton(target: Page | Frame) {
        const b = target.locator("#btn-submit:visible, button[type=submit]:visible, [data-qa=btn-submit]:visible");
        return (await b.count()) ? b.first() : super.submitButton(target);
    }
    async confirmation(page: Page, before: { url: string }): Promise<Evidence | null> {
        if (/\/thanks\b/.test(page.url())) return { kind: "url", url: page.url(), text: clean(await page.locator("body").innerText().catch(() => "")).slice(0, 200), applicationId: "", screenshot: "" };
        return super.confirmation(page, before);
    }
}

export class AshbyAdapter extends GenericAdapter {
    name = "ashby";
    typing = "keys" as const;
    formRoot = "[class*=ashby-application-form], [data-sja-ats=ashby] form, form";
    async matches(url: string, page: Page | null) { return /ashbyhq\.com$/.test(host(url)) || (page ? (await page.locator("[class*=ashby-application-form], [data-sja-ats=ashby]").count()) > 0 : false); }
    async open(page: Page, url: string, timeoutMs: number) {
        const target = /jobs\.ashbyhq\.com\/[^/]+\/[0-9a-f-]{36}\/?$/i.test(url) ? url.replace(/\/?$/, "/application") : url;
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
        const tab = page.getByRole("tab", { name: /application/i });
        if (await tab.count()) await tab.first().click().catch(() => {});
    }
    async formTarget(page: Page) {
        // Several elements carry "ashby-application-form" classes (the "Autofill from resume" box is one): use the one with the most fields.
        const roots = ["[data-sja-ats=ashby] form", "[class*=ashby-application-form-container]", "form", "[class*=ashby-application-form]"];
        let best: { r: string; n: number } | null = null;
        for (const r of roots) {
            const loc = page.locator(r).first();
            if (!(await loc.count())) continue;                    // (evaluate would wait for a missing element)
            const n = await loc.evaluate((el: Element) => el.querySelectorAll("input:not([type=hidden]),textarea,select,[role=combobox]").length, undefined, { timeout: 3000 }).catch(() => 0);
            if (n && (!best || n > best.n)) best = { r, n };
        }
        return { target: page as Page | Frame, root: best ? best.r : null };
    }
    async nextButton() { return null; }
    async submitButton(target: Page | Frame) {
        const b = target.locator("button:visible").filter({ hasText: /^\s*submit application\s*$/i });
        return (await b.count()) ? b.first() : super.submitButton(target);
    }
    async confirmation(page: Page, before: { url: string }): Promise<Evidence | null> {
        const formGone = !(await page.locator("[class*=ashby-application-form] input:visible, [data-sja-ats=ashby] form input:visible").count().catch(() => 1));
        const text = clean(await page.locator("body").innerText().catch(() => ""));
        const m = SUCCESS_TEXT.exec(text);
        if (formGone && m) return { kind: "unmounted", url: page.url(), text: text.slice(Math.max(0, m.index - 20), m.index + 160), applicationId: "", screenshot: "" };
        return super.confirmation(page, before);
    }
}

export class WorkdayAdapter extends GenericAdapter {
    name = "workday";
    async matches(url: string, page: Page | null) { return /myworkdayjobs\.com$|myworkdaysite\.com$|workday\.com$/.test(host(url)) || (page ? (await page.locator("[data-automation-id=jobPostingHeader], [data-automation-id=applyFlowPage], [data-sja-ats=workday]").count()) > 0 : false); }
    async open(page: Page, url: string, timeoutMs: number) {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
        const apply = page.locator("[data-automation-id=adventureButton]:visible, a[data-uxi-element-id*=Apply_adventureButton]:visible").first();
        if (await apply.count()) { await apply.click(); await page.waitForTimeout(800); }
        const manual = page.locator("[data-automation-id=applyManually]:visible").first();
        if (await manual.count()) { await manual.click(); await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {}); }
    }
    async formTarget(page: Page) { return { target: page as Page | Frame, root: (await page.locator("[data-automation-id=applyFlowPage]").count()) ? "[data-automation-id=applyFlowPage]" : null }; }
    async stepName(target: Page | Frame) {
        const active = target.locator("[data-automation-id=progressBarActiveStep]").first();
        const t = clean(await active.innerText().catch(() => ""));
        return t.replace(/^current step \d+ of \d+\s*/i, "") || super.stepName(target);
    }
    private async footer(target: Page | Frame): Promise<{ loc: Locator; text: string } | null> {
        const b = target.locator("[data-automation-id=pageFooterNextButton]:visible, [data-automation-id=bottom-navigation-next-button]:visible").first();
        if (!(await b.count())) return null;
        return { loc: b, text: clean(await b.innerText().catch(() => "")) };
    }
    async nextButton(target: Page | Frame) {
        const f = await this.footer(target);
        // The same footer button reads "Submit" on the review page: then it is the final submit, never "next".
        if (f && !FINAL_TEXT.test(f.text) && (NEXT_TEXT.test(f.text) || /continue|next|save/i.test(f.text))) return f.loc;
        return null;
    }
    async submitButton(target: Page | Frame) {
        const f = await this.footer(target);
        return f && FINAL_TEXT.test(f.text) ? f.loc : null;
    }
    async waitStep(target: Page | Frame, previous: string) {
        for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const busy = await target.locator("[data-automation-id=loadingSpinner]:visible, [data-automation-id=pageLoading]:visible").count().catch(() => 0);
            if (!busy && (await this.stepName(target)) !== previous) return;
        }
    }
    async confirmation(page: Page, before: { url: string }): Promise<Evidence | null> {
        const t = clean(await page.locator("[data-automation-id=applicationSubmittedPage], [data-automation-id=congratulationsPopup], body").first().innerText().catch(() => ""));
        if (/application submitted|congratulations|successfully submitted/i.test(t)) return { kind: "text", url: page.url(), text: t.slice(0, 200), applicationId: "", screenshot: "" };
        return super.confirmation(page, before);
    }
}

export class SmartRecruitersAdapter extends GenericAdapter {
    name = "smartrecruiters";
    async matches(url: string, page: Page | null) { return /smartrecruiters\.com$/.test(host(url)) || (page ? (await page.locator("oc-oneclick-form, [data-sja-ats=smartrecruiters]").count()) > 0 : false); }
    async open(page: Page, url: string, timeoutMs: number) {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
        const btn = page.locator("a:visible, button:visible").filter({ hasText: /^\s*(i['’]?m interested|apply( now)?)\s*$/i }).first();
        if (!(await btn.count())) return;
        // The button may open the application in a new tab: follow it in this tab instead.
        const href = await btn.getAttribute("href").catch(() => null);
        if (href && !href.startsWith("#") && !href.startsWith("javascript")) await page.goto(new URL(href, page.url()).toString(), { waitUntil: "domcontentloaded", timeout: timeoutMs });
        else {
            const popup = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null);
            await btn.click();
            const p2 = await popup;
            if (p2) { const u = p2.url(); await p2.close().catch(() => {}); if (u && u !== "about:blank") await page.goto(u, { waitUntil: "domcontentloaded", timeout: timeoutMs }); }
        }
        await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {});
    }
}

// Order matters for page-marker detection: Lever and Ashby have specific markers; Greenhouse's #application-form is checked after them.
export const ADAPTERS: Adapter[] = [new WorkdayAdapter(), new LeverAdapter(), new AshbyAdapter(), new SmartRecruitersAdapter(), new GreenhouseAdapter()];

/** By the server's ATS hint first, then by URL / page markers; the generic adapter otherwise. */
export async function adapterFor(url: string, page: Page | null, hint = ""): Promise<Adapter> {
    const byHint = ADAPTERS.find((a) => a.name === hint);
    if (byHint) return byHint;
    for (const a of ADAPTERS) if (await a.matches(url, null)) return a;          // by URL first
    if (page) for (const a of ADAPTERS) if (await a.matches(url, page)) return a; // then by the page's markers
    return new GenericAdapter();
}

/**
 * Chooses the adapter and opens the application form. When neither the server's hint nor the URL names the ATS (a company careers
 * domain), the page is loaded first and its markers decide; the chosen adapter then opens the form its own way.
 */
export async function resolveAndOpen(page: Page, url: string, hint: string, timeoutMs: number): Promise<Adapter> {
    let adapter = await adapterFor(url, null, hint);
    if (adapter.name === "generic") {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        adapter = await adapterFor(page.url(), page, "");
    }
    await adapter.open(page, url, timeoutMs);
    if (adapter.name === "generic") adapter = await adapterFor(page.url(), page, "");   // the Apply link led to a known ATS
    return adapter;
}
