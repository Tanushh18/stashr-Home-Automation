/*
 * The tablet's form helper (src/tablet/jobfill.js, shipped byte-identical in the Hub's assets) on the same local test forms as the
 * laptop worker. TabletHost below does what the Hub's JobFormRunner.kt does with it, step for step: the script reads the page and
 * makes scripted changes; real taps (at the coordinates it returns) and real keystrokes are used where a field needs them; every
 * value is read back. Dry runs must never submit; the one real run taps Submit once and needs the confirmation.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { DetectedField } from "../src/core/types.ts";
import { sameValue } from "../src/fill/fill.ts";
import { BASE, RESUME, job, persona, submits } from "./helpers.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const INPAGE = fs.readFileSync(path.join(here, "..", "src", "form-detection", "inpage.js"), "utf8").trim();
const JOBFILL = fs.readFileSync(path.join(here, "..", "src", "tablet", "jobfill.js"), "utf8");
const HUB_ASSETS = path.join(here, "..", "..", "hub-app", "app", "src", "main", "assets", "jobs");
const norm = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const digits = (s: string) => String(s ?? "").replace(/\D/g, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

type R = { ok: boolean; shown: string; note: string };

/** The Hub's runner, in TypeScript: the same calls into jobfill.js, the same taps and keys. */
class TabletHost {
    constructor(public page: Page) {}
    async install() { await this.page.evaluate(`window.__sjaDetect = ${INPAGE};`); return this.page.evaluate(JOBFILL); }
    js<T>(expr: string): Promise<T> { return this.page.evaluate(expr) as Promise<T>; }
    call<T>(fn: string, ...args: unknown[]): Promise<T> { return this.js<T>(`window.__sja.${fn}(${args.map((a) => JSON.stringify(a)).join(",")})`); }
    async tap(sel: string | null) {
        if (!sel) return false;
        const at = await this.call<{ x: number; y: number; vw: number } | null>("at", sel);
        if (!at) return false;
        const vp = this.page.viewportSize()!;
        await this.page.mouse.click(at.x * vp.width / at.vw, at.y * vp.width / at.vw);
        return true;
    }
    async type(text: string) { await this.page.keyboard.type(text, { delay: 8 }); }
    async key(k: string) { await this.page.keyboard.press(k); }
    /** Real typing into a box: focus, select all, delete, type, Tab. */
    async keys(f: DetectedField, value: string, tab = true) {
        await this.call("focusKey", f.key);
        await this.key("Backspace");
        await this.type(value);
        if (tab) await this.key("Tab");
    }

    async detectWithOptions(root: string): Promise<DetectedField[]> {
        const fields = await this.call<DetectedField[]>("detect", root);
        for (const f of fields) {
            if (f.kind === "combobox" && !f.options.length && !f.honeypot && !f.disabled && ["react-select", "workday-listbox", "aria-combobox"].includes(f.widget)) {
                await this.tap(await this.call<string>("control", f.key, f.widget));
                await sleep(600);
                f.options = [...new Set(await this.call<string[]>("options"))].slice(0, 80);
                await this.key("Escape"); await this.key("Escape");
            }
        }
        return fields;
    }

    async fill(f: DetectedField, value0: string, resume: { b64: string; name: string }): Promise<R> {
        const value = ["select", "combobox", "radio", "buttons"].includes(f.kind) && f.options.length ? (await this.call<string | null>("matchOption", value0, f.options, f.label)) ?? value0 : value0;
        if (f.kind === "file") {
            const held = await this.call<string[]>("upload", f.key, resume.b64, resume.name, "application/pdf");
            let st = await this.call<{ shown: boolean; failed: boolean; busy: boolean }>("uploadState", resume.name);
            const limit = held.includes(resume.name) ? 2 : 20;
            for (let t = 0; !st.shown && !st.failed && t < limit; t++) { await sleep(1000); st = await this.call("uploadState", resume.name); }
            for (let t = 0; st.shown && st.busy && t < 30; t++) { await sleep(1000); st = await this.call("uploadState", resume.name); }
            if (st.failed) return { ok: false, shown: "", note: "the site rejected the file" };
            const ok = held.includes(resume.name) || st.shown;
            return { ok, shown: st.shown ? resume.name : held.join(", "), note: ok ? "" : "the file did not attach" };
        }
        switch (f.kind) {
            case "text": case "textarea": case "number": {
                let shown = await this.call<string>("setText", f.key, value);
                let v = sameValue(value, shown, f);
                if (!v.ok && f.inputType === "tel" && digits(value)) { await this.keys(f, digits(value).replace(/^91(?=\d{10}$)/, "")); shown = await this.call("shown", f.key, f.kind); v = sameValue(value, shown, f); }
                if (!v.ok) { await this.keys(f, value); shown = await this.call("shown", f.key, f.kind); v = sameValue(value, shown, f); }
                return { ok: v.ok, shown, note: v.note };
            }
            case "date": {
                let iso = value.trim();
                const m = iso.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
                if (m) iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { ok: false, shown: "", note: `"${value}" is not a date` };
                if (f.widget !== "text-date") { const shown = await this.call<string>("setText", f.key, iso); const v = sameValue(iso, shown, f); return { ok: v.ok, shown, note: v.note }; }
                const [y, mo, d] = iso.split("-");
                const ph = norm(f.placeholder);
                const typed = /^dd/.test(ph) ? `${d}/${mo}/${y}` : /^yyyy/.test(ph) ? iso : `${mo}/${d}/${y}`;
                await this.keys(f, typed, false);
                await sleep(300);
                const cal = await this.call<string>("calendarChoice");
                if (cal) await this.key("Enter");
                await this.key("Escape"); await this.key("Tab");
                const shown = await this.call<string>("value", f.key);
                if (cal) {
                    const c = /(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(cal);
                    if (!(c && Number(c[3]) === Number(y) && MONTHS.indexOf(c[1].toLowerCase()) + 1 === Number(mo) && Number(c[2]) === Number(d))) return { ok: false, shown, note: `the calendar chose "${cal}"` };
                }
                const ok = Boolean(shown) && (digits(shown) === digits(typed) || norm(shown) === norm(typed));
                return { ok, shown, note: ok ? "" : `the page shows "${shown}"` };
            }
            case "select": { const r = await this.call<R>("setSelect", f.key, value, f.label); return r; }
            case "radio": case "checkboxes": {
                const r = await this.call<R & { taps: string[] }>("setChoice", f.key, f.kind, value, f.options);
                if (r.ok) return r;
                for (const s of r.taps) await this.tap(s);
                const shown = await this.call<string>("choiceShown", f.key, f.options);
                const wanted = f.kind === "radio" ? [value] : value.split(/\s*[,;]\s*/);
                const ok = wanted.every((w) => shown.split(", ").some((c) => norm(c) === norm(w)));
                return { ok, shown, note: ok ? "" : r.note };
            }
            case "checkbox": {
                const on = /^(yes|true|on|checked|i agree|agree|1)$/i.test(value);
                const r = await this.call<R & { tap: string | null }>("setCheckbox", f.key, on);
                if (r.ok) return r;
                await this.tap(r.tap);
                const now = await this.call<boolean>("checked", f.key);
                return { ok: now === on, shown: now ? "Yes" : "No", note: "" };
            }
            case "buttons": {
                const r = await this.call<R & { tap: string | null }>("pressButton", f.key, value);
                if (r.ok) return r;
                await this.tap(r.tap);
                const ok = await this.call<boolean>("buttonPressed", f.key, value);
                return { ok, shown: ok ? value : "", note: ok ? "" : "the button did not stay selected" };
            }
            case "combobox": {
                if (f.widget === "datalist") { const shown = await this.call<string>("setText", f.key, value); return { ok: norm(shown) === norm(value), shown, note: "" }; }
                if (f.widget === "lever-location") {
                    const head = value.split(",")[0].trim(), tail = value.split(",").slice(1).join(",").trim();
                    await this.keys(f, head.slice(0, 40), false);
                    let texts: string[] = [];
                    for (let t = 0; t < 30; t++) { texts = await this.call("leverItems", f.key); if (texts.some((x) => norm(x).startsWith(norm(head)))) break; await sleep(500); }
                    const country = /india/i.test(tail) ? /(\bind|india)\s*$/i : tail ? new RegExp(tail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
                    let i = texts.findIndex((t) => norm(t).startsWith(`${norm(head)},`) && (!country || country.test(t)));
                    if (i < 0 && !country) i = texts.findIndex((t) => norm(t).startsWith(norm(head)));
                    if (i < 0) { await this.key("Escape"); return { ok: false, shown: "", note: `no location result for "${value}"` }; }
                    await this.tap(`[data-sja-loc="${i}"]`);
                    await sleep(300);
                    const p = await this.call<{ shown: string; picked: string }>("leverPicked", f.key);
                    const ok = Boolean(p.picked) && norm(p.shown) === norm(texts[i]);
                    return { ok, shown: p.shown, note: ok ? `picked "${texts[i]}"` : "the location was not picked" };
                }
                // React-Select / ARIA combobox / Workday list: open it, type to filter, tap the matching option.
                const control = await this.call<string>("control", f.key, f.widget);
                await this.tap(control);
                await sleep(250);                       // a list that closes on blur may still have a close timer running
                if (f.widget !== "workday-listbox") { await this.type(value.slice(0, 40)); await sleep(f.widget === "react-select" ? 400 : 1200); }
                // Wait first: tapping a list that is still loading closes it, which throws the typed text away.
                const settle = async (v: string) => { for (let t = 0; t < 12; t++) { const p = await this.call<{ sel: string; text: string } | null>("best", v, f.label); if (p) return p; await sleep(400); } return null; };
                let picked = await settle(value);
                if (!picked && !(await this.call<string[]>("options")).length) {
                    await this.tap(control); await sleep(500);
                    if (f.widget !== "workday-listbox") await this.type(value.slice(0, 40));
                    picked = await settle(value);
                }
                const head = value.split(",")[0].trim();
                if (!picked && head && head !== value && f.widget !== "workday-listbox") { await this.call("clearCombo", f.key); await this.type(head.slice(0, 40)); await sleep(800); picked = await settle(head); }
                for (const alt of picked || f.widget === "workday-listbox" ? [] : await this.call<string[]>("searchAlternatives", value, f.label)) {
                    await this.call("clearCombo", f.key); await this.type(alt); await sleep(800);
                    picked = await settle(alt === "Other" ? "Other" : value);
                    if (picked) break;
                }
                if (!picked) { const seen = await this.call<string[]>("options"); const foc = await this.js<string>("document.activeElement ? document.activeElement.id || document.activeElement.tagName : ''"); await this.key("Escape"); return { ok: false, shown: "", note: `no option "${value}" (open list: ${JSON.stringify(seen)}, focus ${foc})` }; }
                await this.tap(picked.sel);
                let shown = await this.call<string>("shown", f.key, f.kind);
                for (let t = 0; t < 8 && !shown; t++) { await sleep(250); shown = await this.call("shown", f.key, f.kind); }
                const want0 = norm(value.split(",")[0]);
                const partOfPicked = Boolean(norm(shown) && (norm(picked.text).startsWith(norm(value)) || norm(picked.text).startsWith(want0)) && norm(picked.text).includes(norm(shown)));
                const meant = norm(shown) === norm(picked.text) && (await this.call<string | null>("matchOption", value, [picked.text], f.label)) === picked.text;
                const ok = norm(shown) === norm(value) || (norm(shown).includes(norm(value)) && norm(value).length > 2) || partOfPicked || meant;
                return { ok, shown, note: ok ? "" : `the dropdown shows "${shown}"` };
            }
        }
        return { ok: false, shown: "", note: `unsupported field kind ${f.kind}` };
    }

    /** One application, as the Hub runs it: open → fields → answers → fill and check → buttons. Submits only when told to. */
    async run(url: string, { submit = false } = {}) {
        await this.page.goto(url);
        await this.install();
        let ats = await this.call<string>("ats");
        for (let i = 0; i < 4; i++) {
            const p = await this.call<{ goto?: string; tap?: string; ready?: boolean }>("prepare", ats);
            if (p.ready) break;
            if (p.goto) await this.page.goto(p.goto); else await this.tap(p.tap!);
            await this.page.waitForLoadState("domcontentloaded"); await sleep(500);
            await this.install(); ats = await this.call<string>("ats");
        }
        const blockers = await this.call<{ kind: string; fatal: boolean }[]>("blockers");
        const fatal = blockers.find((b) => b.fatal);
        if (fatal) return { blocked: fatal.kind, results: [], missing: [] as string[], submit: null as null | { sel: string; text: string }, evidence: null };
        const root = await this.call<string>("root", ats);
        const fields = await this.detectWithOptions(root);
        const set = await persona().answer(fields);
        const resume = { b64: fs.readFileSync(RESUME).toString("base64"), name: path.basename(RESUME) };
        const results: (R & { label: string; kind: string; required: boolean })[] = [];
        for (const f of fields) {
            const a = set.answers.find((x) => x.key === f.key);
            if (f.honeypot || !a || a.action === "skip" || a.action === "manual" || ((f.disabled || f.readOnly) && f.kind !== "file")) continue;
            const r = await this.fill(f, String(a.value ?? ""), resume);
            results.push({ ...r, label: f.label, kind: f.kind, required: f.required });
        }
        const after = await this.call<DetectedField[]>("detect", root);
        const missing = after.filter((f) => f.required && !f.honeypot && !f.disabled && !String(f.value ?? "").trim()).map((f) => f.label);
        const btn = await this.call<{ next: { sel: string; text: string } | null; submit: { sel: string; text: string } | null }>("buttons", ats, root);
        let evidence = null;
        if (submit && btn.submit) {
            const before = this.page.url();
            const beforeSuccess = await this.call<number>("successCount");
            await this.tap(btn.submit.sel);
            for (let t = 0; t < 20 && !evidence; t++) { await sleep(500); try { await this.install(); evidence = await this.call("confirmation", ats, before, beforeSuccess); } catch { /* navigating */ } }
        }
        return { blocked: "", results, missing, submit: btn.submit, evidence, ats };
    }
}

test.describe("the tablet's form helper (jobfill.js)", () => {
    test("the Hub ships the same jobfill.js and inpage.js (they never drift)", () => {
        expect(fs.readFileSync(path.join(HUB_ASSETS, "jobfill.js"), "utf8")).toBe(JOBFILL);
        expect(fs.readFileSync(path.join(HUB_ASSETS, "inpage.js"), "utf8").trim()).toBe(INPAGE);
    });

    for (const [name, url, minFilled] of [
        ["Greenhouse", "/greenhouse/apply.html", 6], ["Lever", "/lever/apply.html", 6], ["Ashby", "/ashby/apply.html", 5],
        ["a generic form", "/generic/apply.html", 6], ["widgets", "/generic/widgets.html", 3], ["patterns from live forms", "/generic/live-patterns.html", 6]
    ] as const) {
        test(`${name}: every answered field filled and read back, resume attached, Submit found, nothing submitted`, async ({ page }) => {
            const host = new TabletHost(page);
            const r = await host.run(`${BASE}${url}`);
            expect(r.blocked).toBe("");
            const bad = r.results.filter((x) => !x.ok).map((x) => `${x.label} (${x.kind}): ${x.note} [${x.shown}]`);
            expect(bad, bad.join("\n")).toEqual([]);
            expect(r.results.length).toBeGreaterThanOrEqual(minFilled);
            expect(r.missing).toEqual([]);
            expect(r.submit).not.toBeNull();
            expect(await submits(page)).toBe(0);
        });
    }

    test("Greenhouse: with the fence's yes, one Submit tap and the confirmation page is the evidence", async ({ page }) => {
        const host = new TabletHost(page);
        const r = await host.run(`${BASE}/greenhouse/apply.html`, { submit: true });
        expect(r.results.every((x) => x.ok)).toBe(true);
        expect(r.evidence).not.toBeNull();
        expect((r.evidence as unknown as { kind: string }).kind).toBe("url");
    });

    for (const [url, kind] of [["/generic/captcha.html", "captcha"], ["/generic/bot-blocked.html", "access_denied"], ["/generic/closed.html", "closed"], ["/generic/duplicate.html", "already_applied"]] as const) {
        test(`stops for ${kind} before touching anything`, async ({ page }) => {
            const r = await new TabletHost(page).run(`${BASE}${url}`);
            expect(r.blocked).toBe(kind);
            expect(await submits(page)).toBe(0);
        });
    }

    test("sign-in walls, two-step checks and emailed codes stop the run; a form that merely offers sign-in does not", async ({ page }) => {
        for (const [f, kind] of [["create-account.html", "login_required"], ["email-first.html", "login_required"], ["modal.html", "login_required"], ["oauth-only.html", "login_required"],
            ["session-expired.html", "login_required"], ["mfa.html", "mfa"], ["otp.html", "email_code"], ["form-with-signin-links.html", ""]] as const) {
            const r = await new TabletHost(page).run(`${BASE}/login/${f}`);
            expect(r.blocked, f).toBe(kind);
        }
        expect(await submits(page)).toBe(0);
    });

    test("buttons: a Submit-like button is never offered as Next", async ({ page }) => {
        await page.goto(`${BASE}/generic/apply.html`);
        const host = new TabletHost(page);
        await host.install();
        const b = await host.call<{ next: { text: string } | null; submit: { text: string } | null }>("buttons", "generic", "");
        if (b.next) expect(/submit|apply|send|finish|confirm/i.test(b.next.text)).toBe(false);
    });
});
