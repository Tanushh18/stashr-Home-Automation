# Jobs Autopilot — study of open-source auto-apply projects

Studied on 11–12 Dec 2026. Each repository was cloned (shallow) and its code read; the numbers come from a scan of the
source (not the README). **No code was copied into Stashr.** The licences vary (several have none, which means all rights
reserved), so Stashr only took *techniques* — written from scratch in TypeScript/Node — and credits them below.

## The repositories

| Repository | Licence | Last commit | Engine | Platforms in code | Tests | Verdict for Stashr |
|---|---|---|---|---|---|---|
| devdattatalele/auto-apply | MIT | 2026-04 | Playwright (Node) | Workday, Greenhouse, Lever, Ashby | 0 | Ideas only (Workday selectors). Creates Workday accounts and reads OTP mail: rejected |
| Reqeique/auto-apply (a later fork of the above) | MIT | 2026-08 | Playwright + LLM field map | Workday, Greenhouse, Lever, Ashby | 2 ad-hoc scripts | Ideas only: "commit React checkboxes with a real click"; skips reCAPTCHA. Its browser layer hides `navigator.webdriver` and CDP traces (bot-detection evasion): rejected |
| dyyfk/auto-apply | none | 2026-08 | Playwright | Greenhouse, Lever, Ashby | 1 suite | **Most useful.** Ashby needs real keystrokes + Tab to commit; cap/duplicate banners are failures, not success; a fence hook before submit (fail closed); EEO skipped; unknown radio groups surfaced, not guessed |
| HarshadLambate/workday-autofill | MIT | 2026-10 | Playwright | Workday (+ others) | 7 | Good Workday reference: `data-automation-id` selectors, never clicks Submit, never solves CAPTCHAs |
| abhayiitbhu/jobs-auto-apply | none | 2026-07 | Playwright | Workday, Greenhouse, Lever, Ashby, iCIMS, SmartRecruiters, Naukri | 3 | Confirmation-text checks, dry-run switch, "already applied" detection |
| geckguy/AutoApply | MIT | 2026-10 | Browser extension + Python | 12 ATSs incl. Workday, Taleo, iCIMS, Oracle | 21 | Submission "receipt" saved only with explicit user confirmation; per-site adapter registry tested with real URLs |
| muhammad-saadd/applyai | MIT | 2026-06 | Chrome extension | Workday, Greenhouse, Lever, Ashby, SmartRecruiters | 0 | Small; nothing new |
| yahyanaim/Autoapply | none | 2026-10 | Extension + Playwright | Greenhouse, Lever, Ashby | 174 | Adapter interface per ATS; large test suite. Stealth code present: not used |
| feritzcan2/AutoJob | custom (all rights reserved) | 2026-12 | Electron/Chrome | Lever, LinkedIn + job boards | 225 | Discovery from public ATS feeds, application tracker. It *removed* its CAPTCHA-solver and site accounts — the same line Stashr draws |
| madnessbrainsbl/applypilot | MIT | 2026-10 | Python Playwright + Next.js | many boards | CI | Pending-question queue answered from a dashboard (Stashr's Hub does the same). Sends CAPTCHA "challenge images" to AI providers: rejected |
| madnessbrainsbl/job-apply-assistant | none | 2026-10 | Selenium | hh.ru (Russia) | 3 | Question memory; not relevant to Indian/ATS forms |
| GodsScion/Auto_job_applier_linkedIn | MIT | 2026-09 | Selenium / undetected driver | LinkedIn Easy Apply | 12 | Not used: Stashr already has its own LinkedIn flow |
| Traverser25/NopeRi | none | 2026-11 | Python requests | Naukri private APIs | 1 | Rejected: re-creates Naukri's anti-bot tokens (`botguardSdk`, `vid_generator`) |
| HSG15/naukri-auto-pilot | none | 2026-05 | Selenium/Playwright | Naukri | 2 | Rejected for the same reason (private API + session tricks) |
| subrahmanyaba/naukri-auto-apply | none | 2026-09 | Selenium | Naukri | 0 | Tiny script; nothing reusable |

The five on your shortlist: devdattatalele and Reqeique (one project, two forks), geckguy, Traverser25 and feritzcan2.
In practice dyyfk and HarshadLambate held more of the hard-won form behaviour than the shortlist did.

## What Stashr adopted (written fresh, in `jobs-autopilot/` and `server/utils/jobs/`)

| Technique | Learned from | Where in Stashr |
|---|---|---|
| Workday: `data-automation-id` selectors, `adventureButton` → `applyManually`, footer button text decides "next" vs "submit", wait for `loadingSpinner` | HarshadLambate, devdattatalele | `src/adapters/ats.ts` WorkdayAdapter |
| React-Select dropdowns: open the menu to read options, type then click the option | Reqeique, yahyanaim | `src/form-detection/detect.ts`, `src/fill/fill.ts` |
| Ashby inputs commit only on real keystrokes (+ Tab) | dyyfk | AshbyAdapter `typing: "keys"`; covered by a test that proves plain `fill()` is not enough |
| Read every value back after filling (the DOM can lie) | dyyfk ("commit ledger") | `fillField` returns `ok` only after read-back |
| Phone masks: compare digits, retry by typing | several | `sameValue`, tel retry |
| Cap / duplicate banners are failures, never success | dyyfk | `pageChecks.ts` `already_applied`, `application_cap` |
| A fence before Submit, fail closed | dyyfk (`beforeSubmit`) | server `submitIntent` (atomic, once per application) + local checkpoint `submit_clicked` written before the click |
| Confirmation from page text / URL, else "unconfirmed" | geckguy, abhayiitbhu | runner confirmation poll → `submitted` only with evidence |
| EEO / diversity questions declined, never guessed; unknown questions go to the user | dyyfk, applypilot | `fieldAnswers.js` categories, pending questions on the Hub + Telegram |
| Bot traps and "if you are an AI…" fields left empty | yahyanaim, applypilot | `inpage.js` honeypot detection, `HONEYPOT` rule |
| Discovery from public ATS JSON feeds | dyyfk, feritzcan2 | `server/utils/jobs/sources.js` |

## What Stashr deliberately does not do

- **No CAPTCHA solving** of any kind (no solver services, no sending challenge images to AI). A visible CAPTCHA stops the run: "apply yourself".
- **No bot-detection evasion**: no stealth plugins, no hiding `navigator.webdriver`, no forged anti-bot tokens.
- **No account creation and no reading of sign-in codes from email.** A sign-in wall stops the run and asks you.
- **No private APIs** (Naukri's apply API). Only public job feeds and the normal application pages.
- **No invented answers**: anything not grounded in your profile, resume or saved answers goes to you.
