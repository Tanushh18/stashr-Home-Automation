/*
 * An adapter knows one applicant-tracking system's habits: how to reach its form, how to type into it, which button moves to the next
 * step and which one is the FINAL submit, and what its confirmation looks like. The generic adapter covers any ordinary HTML form;
 * the ATS adapters override only what differs.
 *
 * Safety: navigation buttons are classified by their text and the ATS's markers. A button whose text means "submit / apply / send" is
 * only ever returned as the final submit button, never as "next", so the runner can stop before it.
 */
import type { Frame, Locator, Page } from "playwright";
import type { Evidence } from "../core/types.ts";
import type { Typing } from "../fill/fill.ts";

export const FINAL_TEXT = /^\s*(submit( (my |your )?application)?|apply( now)?|send( (my )?application)?|finish|complete( application)?|confirm( and submit)?)\s*$/i;
export const NEXT_TEXT = /^\s*(next|continue|save (and|&) continue|next step|proceed|review( application)?)\s*(›|>|→)?\s*$/i;
export const SUCCESS_TEXT = /(thank(s| you) for (applying|your application|your interest)|application (has been |was )?(submitted|received|sent|complete)|we('ve| have) received your application|your application (is|has been) (in|submitted)|successfully (applied|submitted))/i;

export interface Adapter {
    name: string;
    typing: Typing;
    /** URL or page markers say it is this ATS. */
    matches(url: string, page: Page | null): Promise<boolean>;
    /** From the posting URL to the first page of the application form (clicks "Apply", "Apply manually"…). */
    open(page: Page, url: string, timeoutMs: number): Promise<void>;
    /** The frame and element holding the form (some sites embed it in an iframe). */
    formTarget(page: Page): Promise<{ target: Page | Frame; root: string | null }>;
    /** The step name shown to you (Workday's progress bar, a heading…). */
    stepName(target: Page | Frame): Promise<string>;
    /** A button that goes to the next step without submitting, or null on the last page. */
    nextButton(target: Page | Frame): Promise<Locator | null>;
    /** The final submit button on the last page, or null. */
    submitButton(target: Page | Frame): Promise<Locator | null>;
    /** After clicking Submit: proof that the site accepted it, or null. */
    confirmation(page: Page, before: { url: string }): Promise<Evidence | null>;
    /** Waits until a new step has rendered after clicking next. */
    waitStep(target: Page | Frame, previous: string): Promise<void>;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** All visible buttons (and submit inputs / link-buttons) under the form root, with their texts. */
export async function buttonsIn(target: Page | Frame, root: string | null): Promise<{ loc: Locator; text: string }[]> {
    const scope = root ? target.locator(root) : target.locator("body");
    const loc = scope.locator("button:visible, input[type=submit]:visible, [role=button]:visible, a.button:visible, a[class*=btn]:visible");
    const n = Math.min(await loc.count(), 60);
    const out: { loc: Locator; text: string }[] = [];
    for (let i = 0; i < n; i++) {
        const b = loc.nth(i);
        const text = clean((await b.innerText().catch(() => "")) || (await b.getAttribute("value").catch(() => "")) || (await b.getAttribute("aria-label").catch(() => "")) || "");
        out.push({ loc: b, text });
    }
    return out;
}

/**
 * Follows an "Apply" button/link in THIS tab: a link that opens a new tab (target=_blank, window.open) is loaded here instead,
 * so the run never ends up looking at the job page while the form sits in another tab.
 */
export async function followApply(page: Page, apply: Locator, timeoutMs: number) {
    const href = await apply.evaluate((el: Element) => (el.tagName === "A" ? (el as HTMLAnchorElement).href : "")).catch(() => "");
    const blank = await apply.evaluate((el: Element) => el.getAttribute("target") === "_blank").catch(() => false);
    if (href && blank && /^https?:/.test(href)) { await page.goto(href, { waitUntil: "domcontentloaded", timeout: timeoutMs }); }
    else {
        const popupP = page.waitForEvent("popup", { timeout: 4000 }).catch(() => null);
        await apply.click();
        const popup = await popupP;
        if (popup) {
            await popup.waitForLoadState("domcontentloaded").catch(() => {});
            const u = popup.url();
            await popup.close().catch(() => {});
            if (/^https?:/.test(u)) await page.goto(u, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        }
    }
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
}

export class GenericAdapter implements Adapter {
    name = "generic";
    typing: Typing = "fill";
    formRoot: string | null = null;
    async matches(_url: string, _page: Page | null) { return true; }
    async open(page: Page, url: string, timeoutMs: number) {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        // A posting page with an "Apply" link/button and no form yet: follow it once.
        const hasForm = await page.locator("form input:visible, form textarea:visible, form select:visible").count();
        if (!hasForm) {
            const apply = page.locator("a:visible, button:visible").filter({ hasText: /^\s*(apply( now| for this job)?|i'?m interested)\s*$/i }).first();
            if (await apply.count()) await followApply(page, apply, timeoutMs);
        }
    }
    async formTarget(page: Page) {
        if (this.formRoot && await page.locator(this.formRoot).count()) return { target: page as Page | Frame, root: this.formRoot };
        const forms = page.locator("form:visible");
        if (await forms.count() === 1) { await forms.first().evaluate((f) => f.setAttribute("data-sja-form", "1")); return { target: page as Page | Frame, root: "[data-sja-form='1']" }; }
        return { target: page as Page | Frame, root: null };
    }
    async stepName(target: Page | Frame) {
        const h = target.locator("h1:visible, h2:visible").first();
        return clean((await h.innerText().catch(() => "")) || "Application");
    }
    protected async classify(target: Page | Frame, root: string | null) {
        const btns = (await buttonsIn(target, root)).filter((b) => b.text && !/^(back|previous|cancel|remove|delete|upload|attach|clear|add( another)?|edit|×|x)$/i.test(b.text));
        return { next: btns.find((b) => NEXT_TEXT.test(b.text))?.loc ?? null, submit: btns.find((b) => FINAL_TEXT.test(b.text))?.loc ?? null };
    }
    async nextButton(target: Page | Frame) { return (await this.classify(target, this.formRoot)).next; }
    async submitButton(target: Page | Frame) { return (await this.classify(target, this.formRoot)).submit; }
    async confirmation(page: Page, before: { url: string }): Promise<Evidence | null> {
        const text = clean(await page.locator("body").innerText().catch(() => ""));
        const m = SUCCESS_TEXT.exec(text);
        const formGone = !(await page.locator("form input:visible, form textarea:visible").count().catch(() => 1));
        const appId = /(application|reference|confirmation)\s*(id|number|no\.?|#)\s*[:#]?\s*([A-Z0-9-]{4,})/i.exec(text);
        if (m) return { kind: page.url() !== before.url ? "url" : "text", url: page.url(), text: text.slice(Math.max(0, m.index - 40), m.index + 160), applicationId: appId ? appId[3] : "", screenshot: "" };
        if (formGone && page.url() !== before.url && /(thank|confirm|success|submitted|complete)/i.test(page.url())) return { kind: "url", url: page.url(), text: text.slice(0, 160), applicationId: appId ? appId[3] : "", screenshot: "" };
        return null;
    }
    async waitStep(target: Page | Frame, previous: string) {
        for (let i = 0; i < 30; i++) {
            await new Promise((r) => setTimeout(r, 300));
            if ((await this.stepName(target)) !== previous) return;
        }
    }
}
