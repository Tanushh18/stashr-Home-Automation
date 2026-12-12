/*
 * The laptop worker against local test forms (fixtures/): detection, filling with proof, resume upload, multi-step navigation,
 * blockers, dry runs (never submit) and real-mode runs against a fake server (fence, approval, one click, confirmation evidence).
 * No real company site is contacted.
 */
import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { detectFields, detectWithOptions } from "../src/form-detection/detect.ts";
import { fillField, sameValue } from "../src/fill/fill.ts";
import { runApplication } from "../src/runner/runner.ts";
import { Checkpoints } from "../src/recovery/checkpoint.ts";
import { redact } from "../src/core/logger.ts";
import type { Answer, DetectedField } from "../src/core/types.ts";
import { BASE, FakeApi, RESUME, job, persona, submits } from "./helpers.ts";

// The worker's browser session uses a 15 s default for every action (src/browser/session.ts); tests use the same.
test.beforeEach(({ page }) => { page.setDefaultTimeout(15000); });

const answer = (f: DetectedField, value: string, o: Partial<Answer> = {}): Answer => ({ key: f.key, label: f.label, kind: f.kind, required: f.required, action: "fill", value, source: "profile", confidence: 1, verified: true, sensitive: false, category: "general", reason: "", ...o });
const byLabel = (fields: DetectedField[], re: RegExp) => { const f = fields.find((x) => re.test(x.label)); if (!f) throw new Error(`no field ${re}`); return f; };

test.describe("form detection", () => {
    test("labels from aria-labelledby, label[for], wrapping label, legend and placeholder; required; traps; hidden questions", async ({ page }) => {
        await page.goto(`${BASE}/generic/apply.html`);
        const f = await detectFields(page);
        const labels = f.map((x) => x.label);
        for (const l of ["Given name", "Family name", "E-mail address", "Mobile number", "City", "Are you authorised to work in India?", "Highest education", "Upload your CV"]) expect(labels).toContain(l);
        expect(byLabel(f, /^Given name$/).required).toBe(true);                    // the * sits outside the label, required attribute
        expect(byLabel(f, /^E-mail/).required).toBe(true);                         // aria-required
        expect(byLabel(f, /Portfolio/).required).toBe(false);
        expect(byLabel(f, /^City$/).options).toEqual(["Bengaluru", "Mumbai", "Pune"]);
        expect(byLabel(f, /Fax/).honeypot).toBe(true);                             // off-screen bot trap
        expect(labels).not.toContain("If no, please explain");                     // a question not shown yet is not a field
        expect(byLabel(f, /Referral code/).readOnly).toBe(true);
        expect(byLabel(f, /Legacy ID/).disabled).toBe(true);
        expect(byLabel(f, /Languages/).kind).toBe("checkboxes");
        expect(byLabel(f, /^I confirm/).kind).toBe("checkbox");
        // Detecting twice gives the same keys (the worker finds its fields again after a re-render).
        const again = await detectFields(page);
        expect(again.map((x) => x.key)).toEqual(f.map((x) => x.key));
    });
    test("custom dropdowns: React-Select options are read by opening it, then it is closed", async ({ page }) => {
        await page.goto(`${BASE}/greenhouse/apply.html`);
        const f = await detectWithOptions(page, "#application-form");
        const q = byLabel(f, /legally authorized/);
        expect([q.kind, q.widget, q.required]).toEqual(["combobox", "react-select", true]);
        expect(q.options).toEqual(["Yes", "No"]);
        await expect(page.locator("#q1-list")).toBeHidden();
        expect(byLabel(f, /website_hp/).honeypot).toBe(true);
    });
    test("Workday-style: listbox options, data-automation-id fields and the beecatcher trap", async ({ page }) => {
        await page.goto(`${BASE}/workday/apply.html`);
        const f = await detectWithOptions(page, "[data-automation-id=applyFlowPage]");
        expect(byLabel(f, /How Did You Hear/).options).toEqual(["LinkedIn", "Company Website", "Referral"]);
        expect(f.find((x) => x.honeypot)?.label).toBe("beecatcher");
        expect(f.some((x) => /Resume/.test(x.label))).toBe(false);                 // on a later (hidden) step
    });
});

test.describe("fill and verify", () => {
    test("phone masks, truncation, select, radio, checkboxes, checkbox, date, number — each read back", async ({ page }) => {
        await page.goto(`${BASE}/generic/apply.html`);
        const f = await detectFields(page);
        const phone = await fillField(page, byLabel(f, /Mobile/), answer(byLabel(f, /Mobile/), "+91 90000 12345"));
        expect(phone.ok).toBe(true);
        expect(phone.shownAs).toBe("90000 12345");
        const long = "A".repeat(60);
        const note = await fillField(page, byLabel(f, /Short note/), answer(byLabel(f, /Short note/), long));
        expect(note.ok).toBe(false);
        expect(note.note).toMatch(/truncated to 40/);
        expect((await fillField(page, byLabel(f, /Highest education/), answer(byLabel(f, /Highest education/), "Bachelor's degree"))).ok).toBe(true);
        expect((await fillField(page, byLabel(f, /authorised/), answer(byLabel(f, /authorised/), "Yes"))).ok).toBe(true);
        const langs = await fillField(page, byLabel(f, /Languages/), answer(byLabel(f, /Languages/), "Python, Go"));
        expect([langs.ok, langs.shownAs]).toEqual([true, "Python, Go"]);
        await page.evaluate(() => { const l = document.querySelector("label input[value=go]")!.parentElement!; l.lastChild!.textContent = " Go, Rust, or Zig"; });
        const g2 = await detectFields(page);
        const comma = await fillField(page, byLabel(g2, /Languages/), answer(byLabel(g2, /Languages/), "Go, Rust, or Zig"));
        expect([comma.ok, comma.shownAs]).toEqual([true, "Python, Go, Rust, or Zig"]);   // one option with commas in its text (Python stays ticked)
        expect((await fillField(page, byLabel(f, /^I confirm/), answer(byLabel(f, /^I confirm/), "Yes"))).ok).toBe(true);
        expect((await fillField(page, byLabel(f, /start date/), answer(byLabel(f, /start date/), "2027-01-15"))).ok).toBe(true);
        expect((await fillField(page, byLabel(f, /Years of/), answer(byLabel(f, /Years of/), "1"))).ok).toBe(true);
        const dmy = await fillField(page, byLabel(f, /start date/), answer(byLabel(f, /start date/), "20/01/2027"));
        expect([dmy.ok, dmy.shownAs]).toEqual([true, "2027-01-20"]);
        const words = await fillField(page, byLabel(f, /start date/), answer(byLabel(f, /start date/), "30"));
        expect(words.ok).toBe(false);
        expect(words.note).toMatch(/not a date/);
        const bad = await fillField(page, byLabel(f, /Highest education/), answer(byLabel(f, /Highest education/), "PhD"));
        expect(bad.ok).toBe(false);
    });
    test("a place search that lists 'Bengaluru, Karnataka, India', and a checkbox hidden under a styled label", async ({ page }) => {
        await page.goto(`${BASE}/generic/widgets.html`);
        const f = await detectFields(page);
        const loc = await fillField(page, byLabel(f, /^Location$/), answer(byLabel(f, /^Location$/), "Bengaluru, India"));
        expect([loc.ok, loc.shownAs]).toEqual([true, "Bengaluru, Karnataka, India"]);
        const anchor = byLabel(f, /Anchor Days/);
        expect(anchor.kind).toBe("checkbox");
        expect((await fillField(page, anchor, answer(anchor, "Yes"))).ok).toBe(true);
        await expect(page.locator("#anchor")).toBeChecked();
        // "Select all that apply" boxes that each carry their own name are ONE question, not three yes/no boxes.
        const hear = f.filter((x) => /LinkedIn|Glassdoor|hear about/i.test(x.label));
        expect(hear.map((x) => [x.kind, x.label, x.options.length])).toEqual([["checkboxes", "How did you hear about this opportunity? (select all that apply)", 3]]);
        const r = await fillField(page, hear[0], answer(hear[0], "Glassdoor"));
        expect([r.ok, r.shownAs]).toEqual([true, "Glassdoor"]);
    });
    test("value comparison rules", () => {
        expect(sameValue("+91 90000 12345", "90000 12345", { inputType: "tel", kind: "text" }).ok).toBe(true);
        expect(sameValue("hello world", "hello", { inputType: "text", kind: "text" }).note).toMatch(/truncated/);
        expect(sameValue("Pune", "", { inputType: "text", kind: "text" }).ok).toBe(false);
    });
    test("Ashby-style React fields commit only on real keystrokes: plain fill() is not enough", async ({ page }) => {
        await page.goto(`${BASE}/ashby/apply.html`);
        const f = await detectFields(page);
        await fillField(page, byLabel(f, /^Name$/), answer(byLabel(f, /^Name$/), "Testa Candidate"), { typing: "fill" });
        await fillField(page, byLabel(f, /^Email$/), answer(byLabel(f, /^Email$/), "testa.candidate@example.com"), { typing: "fill" });
        await fillField(page, byLabel(f, /^Resume$/), answer(byLabel(f, /^Resume$/), "", { action: "upload_resume" }), { resumePath: RESUME });
        await fillField(page, byLabel(f, /Bengaluru office/), answer(byLabel(f, /Bengaluru office/), "Yes"));
        await page.getByRole("button", { name: "Submit Application" }).click();
        await expect(page.getByText("This field is required").first()).toBeVisible();      // the site did not take the values
        await page.goto(`${BASE}/ashby/apply.html`);
        const g = await detectFields(page);
        for (const [re, v] of [[/^Name$/, "Testa Candidate"], [/^Email$/, "testa.candidate@example.com"]] as [RegExp, string][]) await fillField(page, byLabel(g, re), answer(byLabel(g, re), v), { typing: "keys" });
        expect((await fillField(page, byLabel(g, /^Resume$/), answer(byLabel(g, /^Resume$/), "", { action: "upload_resume" }), { resumePath: RESUME })).ok).toBe(true);
        await expect(page.locator("[role=progressbar]")).toHaveCount(0);          // verified only once the upload had finished
        expect((await fillField(page, byLabel(g, /Bengaluru office/), answer(byLabel(g, /Bengaluru office/), "Yes"))).ok).toBe(true);
        await page.getByRole("button", { name: "Submit Application" }).click();
        await expect(page.getByText("Thanks for applying!")).toBeVisible();
    });
    test("resume upload is verified by the file name the page shows", async ({ page }) => {
        await page.goto(`${BASE}/greenhouse/apply.html`);
        const f = await detectFields(page);
        const r = await fillField(page, byLabel(f, /Resume/), answer(byLabel(f, /Resume/), "", { action: "upload_resume" }), { resumePath: RESUME });
        expect(r.ok).toBe(true);
        expect(r.note).toMatch(/shown on the page/);
        await expect(page.locator(".file-name")).toHaveText("Test_Candidate_Resume.pdf");
    });
});

test.describe("dry runs (never submit)", () => {
    for (const [name, url, adapter] of [["Greenhouse", "/greenhouse/apply.html", "greenhouse"], ["Lever", "/lever/apply.html", "lever"], ["Ashby", "/ashby/apply.html", "ashby"], ["generic", "/generic/apply.html", "generic"]] as const) {
        test(`${name}: every field handled, resume verified, Submit located but not clicked`, async ({ page }, info) => {
            const r = await runApplication(page, { mode: "dry", url: BASE + url, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
            expect(r.adapter).toBe(adapter);
            expect(r.outcome).toBe("dry_run_complete");
            expect(r.resumeUploaded).toBe(true);
            expect(await submits(page)).toBe(0);
            expect(r.notes.join(" ")).toMatch(/NOT clicked/);
            const failed = r.steps.flatMap((s) => s.results).filter((x) => !x.ok && x.action === "fill");
            expect(failed, JSON.stringify(failed)).toEqual([]);
            expect(fs.existsSync(info.outputPath("run", "report.json"))).toBe(true);
        });
    }
    test("Greenhouse: traps untouched, self-identification declined, and the filled form passes the site's own validation", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: `${BASE}/greenhouse/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(r.outcome).toBe("dry_run_complete");
        await expect(page.locator("#ai_q")).toHaveValue("");
        await expect(page.locator("#website_hp")).toHaveValue("");
        await expect(page.locator("#gender")).toHaveValue("Decline To Self Identify");
        await expect(page.locator(".select__single-value")).toHaveText("Yes");
        await page.locator("#submit_app").click();                                   // the TEST clicks, to prove the fill was accepted
        await expect(page).toHaveURL(/confirmation\.html$/);
    });
    test("Workday-style multi-step: walks every step to Review and stops before Submit", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: `${BASE}/workday/job.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(r.adapter).toBe("workday");
        expect(r.steps.map((s) => s.name)).toEqual(["My Information", "My Experience", "Application Questions", "Voluntary Disclosures", "Review"]);
        expect(r.outcome).toBe("dry_run_complete");
        expect(r.resumeUploaded).toBe(true);
        expect(await page.locator("[data-automation-id=pageFooterNextButton]").innerText()).toBe("Submit");
        expect(await submits(page)).toBe(0);
    });
});

test.describe("patterns found on 58 live forms", () => {
    test("location search, calendar date box, placeholder option, degree / school / years lists, a Yes/No list, an application-limit note", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: BASE + "/generic/live-patterns.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        const fields = r.steps[0].fields;
        const res = (re: RegExp) => r.steps[0].results.find((x) => re.test(x.label))!;
        // the policy note is a warning, never "limit reached"
        expect(r.blockers.map((b) => b.kind)).toContain("application_policy");
        expect(r.blockers.map((b) => b.kind)).not.toContain("application_cap");
        // Lever location: the label is the visible words only; the Indian result is picked (not the first "Bengaluru")
        expect(fields.map((f) => f.label)).toContain("Current location");
        expect(res(/Current location/).ok).toBe(true);
        await expect(page.locator("#location-input")).toHaveValue("Bengaluru, Bengaluru Urban, Karnataka, IND");
        await expect(page.locator("#selected-location")).not.toHaveValue("");
        // the calendar date box: typed as MM/DD/YYYY and confirmed on the calendar (no day/month mix-up)
        expect([res(/start a new role/).ok, res(/start a new role/).note]).toEqual([true, "date confirmed on the calendar"]);
        await expect(page.locator("#start")).toHaveValue("01/15/2027");
        // the empty "Click Here…" first option is not an option; an unlisted school becomes "Other - School Not Listed"
        expect(fields.find((f) => /university/.test(f.label))!.options).toEqual(["Aalborg University", "Aalto University", "Other - School Not Listed"]);
        await expect(page.locator("#uni")).toHaveValue("Other - School Not Listed");
        // "B.Tech" is "Bachelor's Degree"; 1 year is "0-1 years"
        expect(res(/^Degree/).shownAs).toBe("Bachelor's Degree");
        expect(res(/years of experience/).shownAs).toBe("0-1 years");
        // a Yes / No list is never given an email address
        expect(res(/email me/).value).not.toContain("@");
        expect(r.outcome).toBe("dry_run_complete");
        expect(await submits(page)).toBe(0);
    });
    test("a CAPTCHA that appears seconds after the page loads stops the run (not 'no form')", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: BASE + "/generic/late-captcha.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(r.outcome).toBe("blocked:captcha");
    });
});

test.describe("sign-in walls: never typed into, never continued", () => {
    test("a sign-in page that appears after Next stops the run: the email box is left empty and Continue is never clicked", async ({ page }, info) => {
        const api = new FakeApi();
        const r = await runApplication(page, { mode: "assisted", url: BASE + "/login/step2-signin.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "b".repeat(24) });
        expect(r.outcome).toBe("blocked:login_required");
        expect(r.steps.map((s) => s.name)).toEqual(["My Information", ""]);            // step 1 filled, then stopped at the wall
        await expect(page.locator("#u")).toHaveValue("");
        expect(await page.evaluate(() => sessionStorage.getItem("sja-login-continue"))).toBeNull();
        expect(api.called("submitIntent")).toHaveLength(0);
    });
    test("email-first sign-in: nothing typed, Continue not clicked", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: BASE + "/login/email-first.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(r.outcome).toBe("blocked:login_required");
        await expect(page.locator("#email")).toHaveValue("");
        expect(await page.evaluate(() => sessionStorage.getItem("sja-login-continue"))).toBeNull();
    });
    test("a real form with 'Apply with LinkedIn' and header Sign in / Sign up links is NOT a sign-in wall", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: BASE + "/login/form-with-signin-links.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(r.outcome).toBe("dry_run_complete");
        expect(r.blockers.map((b) => b.kind)).not.toContain("login_required");
        await expect(page.locator("#n")).toHaveValue("Testa Candidate");
    });
    test("an Apply link that opens a new tab is followed in the same tab", async ({ page }, info) => {
        const r = await runApplication(page, { mode: "dry", url: BASE + "/login/popup-job.html", job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
        expect(page.url()).toContain("/generic/apply.html");
        expect(r.outcome).toBe("dry_run_complete");
        expect(page.context().pages()).toHaveLength(1);
    });
});

test.describe("blockers stop the run (nothing is bypassed)", () => {
    for (const [url, kind] of [["/lever/apply.html?captcha=1", "captcha"], ["/generic/captcha.html", "captcha"], ["/workday/job.html?signin=1", "login_required"], ["/generic/closed.html", "closed"], ["/generic/duplicate.html", "already_applied"], ["/generic/bot-blocked.html", "access_denied"], ["/generic/bot-blocked-frame.html", "access_denied"], ["/generic/missing-page.html", "error_page"],
        ["/login/email-first.html", "login_required"], ["/login/oauth-only.html", "login_required"], ["/login/modal.html", "login_required"],
        ["/login/session-expired.html", "login_required"], ["/login/create-account.html", "login_required"], ["/login/mfa.html", "mfa"],
        ["/login/otp.html", "email_code"]] as const) {
        test(`${url} → ${kind}`, async ({ page }, info) => {
            const api = new FakeApi();
            const r = await runApplication(page, { mode: "assisted", url: BASE + url, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "a".repeat(24) });
            expect(r.outcome).toBe(`blocked:${kind}`);
            expect(api.called("fail")[0].args[1]).toBe(kind);
            expect(api.called("submitIntent")).toHaveLength(0);
        });
    }
});

test("an invisible reCAPTCHA badge is a warning, not a CAPTCHA wall", async ({ page }, info) => {
    const r = await runApplication(page, { mode: "dry", url: `${BASE}/generic/invisible-captcha.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run") });
    expect(r.outcome).toBe("dry_run_complete");
    expect(r.blockers.map((b) => b.kind)).toEqual(["captcha_invisible"]);
});

test.describe("real runs against a fake server", () => {
    test("auto: fence granted once → one click → confirmation evidence", async ({ page }, info) => {
        const api = new FakeApi({ review: { action: "submit", auto: true } });
        const r = await runApplication(page, { mode: "auto", url: `${BASE}/generic/apply.html`, job, answerer: persona(), resumePath: RESUME, resumeSha: "abc", runDir: info.outputPath("run"), api: api.asApi(), applicationId: "b".repeat(24), checkpoints: new Checkpoints(info.outputPath("cp")) });
        expect(r.outcome).toBe("submitted");
        expect(await submits(page)).toBe(1);
        expect(r.evidence?.applicationId).toBe("APP-20261212");
        const [, ev, confirmed] = api.called("submitted")[0].args as [string, { text: string; screenshot: string }, boolean];
        expect(confirmed).toBe(true);
        expect(ev.text).toMatch(/Thank you for applying/);
        expect(fs.existsSync(ev.screenshot)).toBe(true);
        const review = api.called("review")[0].args[1] as { fields: { action: string }[]; resumeUploaded: boolean };
        expect(review.resumeUploaded).toBe(true);
        expect(review.fields.some((x) => x.action === "upload_resume")).toBe(true);
    });
    test("Workday-style auto run submits on the review step and sees 'Application Submitted'", async ({ page }, info) => {
        const api = new FakeApi();
        const r = await runApplication(page, { mode: "auto", url: `${BASE}/workday/job.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "c".repeat(24) });
        expect(r.outcome).toBe("submitted");
        expect(api.called("progress")).toHaveLength(5);
        expect(await submits(page)).toBe(1);
    });
    test("assisted: waits for your approval of exactly this form, then submits", async ({ page }, info) => {
        const api = new FakeApi({ review: { action: "wait_approval", auto: false }, approveAfterPolls: 2 });
        const r = await runApplication(page, { mode: "assisted", url: `${BASE}/lever/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "d".repeat(24), approvalPollMs: 50 });
        expect(r.outcome).toBe("submitted");
        expect(api.polls).toBe(2);
        expect(api.called("submitIntent")[0].args[2]).toBe(false);
        await expect(page).toHaveURL(/thanks\.html$/);
    });
    test("assisted, not approved in time: the form is closed unsubmitted", async ({ page }, info) => {
        const api = new FakeApi({ review: { action: "wait_approval", auto: false } });
        const r = await runApplication(page, { mode: "assisted", url: `${BASE}/lever/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "e".repeat(24), approvalPollMs: 50, approvalWaitMin: 0.004 });
        expect(r.outcome).toBe("awaiting_approval");
        expect(await submits(page)).toBe(0);
        expect(api.called("submitIntent")).toHaveLength(0);
    });
    test("the fence says no → Submit is never clicked", async ({ page }, info) => {
        const api = new FakeApi({ refuseFence: true });
        const r = await runApplication(page, { mode: "auto", url: `${BASE}/generic/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "f".repeat(24) });
        expect(r.outcome).toMatch(/^fence_refused/);
        expect(await submits(page)).toBe(0);
    });
    test("questions only you can answer → needs_input, no click", async ({ page }, info) => {
        const api = new FakeApi({ review: { action: "needs_input" } });
        const r = await runApplication(page, { mode: "assisted", url: `${BASE}/generic/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "1".repeat(24) });
        expect(r.outcome).toBe("needs_input");
        expect(await submits(page)).toBe(0);
    });
    test("an error after Submit is reported as not confirmed (never as success)", async ({ page }, info) => {
        const api = new FakeApi();
        const r = await runApplication(page, { mode: "auto", url: `${BASE}/generic/error-on-submit.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: "2".repeat(24) });
        expect(r.outcome).toBe("submission_unconfirmed");
        expect(r.submitted).toBe(false);
        expect(api.called("fail")[0].args[1]).toBe("rejected_on_submit");
        expect(await submits(page)).toBe(1);
    });
    test("after a crash, Submit is never clicked a second time (checkpoint)", async ({ page }, info) => {
        const cps = new Checkpoints(info.outputPath("cp"));
        const id = "3".repeat(24);
        cps.write(id, "intent_granted"); cps.write(id, "submit_clicked");             // the previous run died right after clicking
        const api = new FakeApi();
        const r = await runApplication(page, { mode: "auto", url: `${BASE}/generic/apply.html`, job, answerer: persona(), resumePath: RESUME, runDir: info.outputPath("run"), api: api.asApi(), applicationId: id, checkpoints: cps });
        expect(r.outcome).toBe("submission_unconfirmed");
        expect(api.called("fail")[0].args[1]).toBe("already_clicked");
        expect(api.called("submitIntent")).toHaveLength(0);
    });
});

test("logs never show tokens, emails or phone numbers", () => {
    const s = redact(`token=abc123secret Bearer eyJhbGciOi.x.y mac_${"a".repeat(48)} gsk_ABCDEFGH12345678 mail testa@example.com phone +91 90000 12345 year 2026`);
    expect(s).not.toMatch(/abc123secret|eyJhbGci|aaaaaaaa|ABCDEFGH|testa@example|90000 12345/);
    expect(s).toMatch(/2026/);
});
