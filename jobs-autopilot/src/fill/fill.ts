/*
 * Filling one field and proving it: every fill is read back from the page. A value the page reformatted (phone masks, dates) is
 * accepted when it still means the same; a value the page rejected, truncated or ignored is reported as not filled.
 *
 * Typing styles: "fill" (fast, sets the value and fires input/change) or "keys" (real keystrokes, Select-All first, then Tab), for
 * React forms that only commit on keyboard events (Ashby).
 */
import type { Frame, Locator, Page } from "playwright";
import type { Answer, DetectedField, FillResult } from "../core/types.ts";
import { sel } from "../form-detection/detect.ts";
import { matchOption, searchAlternatives } from "../field-mapping/options.ts";

export type Typing = "fill" | "keys";
const norm = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const digits = (s: string) => String(s ?? "").replace(/\D/g, "");

export function sameValue(want: string, shown: string, f: Pick<DetectedField, "inputType" | "kind">): { ok: boolean; note: string } {
    if (norm(want) === norm(shown)) return { ok: true, note: "" };
    if (f.inputType === "tel" || /phone|mobile/i.test(f.kind)) {
        const a = digits(want), b = digits(shown);
        if (a && b && (a === b || a.endsWith(b) || b.endsWith(a))) return { ok: true, note: `shown as "${shown}" (formatted)` };
    }
    if (f.inputType === "date" || f.kind === "date") { if (digits(want) === digits(shown)) return { ok: true, note: "date formatted" }; }
    if (shown && want.startsWith(shown) && shown.length < want.length) return { ok: false, note: `truncated to ${shown.length} characters` };
    if (!shown) return { ok: false, note: "the page did not keep the value" };
    return { ok: false, note: `the page shows "${shown.slice(0, 60)}" instead` };
}

async function typeInto(el: Locator, page: Page | Frame, value: string, typing: Typing) {
    await el.scrollIntoViewIfNeeded().catch(() => {});
    if (typing === "keys") {
        await el.click({ timeout: 5000 });
        await el.press("ControlOrMeta+a");
        await el.press("Backspace");
        await el.pressSequentially(value, { delay: 8 });
        await el.press("Tab");
    } else {
        await el.fill(value, { timeout: 5000 });
        await el.dispatchEvent("blur", undefined, { timeout: 3000 }).catch(() => {});
    }
}

async function shownText(page: Page | Frame, f: DetectedField): Promise<string> {
    return page.locator(sel(f.key)).first().evaluate((el: Element, kind: string) => {
        const clean = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, " ").trim();
        const e = el as HTMLInputElement & HTMLSelectElement;
        if (kind === "select") { const o = e.options[e.selectedIndex]; return o && o.value !== "" ? clean(o.text) : ""; }
        if (kind === "combobox") {
            const ctl = el.closest("[class*=select__control]");
            const v = ctl && ctl.querySelector("[class*=single-value], [class*=multi-value__label]");
            if (v) return clean(v.textContent);
            if (el.tagName === "BUTTON") return clean((el as HTMLElement).innerText);
            const wd = el.closest("[data-automation-id=multiselectInputContainer]")?.parentElement?.querySelector("[data-automation-id=selectedItem]");
            if (wd) return clean(wd.textContent);
            return clean(e.value);
        }
        return e.value ?? "";
    }, f.kind);
}

/** Clicks the best matching option of an open dropdown: exact, then "starts with", then a whole-word match. Returns its text. */
async function pickOption(page: Page | Frame, value: string, label = ""): Promise<string | null> {
    const options = page.locator("[role=listbox]:visible [role=option], [data-automation-id=promptOption]:visible, [class*=select__option]:visible");
    await options.first().waitFor({ timeout: 4000 }).catch(() => {});
    const n = await options.count();
    const want = norm(value);
    const word = new RegExp(`(^|[^a-z0-9])${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
    let best: { i: number; score: number; text: string } | null = null;
    for (let i = 0; i < n; i++) {
        const raw = await options.nth(i).innerText().catch(() => "");
        const t = norm(raw);
        // "India" must pick "India +91", not "British Indian Ocean Territory +246".
        const score = t === want ? 4 : t.startsWith(want) && word.test(t) ? 3 : t.startsWith(want) ? 2 : word.test(t) ? 1.5 : want.length > 3 && t.includes(want) ? 1 : 0;
        if (score && (!best || score > best.score)) best = { i, score, text: raw.trim() };
        if (score === 4) break;
    }
    if (!best && label && n) {
        const texts: string[] = [];
        for (let i = 0; i < n; i++) texts.push((await options.nth(i).innerText().catch(() => "")).trim());
        const m = matchOption(value, texts, label);
        if (m) best = { i: texts.indexOf(m), score: 1, text: m };
    }
    if (!best) return null;
    await options.nth(best.i).click({ timeout: 4000 });
    return best.text;
}

/** Lets a search-as-you-type list catch up: its debounce, then its request. */
async function settle(page: Page | Frame) {
    await page.waitForTimeout(700);
    await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
}

/** Clicks what a person would click for a hidden checkbox / radio: its <label for>, the wrapping label, or its visible parent. */
async function clickLabelOf(page: Page | Frame, box: Locator) {
    const id = await box.getAttribute("id").catch(() => null);
    const byFor = id ? page.locator(`label[for="${id.replace(/"/g, '\\"')}"]:visible`) : null;
    if (byFor && (await byFor.count())) { await byFor.first().click({ timeout: 4000 }); return; }
    const wrap = box.locator("xpath=ancestor::label[1]");
    if (await wrap.count()) { await wrap.first().click({ timeout: 4000 }); return; }
    await box.locator("xpath=..").click({ timeout: 4000 });
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * A date picker drawn on a text box: types the date in the box's own format (its placeholder; react-datepicker's MM/DD/YYYY
 * otherwise) and proves it. Where the calendar marks the chosen day ("Choose Saturday, December 26th, 2026"), that day must be the
 * intended one, so a day/month mix-up can never pass as filled.
 */
async function fillTextDate(page: Page | Frame, box: Locator, f: DetectedField, iso: string): Promise<Pick<FillResult, "ok" | "shownAs" | "note">> {
    const [y, mo, d] = iso.split("-");
    const ph = norm(f.placeholder);
    const typed = /^dd/.test(ph) ? `${d}/${mo}/${y}` : /^yyyy/.test(ph) ? iso : `${mo}/${d}/${y}`;
    await box.click({ timeout: 5000 });
    await box.press("ControlOrMeta+a");
    await box.press("Backspace");
    await box.pressSequentially(typed, { delay: 15 });
    await page.waitForTimeout(300);
    const chosen = page.locator(".react-datepicker__day--selected, .react-datepicker__day[aria-selected=true]").first();
    let calendar = "";
    if (await chosen.count()) calendar = (await chosen.getAttribute("aria-label").catch(() => "")) || "";
    // Only an open calendar takes Enter; on a bare text box it would send the whole form.
    if (calendar) await box.press("Enter").catch(() => {});
    await box.press("Escape").catch(() => {});
    await box.press("Tab").catch(() => {});
    const shown = await box.inputValue().catch(() => "");
    if (calendar) {
        const m = /(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(calendar);
        const same = m && Number(m[3]) === Number(y) && MONTHS.indexOf(m[1].toLowerCase()) + 1 === Number(mo) && Number(m[2]) === Number(d);
        if (!same) return { ok: false, shownAs: shown, note: `the calendar chose "${calendar}" instead of ${iso}` };
    }
    if (!shown) return { ok: false, shownAs: "", note: "the page did not keep the date" };
    const ok = digits(shown) === digits(typed) || norm(shown) === norm(typed);
    return { ok, shownAs: shown, note: ok ? (calendar ? "date confirmed on the calendar" : "") : `the page shows "${shown}" for ${typed}` };
}

/** Lever's location search: type the city, pick the result in the right country ("…, Karnataka, IND" for India); only a pick counts. */
async function fillLeverLocation(page: Page | Frame, input: Locator, value: string): Promise<Pick<FillResult, "ok" | "shownAs" | "note">> {
    const head = value.split(",")[0].trim();
    const tail = value.split(",").slice(1).join(",").trim();
    await input.click({ timeout: 5000 });
    await input.fill("");
    await input.pressSequentially(head.slice(0, 40), { delay: 30 });
    const items = input.locator("xpath=..").locator(".dropdown-location");
    // The results come from Lever's place service, sometimes slowly: wait (up to 15 s) for results that start with the city.
    let texts: string[] = [];
    for (let t = 0; t < 30; t++) {
        texts = (await items.allInnerTexts().catch(() => [] as string[])).map((x) => x.trim());
        if (texts.some((x) => norm(x).startsWith(norm(head)))) break;
        await page.waitForTimeout(500);
    }
    const country = /india/i.test(tail) ? /(\bind|india)\s*$/i : tail ? new RegExp(tail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
    let i = texts.findIndex((t) => norm(t).startsWith(`${norm(head)},`) && (!country || country.test(t)));
    if (i < 0 && !country) i = texts.findIndex((t) => norm(t).startsWith(norm(head)));
    if (i < 0) { await input.press("Escape").catch(() => {}); return { ok: false, shownAs: "", note: `no location result for "${value}"` }; }
    await items.nth(i).click({ timeout: 4000 });
    await page.waitForTimeout(300);
    const shown = await input.inputValue().catch(() => "");
    const picked = await input.locator("xpath=following-sibling::input[@name='selectedLocation']").inputValue().catch(() => "");
    const ok = Boolean(picked) && norm(shown) === norm(texts[i]);
    return { ok, shownAs: shown, note: ok ? `picked "${texts[i]}"` : "the location was not picked" };
}

/** Fills one answer into its field; returns what the page shows afterwards. Never clicks anything that could submit. */
export async function fillField(page: Page | Frame, f: DetectedField, a: Answer, { typing = "fill" as Typing, resumePath = "" } = {}): Promise<FillResult> {
    const base: FillResult = { key: f.key, label: f.label, kind: f.kind, required: f.required, action: a.action, value: a.value ?? "", shownAs: "", ok: false, verified: a.verified, source: a.source, category: a.category, sensitive: a.sensitive, confidence: a.confidence, note: a.reason || "" };
    if (f.honeypot || a.action === "skip" || a.action === "manual") return { ...base, ok: a.action === "skip", note: a.reason || (f.honeypot ? "bot trap: never filled" : "") };
    const el = page.locator(sel(f.key));
    // A choice answer becomes the field's own option text first ("1" → "0-1 years", "B.Tech" → "Bachelor's Degree").
    const raw = String(a.value ?? "");
    const value = ["select", "combobox", "radio", "buttons"].includes(f.kind) && f.options.length ? (matchOption(raw, f.options, f.label) ?? raw) : raw;
    try {
        if (a.action === "upload_resume" || f.kind === "file") {
            if (!resumePath) return { ...base, note: "no resume file available" };
            return { ...base, ...(await uploadAndVerify(page, f, resumePath)) };
        }
        switch (f.kind) {
            case "text": case "textarea": case "number": {
                await typeInto(el.first(), page, value, typing);
                let shown = await shownText(page, f);
                let v = sameValue(value, shown, f);
                if (!v.ok && f.inputType === "tel" && digits(value)) {          // phone masks: type the digits only
                    await typeInto(el.first(), page, digits(value).replace(/^91(?=\d{10}$)/, ""), "keys");
                    shown = await shownText(page, f); v = sameValue(value, shown, f);
                }
                if (!v.ok && typing === "fill") {                                 // a React field that ignored fill(): real keystrokes
                    await typeInto(el.first(), page, value, "keys");
                    shown = await shownText(page, f); v = sameValue(value, shown, f);
                }
                return { ...base, shownAs: shown, ok: v.ok, note: v.note || base.note };
            }
            case "date": {
                // A native date box takes only YYYY-MM-DD. dd/mm/yyyy is converted; anything else is reported, not forced.
                let iso = value.trim();
                const m = iso.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
                if (m) iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
                if (f.widget === "text-date") {
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { ...base, note: `"${value.slice(0, 40)}" is not a date` };
                    return { ...base, ...(await fillTextDate(page, el.first(), f, iso)) };
                }
                if (f.inputType === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { ...base, note: `"${value.slice(0, 40)}" is not a date` };
                await el.first().fill(iso);
                const shown = await shownText(page, f);
                const v = sameValue(iso, shown, f);
                return { ...base, shownAs: shown, ok: v.ok, note: v.note };
            }
            case "select": {
                // Only options that exist: selectOption would otherwise wait for one to appear.
                const has = await el.first().evaluate((s: Element, v: string) => Array.from((s as HTMLSelectElement).options).some((o) => o.text.replace(/\s+/g, " ").trim().toLowerCase() === v.toLowerCase() || o.value === v), value);
                if (!has) {
                    const all = await el.first().evaluate((s: Element) => Array.from((s as HTMLSelectElement).options).filter((o, i) => !(o.value === "" && i === 0)).map((o) => o.text.replace(/\s+/g, " ").trim()));
                    const alt = matchOption(value, all, f.label);
                    if (!alt) return { ...base, note: `no option "${value}"` };
                    await el.first().selectOption({ label: alt }, { timeout: 5000 });
                    const shown = await shownText(page, f);
                    return { ...base, shownAs: shown, ok: norm(shown) === norm(alt), note: norm(shown) === norm(alt) ? `"${value}" is listed as "${alt}"` : `selected "${shown}"` };
                }
                await el.first().selectOption({ label: value }, { timeout: 5000 }).catch(async () => { await el.first().selectOption(value, { timeout: 5000 }); });
                const shown = await shownText(page, f);
                return { ...base, shownAs: shown, ok: norm(shown) === norm(value), note: norm(shown) === norm(value) ? "" : `selected "${shown}"` };
            }
            case "radio": case "checkboxes": {
                // Several choices are separated by commas, but an option's own text may contain commas ("Cuba, Iran, North Korea, or Syria"):
                // match whole options inside the value first, and split only when no option matches that way.
                const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const whole = f.options.filter((o) => norm(o) && new RegExp(`(^|[,;]\\s*)${esc(norm(o))}(\\s*[,;]|$)`).test(norm(value)));
                const wanted = f.kind === "radio" ? [value] : whole.length ? whole : value.split(/\s*[,;]\s*/).filter(Boolean);
                const n = await el.count();
                const picked: string[] = [];
                for (let i = 0; i < n; i++) {
                    const box = el.nth(i);
                    const label = norm(f.options[i] ?? "");
                    if (wanted.some((w) => norm(w) === label)) { await box.check({ force: true, timeout: 4000 }).catch(async () => { if (!(await box.isChecked())) await clickLabelOf(page, box); }); picked.push(f.options[i]); }
                }
                const checked: string[] = [];
                for (let i = 0; i < n; i++) if (await el.nth(i).isChecked()) checked.push(f.options[i]);
                const ok = wanted.every((w) => checked.some((c) => norm(c) === norm(w)));
                return { ...base, shownAs: checked.join(", "), ok, note: ok ? "" : picked.length ? "the page did not keep the choice" : `no option "${value}"` };
            }
            case "checkbox": {
                const on = /^(yes|true|on|checked|i agree|agree|1)$/i.test(value);
                const set = async () => { if (on) await el.first().check({ force: true, timeout: 4000 }); else await el.first().uncheck({ force: true, timeout: 4000 }); };
                // A hidden input under a styled box: click its label (or the box around it) instead.
                await set().catch(async () => { if ((await el.first().isChecked()) !== on) await clickLabelOf(page, el.first()); });
                const now = await el.first().isChecked();
                return { ...base, shownAs: now ? "Yes" : "No", ok: now === on };
            }
            case "buttons": {
                const btn = el.first().locator("button").filter({ hasText: new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") }).first();
                await btn.click({ timeout: 4000 });
                const pressed = await btn.evaluate((b: Element) => b.getAttribute("aria-pressed") === "true" || /selected|active|isSelected|_active/i.test((b as HTMLElement).className));
                return { ...base, shownAs: pressed ? value : "", ok: pressed, note: pressed ? "" : "the button did not stay selected" };
            }
            case "combobox": {
                let picked: string | null = null;
                if (f.widget === "lever-location") return { ...base, ...(await fillLeverLocation(page, el.first(), value)) };
                if (f.widget === "datalist") {
                    await typeInto(el.first(), page, value, typing);
                } else if (f.widget === "workday-listbox") {
                    await el.first().click({ timeout: 4000 });
                    picked = await pickOption(page, value, f.label);
                    if (!picked) { await page.locator("body").press("Escape").catch(() => {}); return { ...base, note: `no option "${value}"` }; }
                } else {
                    // React-Select / Workday multiselect / ARIA combobox: open, type to filter, pick the matching option.
                    const ctl = f.widget === "react-select" ? el.first().locator("xpath=ancestor::*[contains(@class,'select__control')][1]") : el.first();
                    await ctl.click({ timeout: 4000 });
                    await el.first().pressSequentially(value.slice(0, 40), { delay: 10 });
                    if (f.widget !== "react-select") await settle(page);      // search-as-you-type lists arrive from the server
                    picked = await pickOption(page, value, f.label);
                    // Place pickers list "Bengaluru, Karnataka, India" for "Bengaluru, India": search the first part, take a match starting with it.
                    const head = value.split(",")[0].trim();
                    if (!picked && head && head !== value) {
                        await el.first().fill("").catch(() => {});
                        await el.first().pressSequentially(head.slice(0, 40), { delay: 10 });
                        await settle(page);
                        picked = await pickOption(page, head, f.label);
                    }
                    // The same answer written the way lists write it ("Bachelor" for B.Tech; "Other" for a school the list lacks).
                    for (const alt of picked ? [] : searchAlternatives(value, f.label)) {
                        await el.first().fill("").catch(() => {});
                        await el.first().pressSequentially(alt, { delay: 10 });
                        await settle(page);
                        picked = await pickOption(page, value, f.label) ?? (alt === "Other" ? await pickOption(page, "Other", f.label) : null);
                        if (picked) break;
                    }
                    if (!picked) {
                        await el.first().press("Escape").catch(() => {});
                        return { ...base, note: `no option "${value}"` };
                    }
                }
                let shown = await shownText(page, f);
                for (let t = 0; t < 8 && !shown && picked; t++) { await page.waitForTimeout(250); shown = await shownText(page, f); }   // the box fills in a moment after the pick
                // Some pickers show only part of the chosen option ("India +91" is shown as "+91").
                const want0 = norm(value.split(",")[0]);
                const partOfPicked = Boolean(picked && norm(shown) && (norm(picked).startsWith(norm(value)) || norm(picked).startsWith(want0)) && norm(picked).includes(norm(shown)));
                // A deliberate pick of the option that means the answer ("Bachelor's Degree" for "B.Tech", "Other" for an unlisted school).
                const meant = Boolean(picked && norm(shown) === norm(picked) && matchOption(value, [picked], f.label) === picked);
                const ok = norm(shown) === norm(value) || (norm(shown).includes(norm(value)) && norm(value).length > 2) || partOfPicked || meant;
                return { ...base, shownAs: shown, ok, note: ok ? "" : `the dropdown shows "${shown}"` };
            }
            default:
                return { ...base, note: `unsupported field kind ${f.kind}` };
        }
    } catch (e) {
        return { ...base, note: `could not fill: ${String((e as Error).message).split("\n")[0].slice(0, 160)}` };
    }
}

/**
 * Resume upload, verified: the file input must hold the file, and the page must show its name (or an upload confirmation) once any
 * upload spinner has finished. Returns what the page shows.
 */
export async function uploadAndVerify(page: Page | Frame, f: DetectedField, filePath: string): Promise<Pick<FillResult, "ok" | "shownAs" | "note">> {
    const el = page.locator(sel(f.key)).first();
    const name = filePath.split(/[\\/]/).pop() || "";
    await el.setInputFiles(filePath, { timeout: 10000 });
    // The site may swap the input for a file-name chip right after the upload (Greenhouse does): then there is nothing to read.
    const held = await el.evaluate((i: Element) => Array.from((i as HTMLInputElement).files || []).map((x) => x.name), undefined, { timeout: 2000 }).catch(() => [] as string[]);
    // Some sites replace the input after upload; then the page text is the proof.
    const spinner = page.locator("[aria-busy=true]:visible, [class*=uploading]:visible, [class*=spinner]:visible, [data-automation-id=loadingSpinner]:visible");
    await spinner.first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    const stem = name.replace(/\.[a-z0-9]+$/i, "");
    const isShown = async () => await page.locator(`text=${JSON.stringify(stem)}`).first().isVisible().catch(() => false)
        || await page.getByText(name, { exact: false }).first().isVisible().catch(() => false);
    const isFailed = async () => page.getByText(/(upload failed|file (is )?too large|unsupported file|invalid file type|could not upload)/i).first().isVisible().catch(() => false);
    // The upload goes to the site's storage first: give its file-name chip up to 20 s to appear.
    let shown = await isShown(), failed = await isFailed();
    const limit = held.includes(name) ? 2 : 20;      // the input already holds it: only a short wait for a name to show
    for (let t = 0; !shown && !failed && t < limit; t++) { await page.waitForTimeout(1000); shown = await isShown(); failed = await isFailed(); }
    if (failed) return { ok: false, shownAs: "", note: "the site rejected the file" };
    // The name can show while the file is still uploading (Ashby shows a spinner beside it): wait for the field to settle.
    if (shown) {
        const box = page.getByText(name, { exact: false }).first().locator("xpath=ancestor::*[4]");
        const busy = box.locator("[role=progressbar]:visible, [aria-busy=true]:visible, [class*=spinner]:visible, [class*=Spinner]:visible, [aria-label*=Loading i]:visible, [class*=uploading]:visible");
        let t = 0;
        while ((await busy.count().catch(() => 0)) && t < 30) { await page.waitForTimeout(1000); t++; }
        if (t >= 30) return { ok: false, shownAs: name, note: "the upload was still in progress after 30 s" };
    }
    if (held.includes(name) || shown) return { ok: true, shownAs: shown ? name : `input holds ${held.join(", ") || "nothing"}`, note: shown ? "file name shown on the page" : "file attached (no visible file name)" };
    return { ok: false, shownAs: "", note: "the file did not attach" };
}
