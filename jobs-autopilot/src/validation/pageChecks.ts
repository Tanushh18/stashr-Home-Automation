/*
 * What the page says about itself:
 *   blockers(page)          CAPTCHAs, sign-in walls, MFA / emailed codes, "already applied", caps, closed postings, error pages.
 *                           The worker never solves or bypasses any of them: a fatal blocker stops the run and asks you.
 *   validationErrors(page)  the form's own error messages (aria-invalid fields, error texts, alert banners).
 */
import type { Frame, Page } from "playwright";
import type { Blocker } from "../core/types.ts";

/** Visible text matching re in the page or any of its frames (bot-check pages are often drawn inside a frame). */
const visibleText = async (page: Page | Frame, re: RegExp) => {
    const frames: (Page | Frame)[] = "frames" in page && typeof (page as Page).frames === "function" ? [page, ...(page as Page).frames().slice(1, 12)] : [page];
    for (const f of frames) if (await f.getByText(re).first().isVisible().catch(() => false)) return true;
    return false;
};

export async function blockers(page: Page | Frame): Promise<Blocker[]> {
    const out: Blocker[] = [];
    // CAPTCHA: a visible challenge (or a checkbox widget) stops everything; an invisible badge only warns that Submit may need you.
    const challenge = page.locator([
        "iframe[src*='hcaptcha.com']:visible", "iframe[title*='hCaptcha' i]:visible", "iframe[src*='recaptcha'][src*='bframe']:visible",
        "iframe[title='reCAPTCHA']:visible", "iframe[src*='challenges.cloudflare.com']:visible", ".cf-turnstile:visible", "#px-captcha:visible",
        "[data-sja-test=captcha]:visible"
    ].join(", "));
    const n = await challenge.count().catch(() => 0);
    let visibleChallenge = false;
    for (let i = 0; i < n; i++) {
        const el = challenge.nth(i);
        // The invisible reCAPTCHA's corner badge (an iframe titled "reCAPTCHA", size=invisible) is not a challenge.
        const badge = await el.evaluate((e: Element) => Boolean(e.closest(".grecaptcha-badge")) || /[?&]size=invisible/.test(e.getAttribute("src") || "")).catch(() => false);
        if (badge) continue;
        const box = await el.boundingBox().catch(() => null);
        const onScreen = box && box.x + box.width > 0 && box.y + box.height > 0;   // parked off-screen until a challenge is triggered
        if (box && onScreen && box.width > 60 && box.height > 50) { visibleChallenge = true; break; }
    }
    if (visibleChallenge || await visibleText(page, /(verify you are human|i'?m not a robot|complete the security check|^\s*security check\s*$|checking (if the site connection is secure|your browser)|press (and|&) hold)/i)) out.push({ kind: "captcha", text: "A CAPTCHA / human check is on the page: only you can complete it.", fatal: true });
    else if (await page.locator(".grecaptcha-badge, iframe[src*='recaptcha/enterprise'], iframe[src*='recaptcha/api2/anchor'][style*='hidden'], script[src*='recaptcha']").count().catch(() => 0)) {
        out.push({ kind: "captcha_invisible", text: "The site uses an invisible CAPTCHA: Submit may ask you to solve a challenge.", fatal: false });
    }
    // Sign-in walls: never create accounts, type passwords, or start a sign-in (not even "enter your email → Continue").
    const pw = await page.locator("input[type=password]:visible").count().catch(() => 0);
    const wall = pw ? "a password box" : await page.locator("[data-automation-id=signInContent]:visible, [data-automation-id=createAccountLink]:visible, [data-automation-id=signInLink]:visible").count().catch(() => 0) ? "Workday sign-in" : await loginWall(page);
    if (wall) out.push({ kind: "login_required", text: `The site asks you to sign in or create an account first (${wall}). Sign in yourself, or apply on the site.`, fatal: true });
    if (await visibleText(page, /(two[- ]factor|2-step verification|two[- ]step verification|multi[- ]factor|authenticator app|security key|approve (the )?sign[- ]in request)/i)) {
        out.push({ kind: "mfa", text: "The site asks for two-step verification: only you can complete it.", fatal: true });
    }
    if (await page.locator("input[autocomplete=one-time-code]:visible").count().catch(() => 0) || await visibleText(page, /(enter (the )?(\d-digit )?(verification|security|one[- ]time|otp) code|we('ve| have) (sent|emailed|texted) (you )?(a|an) (\d-digit )?(code|otp|verification|link)|check your (email|inbox) for (a|the) (code|link)|verify your email( address)? to continue|enter (the )?otp)/i)) {
        out.push({ kind: "email_code", text: "The site wants a code or link sent to your email or phone.", fatal: true });
    }
    // A bot-protection page ("Access is temporarily restricted … unusual activity"): never worked around; you apply yourself.
    if (await visibleText(page, /(access (is )?(temporarily )?(restricted|denied|blocked)|unusual (activity|traffic) from your (device|network|computer)|automated (\(bot\) )?(activity|queries|requests)|request (was )?blocked|you have been blocked)/i)) out.push({ kind: "access_denied", text: "The site's bot protection blocked the browser: apply yourself on the site.", fatal: true });
    if (await visibleText(page, /(you('ve| have) already applied|already submitted an application|duplicate application|application already exists)/i)) out.push({ kind: "already_applied", text: "The site says you already applied.", fatal: true });
    // The limit REACHED stops the run; a policy note on the form ("no more than 3 applications in any 90 days") is only a warning.
    if (await visibleText(page, /(you('ve| have)? (reached|exceeded|hit) (the |your )?(maximum|max|limit)|(application )?limit (has been |was )?reached|maximum number of applications (has been |was )?reached|you cannot (submit|apply)( to| for)? (any )?more|no (more|further) applications (can|may) be (submitted|accepted)|you have already (submitted|applied (to|for)) \d+)/i)) out.push({ kind: "application_cap", text: "The site's application limit was reached.", fatal: true });
    else if (await visibleText(page, /(application limits?\s*:|(no more than|maximum of|up to|limit of) \d+ (applications|roles|positions)|limits the number (and frequency )?of applications)/i)) out.push({ kind: "application_policy", text: "The company limits how many applications you may send (see its note on the form): prefer your best-matching role there.", fatal: false });
    if (await visibleText(page, /(no longer (accepting applications|available|open)|this (job|position|posting) (has been )?(closed|filled|expired)|job not found|posting (is )?closed)/i)) out.push({ kind: "closed", text: "The posting is closed.", fatal: true });
    if (await visibleText(page, /^(404|page not found|something went wrong|an error (has )?occurred)\b/i)) out.push({ kind: "error_page", text: "The site shows an error page.", fatal: true });
    return out;
}

/** Sign-in hosts and paths: an identity provider's page is never part of an application. */
const AUTH_HOST = /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|www\.facebook\.com|secure\.indeed\.com|[^/]*\.okta\.com|[^/]*\.auth0\.com|login\.[^/]+)$/i;
const AUTH_PATH = /(^|\/)(login|log-in|signin|sign-in|sign_in|authwall|checkpoint|uas\/login|nlogin|oauth2?|sso|auth\/(login|signin)|account\/(login|signin|create|register)|candidate\/(login|register)|register)(\/|$|\?|\.)/i;

/**
 * A page (or a dialog over it) whose purpose is signing in or creating an account, even without a password box yet:
 * email-first sign-in ("Enter your email → Continue"), "Continue with Google / LinkedIn" choices, "Log in to apply" pop-ups,
 * "your session has expired". Ordinary application forms are not flagged for an "Apply with LinkedIn" button or a "Sign in" link
 * in the site header: the page must have no application fields beyond an email / username box.
 * Returns what gave it away, or "".
 */
export async function loginWall(page: Page | Frame): Promise<string> {
    const url = (() => { try { return new URL(page.url()); } catch { return null; } })();
    if (url && AUTH_HOST.test(url.host)) return `the sign-in page of ${url.host}`;
    if (url && /linkedin\.com$/i.test(url.host) && /^\/(authwall|login|checkpoint|uas|signup)/i.test(url.pathname)) return "LinkedIn sign-in";
    return page.evaluate((authPath: string) => {
        const clean = (t: string | null | undefined) => String(t ?? "").replace(/\s+/g, " ").trim();
        const vis = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 2 && r.height > 2 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05; };
        const textOf = (el: Element) => clean((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute("aria-label") || "");
        const SIGN_ACTION = /^(sign ?in|log ?in|login|sign in to (apply|continue)|log ?in to (apply|continue)|login to apply|create (an |your )?account|create account to apply|register( now)?|register to apply|sign up( to apply)?|(continue|sign in|log in|sign up|login) with (google|linkedin|microsoft|apple|facebook|github|email|indeed|seek|your email)|use (my |your )?email( instead)?|forgot( your)? password\??|send (me )?(a )?(magic|login|sign[- ]in) link)$/i;
        const SIGN_HEAD = /^(sign ?in|log ?in|login|welcome back|create (an |your )?account|sign up|register|candidate (login|sign ?in|portal)|sign in to (apply|continue|your account)|log ?in to (apply|continue|your account)|already have an account\??|your session (has )?expired|session expired)\b/i;
        const EXPIRED = /(your session (has )?(expired|timed out)|please (sign|log) ?in again|you (have been|were) (signed|logged) out)/i;
        const fieldsIn = (scope: Element | Document) => Array.from(scope.querySelectorAll("input, textarea, select")).filter((x) => {
            const t = ((x as HTMLInputElement).type || "").toLowerCase();
            return !["hidden", "submit", "button", "image", "reset", "search"].includes(t) && vis(x) || (t === "file" && x.closest("label, div") && vis(x.closest("label, div")!));
        });
        const identity = (x: Element) => /(e-?mail|user ?name|login|phone|mobile)/i.test([x.getAttribute("type"), x.getAttribute("name"), x.id, x.getAttribute("autocomplete"), x.getAttribute("placeholder"), x.getAttribute("aria-label"), (x as HTMLInputElement).labels?.[0]?.textContent].join(" "));
        const judge = (scope: Element | Document, where: string): string => {
            const actions = Array.from(scope.querySelectorAll("button, a, [role=button], input[type=submit]")).filter(vis).map(textOf).filter((t) => t && t.length < 60);
            const heads = Array.from(scope.querySelectorAll("h1, h2, h3, legend, [role=heading], [class*=title i]")).filter(vis).map(textOf).filter((t) => t && t.length < 80);
            const signActions = actions.filter((t) => SIGN_ACTION.test(t));
            const signHead = heads.find((t) => SIGN_HEAD.test(t));
            if (!signActions.length && !signHead) return "";
            const fields = fieldsIn(scope);
            const appFields = fields.filter((x) => !identity(x) && !["checkbox", "radio"].includes(((x as HTMLInputElement).type || "").toLowerCase()));
            if (appFields.length) return "";                                   // a real application form that merely offers sign-in
            if (signHead) return `${where}"${signHead.slice(0, 40)}"`;
            // (Plain "Sign in" / "Sign up" links alone are a site header, not a wall: the form may still be loading.)
            if (fields.length || /with (google|linkedin|microsoft|apple|facebook|github|indeed|email|your email)/i.test(signActions.join(" ")) || /to apply|magic|password/i.test(signActions.join(" "))) return `${where}"${signActions[0]}"`;
            return "";
        };
        // 1. A dialog over the page that asks you to sign in blocks the form, whatever is behind it.
        for (const d of Array.from(document.querySelectorAll("[role=dialog], [aria-modal=true], dialog[open], .modal.show, .modal.in, [class*=modal][class*=open]")).filter(vis)) {
            const why = judge(d, "a sign-in pop-up: ");
            if (why) return why;
            if (EXPIRED.test(clean((d as HTMLElement).innerText))) return "the session expired";
        }
        // 2. The page itself.
        const body = clean(document.body ? document.body.innerText : "");
        if (EXPIRED.test(body) && fieldsIn(document).filter((x) => !identity(x)).length === 0) return "the session expired";
        const path = location.pathname + location.search;
        const pathHit = new RegExp(authPath, "i").test(path);
        const why = judge(document, "");
        if (why) return why;
        if (pathHit && fieldsIn(document).every(identity) && fieldsIn(document).length <= 2 && !document.querySelector("input[type=file]")) return `a sign-in address (${location.pathname.slice(0, 40)})`;
        return "";
    }, AUTH_PATH.source).catch(() => "");
}

export async function validationErrors(page: Page | Frame): Promise<string[]> {
    return page.evaluate(() => {
        const clean = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, " ").trim();
        const vis = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
        const out = new Set<string>();
        const sels = ["[role=alert]", "[aria-live=assertive]", ".error", ".error-message", ".field-error", ".invalid-feedback", "[class*=error-text]", "[class*=errorMessage]", "[data-automation-id=errorMessage]", "[id$=-error]", "[class*=_error]"];
        for (const el of Array.from(document.querySelectorAll(sels.join(",")))) {
            if (!vis(el)) continue;
            const t = clean((el as HTMLElement).innerText);
            if (t && t.length < 300) out.add(t);
        }
        for (const el of Array.from(document.querySelectorAll("[aria-invalid=true]"))) {
            if (!vis(el)) continue;
            const id = el.getAttribute("aria-describedby") || el.getAttribute("aria-errormessage");
            const d = id ? document.getElementById(id.split(" ")[0]) : null;
            const lab = (el as HTMLInputElement).labels && (el as HTMLInputElement).labels![0];
            out.add(clean(d?.innerText) || `${clean(lab?.innerText) || el.getAttribute("name") || "A field"} is invalid`);
        }
        return Array.from(out).slice(0, 30);
    });
}
