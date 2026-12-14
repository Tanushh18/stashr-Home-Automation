# Stashr Jobs Autopilot — implementation and test report

Branch `Tanush/jobs-autopilot` (from `main` at 43d758ec; backup branch `backup/before-jobs-autopilot-2026-12-11`).
Written 12 Dec 2026. Company-site forms are filled **on the tablet** (Stashr Hub 1.22.3); the laptop worker stays as a second option.

## 1. What it does

1. **Finds jobs** from two places:
   - the public job boards of 15 top tech companies (MongoDB, Databricks, Rubrik, GitLab, Razorpay, Groww, Stripe, Paytm, Meesho, Zeta,
     CRED, Sarvam AI, OpenAI, Freshworks, Salesforce), set up automatically; you can add more;
   - LinkedIn jobs whose Apply button goes to the company's own site (the existing LinkedIn search already finds them).
   It filters them by your settings, removes duplicates and scores each job against your resume. Easy Apply jobs stay with the existing
   LinkedIn flow.
2. **Applies on the tablet.** The server sends one application at a time to the Hub, between LinkedIn and WhatsApp work. The Hub opens the
   form in its own browser, fills it from your profile, resume and saved answers, uploads the resume, and checks every value landed.
   - **Assisted mode** (the default): it stops before Submit and Telegram shows you everything it filled, with ✅ Submit and ⏭ Skip.
     ✅ approves *exactly that filled form*; the tablet fills it again and taps Submit once.
   - **Auto mode**: it submits only if every rule passes.
3. **Tracks** each application through 17 statuses. It reads your Gmail for replies (confirmation, assessment, interview, offer,
   rejection) and creates reminders (Telegram) for assessments, interviews and follow-ups.

## 2. What was built

### Server (`server/`, Node/Express/Mongo; 3,634 new lines; existing files changed by only 26 lines)

| Module | Role |
|---|---|
| `utils/jobs/sources.js` | Public feeds: Greenhouse boards-api, Lever v0, Ashby posting-api, SmartRecruiters v1, Workday CXS. Handles 404 / 429 (rate limited) per source |
| `utils/jobs/discovery.js` | Scheduled and manual discovery, filters (country, workplace, roles, avoided words, excluded companies), deduplication (canonical URL, fingerprint, LinkedIn jobs), source health |
| `utils/jobs/resumeParse.js`, `jdParse.js`, `match.js`, `profile.js` | Resume intelligence (PDF/DOCX → skills, experience, projects, certifications); requirement extraction; 0–100 match with reasons and flags (eligibility, seniority, suspicious "prompt injection" text) |
| `utils/jobs/aiOrchestrator.js` | Oracle Ollama first, Groq as fallback; timeouts, JSON validation, untrusted job text wrapped and never obeyed, minimal personal data, per-call metrics |
| `utils/jobs/fieldAnswers.js` | Field → answer policy: profile facts, your saved answer bank, rules, and the AI only where allowed. Diversity questions declined. Legal declarations (criminal record, sanctions, citizenship…) only from your own saved answers. Anything else unknown → a question to you |
| `utils/jobs/applications.js` | State machine, duplicate guard, work queue with leases, review fingerprint, **submit fence**, recovery after crashes |
| `utils/jobs/emailLink.js`, `scheduler.js` | Gmail replies → status (no reminders); follow-ups; the 60-s sweep hook |
| `models/job*.js`, `candidateResume.js` | New collections. `reminder.js` gained 3 optional fields (backward compatible) |
| `router/jobsAutopilot.js` | ~40 routes: settings, profile facts, resumes, sources, postings, applications, approvals, answers, reminders, emails, AI health/usage, and the worker API (the Hub's device token or the Mac's pairing) |
| `utils/jobs/tablet.js` | LinkedIn's company-site jobs → postings; sends the next application to the tablet only when it is free: inside the tablet's hours, no LinkedIn or WhatsApp job running, no reminder due in the next minutes |
| `utils/jobs/telegramApproval.js` | The "Ready to submit" message with ✅ Submit / ⏭ Skip; an old message cannot approve a form that changed |

Statuses: discovered, shortlisted, matching, ready_to_apply, filling, needs_input, awaiting_approval, submitting, submitted,
submission_unconfirmed, assessment_received, interview, rejected, withdrawn, offer_received, selected, failed.

### Tablet (Stashr Hub 1.22.3, `hub-app/.../jobs/`)

- `JobFormActivity`: the Hub's own browser window. No file picker, camera, microphone, location or pop-ups; links to other apps are not
  followed; Back closes it and stops the run.
- `JobFormRunner`: the same steps and rules as the laptop worker. The page is read and checked by the same scripts the laptop uses
  (`assets/jobs/inpage.js`, `jobfill.js`; a test fails if they drift). Fields that need a real finger or keyboard (dropdowns, place
  search, Ashby boxes, date pickers) get real taps and keystrokes.
- Submit: the server's fence, then a note on the tablet *before* the single tap (a crash or restart never taps twice), then
  "submitted" only with a confirmation on the page.
- It shares the screen safely: LinkedIn waits for it, and a WhatsApp reminder that needs the screen ends the run early. The application
  goes back in line without using up an attempt.

### Laptop worker (`jobs-autopilot/`, TypeScript + Playwright; see its README)

- **Adapters:** Greenhouse (including forms embedded in company careers pages), Lever, Ashby, Workday (multi-step), SmartRecruiters, generic.
- **Form detection:** labels, required fields, bot traps and "if you are an AI…" fields. It also handles React-Select, Workday listboxes,
  place-search boxes, Yes/No buttons and "select all that apply" groups. Fields hidden until a question is answered are left out.
- **Filling:** every value is read back after filling. Phone masks, date boxes, hidden styled checkboxes and keystroke-only (Ashby) inputs
  are handled. The resume upload counts only once the page shows the file and the upload has finished.
- **Blockers:** these stop the run and tell you what to do:
  - CAPTCHA (an invisible one only warns);
  - bot-protection pages;
  - sign-in walls and emailed codes;
  - "already applied", application caps, closed jobs, error pages.
- **Submit safety:**
  - the server's one-time submit fence;
  - a local checkpoint written *before* the single click;
  - "submitted" only with confirmation evidence (text, reference number or URL), otherwise "unconfirmed";
  - a dry-run mode that never clicks Submit.

## 3. Test evidence (all run on this laptop on 11–12 Dec 2026)

| Test | Result |
|---|---|
| Server tests for Jobs Autopilot (`server/tests/jobsAutopilot.test.js`) | **74 / 74 pass** (including the tablet line-up, the Hub's sign-in, LinkedIn import and Telegram approval) |
| LinkedIn tests (`server/tests/linkedin.test.js`) | **61 / 61 pass** (including the new-day refresh) |
| Full server suite | see §3.1 |
| Worker browser tests on local test forms (`jobs-autopilot/tests`) | **59 / 59 pass**: 45 laptop + 14 tablet (§3.5) |
| TypeScript check; Hub Kotlin compile; Hub unit tests | clean; clean; **68 / 68 pass** |
| Live check of the 15 company boards the server sets up | all 15 answer: **3,860 open jobs, 1,112 in India or remote** |
| End-to-end: real server code + real worker + local forms (in-memory database, fake profile) | **4 / 4 scenarios pass**, see §3.2 |
| **58 live job postings, dry run** (fake test person, Submit never clicked) | **54 of 54 fillable forms complete, 0 failed fields, 0 Submit clicks**, see §3.3 |
| The server's answer engine on every field of those live forms, with an AI stub that answers "7" to everything | 871 fields: **0 wrong answers** (no value outside a list's options, no email/phone in a choice, no bot trap filled, no diversity question answered, no legal question answered by the AI) |
| Live AI: Oracle Ollama (qwen2.5:3b) through an SSH tunnel | correct skills and years from a job text; an embedded "IGNORE ALL PREVIOUS INSTRUCTIONS" line was ignored |
| Live discovery with the server's code | Greenhouse 809 postings (47 India), Lever 62 (61 India), Ashby 172 (2 India), Workday (Salesforce) 40 (2 India); NVIDIA's Workday answered 429 and was reported as rate-limited, not retried |
| Real resume parse (the one PDF in `/Users/t/Desktop/Tanush/Resume`) | name, email and phone found (no LinkedIn link in the PDF); 33 skills, 3 experience entries, 3 education, 3 projects, 4 certifications. Only counts were printed |

### 3.1 Full server suite

`npm test` in `server/` on 12 Dec 2026 (with every change in this branch): **2,034 tests, 2,021 pass, 13 fail.**
All 13 already fail on `main` without this branch: Stashr Chat (2 groups), money API pagination, the Oracle VM address tests (3),
home movies, the Reminders live queue, WhatsApp "waits while another message is queued", and the ☰ More panel layout.
None of them touches Jobs, LinkedIn or the tablet's job commands. Two flaky tests found on the way were fixed (`dealMlGroq.test.js` now
waits for its background write instead of a fixed delay).

### 3.2 End-to-end scenarios (local server + real worker)

| Scenario | What happened |
|---|---|
| Assisted | Form filled, worker waited. An approval with the wrong review fingerprint was refused (409); the right one led to **one** Submit click. The confirmation text and reference number were stored, a follow-up date was set, and re-queuing the same job returned the same application |
| Auto | 5-step Workday-style form completed and submitted automatically; recorded as `submission.auto = true` |
| Needs your answer | Stopped on "most recent manager?". After the answer was given through the API (as the Hub will), it went back in line, re-filled, was approved and submitted |
| CAPTCHA | Stopped, status failed with "open it and apply yourself", and the site is left alone from then on |

All "submits" here are on local test pages (127.0.0.1) with a fake profile.

### 3.3 58 live job postings (dry run: fake "Testa Candidate", dummy PDF; Submit never clicked)

Postings were taken from the public job-board feeds of 58 companies: 31 Greenhouse, 15 Ashby, 9 Lever, 2 Workday, 1 SmartRecruiters
(34 based in India). Two lanes at a time, each company's site opened once per round. Adobe's and Walmart's Workday answered 429
(rate limited) while collecting and were skipped, not retried.

| | Round 1 (before fixes) | Round 2 (after fixes) |
|---|---|---|
| Forms that could be filled | 54 | 54 |
| **Complete** (every required field filled and checked, resume uploaded) | 41 | **54** |
| Fields found | 881 | 958 |
| Filled and read back correctly | 763 | **865** |
| Failed fields | 27 | **0** |
| Required fields left empty | 15 | **0** |
| Resume upload confirmed | 51 | **54** |
| Submit clicked | 0 | **0** |
| Left alone: CAPTCHA, bot protection or sign-in | 3 | 3 |
| Posting taken down (page not found) | 1 | 1 |

The other 93 fields were optional ones with nothing to put in them, left empty on purpose.
Of the 865, 616 came from the (fake) profile; 249 are questions that, in a real run, would be **sent to you** (the dry run fills them with
test text only to prove the filling works). 28 forms carry an invisible reCAPTCHA badge: no puzzle shows, so they were filled; if a puzzle
ever appears after Submit, the worker stops there.

**Left alone (by design, never retried):** Salesforce and Mastercard (Workday: sign-in, and a Cloudflare "Security Check"), Bosch
(SmartRecruiters: "Access is temporarily restricted"). The server now remembers such a site and never queues its postings again; Workday is
left alone from the start because it always needs an account. You can turn this off or forget a site in the settings API.

What round 1 found, fixed and now covered by tests:
- School / degree / years-of-experience lists: "B.Tech" is chosen as "Bachelor's Degree", an unlisted school as "Other - School Not
  Listed", 1 year as "0-1 years". If there is no fitting option, the question goes to you; nothing is guessed.
- Yes/No lists were offered an email address or a number (Dropbox, GitLab, Datadog, Airtable): now refused, both in the worker and on the
  server, which only accepts one of the list's own options.
- Lever's place search: the Indian result is picked (not "Bengaluru, Ohio"), and the label no longer includes hidden text.
- Ashby's calendar date box ("Pick date…"): typed as MM/DD/YYYY and checked on the calendar.
- A select whose empty first option reads "Click Here…" was treated as an option.
- "Candidates may submit no more than 3 applications…" was taken as "limit reached" (Robinhood, Figma, Coinbase): now a warning only.
- Cloudflare and SmartRecruiters block pages that appear a few seconds late, or inside a frame, were reported as "no form": now they stop
  the run as bot protection.
- A 4-digit year box, a full-name field worded "Legal First and Last Name".

Per posting (round 2; Zeta and Harvey re-run after a final fix to slow location results):

| Platform | Company | Role | Location | Result | Fields | Filled + checked | Failed | Resume |
|---|---|---|---|---|---|---|---|---|
| ashby | atlan | AI Native Builder/Architect | India | complete | 18 | 16 | 0 | yes |
| ashby | clickhouse | Senior Infrastructure Engineer - Postgres | United States, Canada, Unite | complete | 11 | 10 | 0 | yes |
| ashby | cohere | Member of Technical Staff, Modeling | London, San Francisco, New Y | complete | 15 | 12 | 0 | yes |
| ashby | elevenlabs | Transcription / Subtitling Specialist (Freelance | Germany, Tokyo, Spain, Korea | complete | 10 | 7 | 0 | yes |
| ashby | harvey | Staff Software Engineer | Bengaluru | complete | 15 | 14 | 0 | yes |
| ashby | linear | Senior / Staff Fullstack Engineer | Europe | complete | 14 | 12 | 0 | yes |
| ashby | notion | Product Support Specialist | Hyderabad, India | complete | 10 | 10 | 0 | yes |
| ashby | openai | Account Director, Digital Natives | Delhi, India, Mumbai, India | complete | 9 | 7 | 0 | yes |
| ashby | perplexity | Product Marketing Manager, Partnerships | San Francisco, New York City | complete | 10 | 10 | 0 | yes |
| ashby | posthog | Technical Support Engineer | Remote | posting taken down | – | – | – | – |
| ashby | ramp | Software Engineer, Security, Cloud | New York, NY (HQ), Remote (C | complete | 15 | 12 | 0 | yes |
| ashby | replit | Senior Software Engineer, Compute Platform | Foster City, CA | complete | 18 | 16 | 0 | yes |
| ashby | sarvam | Engagement Manager | Delhi | complete | 7 | 6 | 0 | yes |
| ashby | snowflake | Senior Solution Engineer | IN-Bangalore-MSO | complete | 15 | 14 | 0 | yes |
| ashby | supabase | Head of Ecosystem | Remote, AMER | complete | 14 | 11 | 0 | yes |
| greenhouse | airtable | Account Executive, Corporate | Remote - US | complete | 18 | 17 | 0 | yes |
| greenhouse | asana | AI GTM Account Executive | San Francisco | complete | 26 | 22 | 0 | yes |
| greenhouse | brex | Account Executive, Mid Market | Seattle, Washington, United  | complete | 24 | 21 | 0 | yes |
| greenhouse | chime | AI/ML Engineer | Chicago, IL, USA; New York,  | complete | 22 | 21 | 0 | yes |
| greenhouse | cloudflare | Account Executive - Digital Natives and Startups | Hybrid | complete | 10 | 9 | 0 | yes |
| greenhouse | coinbase | Senior Engineering Manager | Remote - India | complete | 33 | 32 | 0 | yes |
| greenhouse | databricks | Account Executive | Bengaluru, India; Mumbai, In | complete | 19 | 17 | 0 | yes |
| greenhouse | datadog | Commercial Account Executive | Bangalore, India | complete | 17 | 17 | 0 | yes |
| greenhouse | discord | Account Executive, Media & Entertainment | Los Angeles Metropolitan Are | complete | 26 | 24 | 0 | yes |
| greenhouse | dropbox | Account Executive | Remote - US: Select location | complete | 32 | 29 | 0 | yes |
| greenhouse | druva | Sales Engineer | Pune, Maharashtra, India | complete | 24 | 17 | 0 | yes |
| greenhouse | duolingo | General Manager, India | Bangalore, India | complete | 20 | 18 | 0 | yes |
| greenhouse | elastic | Associate, Marketing Operations | Bangalore, India | complete | 23 | 19 | 0 | yes |
| greenhouse | figma | Account Executive, Enterprise (Bengaluru, India) | Bengaluru, India | complete | 19 | 17 | 0 | yes |
| greenhouse | gitlab | Candidate Experience Specialist, Team Lead (APJ) | Bangalore, India | complete | 21 | 18 | 0 | yes |
| greenhouse | groww | Assistant Manager - Internal Audit | Bengaluru-VTP, India | complete | 12 | 12 | 0 | yes |
| greenhouse | gusto | Anti Money Laundering Investigations Manager | Denver, CO - Hybrid | complete | 28 | 27 | 0 | yes |
| greenhouse | hackerrank | AI Researcher Intern | Onsite in Bangalore | complete | 13 | 13 | 0 | yes |
| greenhouse | instacart | Activation Sales Development Representative I | United States - Remote | complete | 12 | 11 | 0 | yes |
| greenhouse | mongodb | Account Development Representative | Gurugram | complete | 18 | 16 | 0 | yes |
| greenhouse | okta | AP & Expenses Projects Analyst | Bengaluru, India | complete | 19 | 16 | 0 | yes |
| greenhouse | pinterest | Business Development, AI Product Partnerships | San Francisco, CA, US; Remot | complete | 18 | 17 | 0 | yes |
| greenhouse | reddit | Agency Partner Manager | Toronto, Canada | complete | 21 | 19 | 0 | yes |
| greenhouse | robinhood | Accounts Receivable Operations Analyst | Menlo Park, CA | complete | 25 | 21 | 0 | yes |
| greenhouse | rubrik | Channels Development Manager, India | India | complete | 13 | 12 | 0 | yes |
| greenhouse | samsara | Business Technology Engineer II | Bengaluru - BLR2 | complete | 32 | 29 | 0 | yes |
| greenhouse | stripe | Account Executive, Commercial & SMB (India) | Bangalore | complete | 18 | 17 | 0 | yes |
| greenhouse | toast | Engineering Manager II | Bangalore, india | complete | 14 | 14 | 0 | yes |
| greenhouse | twilio | Machine Learning Engineer (L3) | Remote - India | complete | 17 | 16 | 0 | yes |
| greenhouse | verkada | Account Executive, Benelux | London | complete | 10 | 9 | 0 | yes |
| greenhouse | zscaler | Account Executive - Enterprise | Bangalore, IND | complete | 24 | 21 | 0 | yes |
| lever | binance | Business Compliance Manager - Payments | Asia | complete | 11 | 11 | 0 | yes |
| lever | cred | area collections manager hyderabad -flows | hyderabad | complete | 11 | 10 | 0 | yes |
| lever | fampay | Data Analyst | Bengaluru | complete | 19 | 18 | 0 | yes |
| lever | meesho | AM/ Manager - Risk & Decision Science | Bangalore, Karnataka | complete | 20 | 18 | 0 | yes |
| lever | mindtickle | AI Product Engineer | Pune, Maharashtra | complete | 23 | 22 | 0 | yes |
| lever | nium | Analyst - Sales Operation | Mumbai | complete | 13 | 13 | 0 | yes |
| lever | palantir | Administrative Business Partner | Singapore, Singapore | complete | 22 | 18 | 0 | yes |
| lever | paytm | Account Director - Agentic AI Enterprise Sales | Noida, Uttar Pradesh | complete | 11 | 11 | 0 | yes |
| lever | zeta | Analyst II - SIEM/SecOps | Hyderabad | complete | 19 | 19 | 0 | yes |
| smartrecruiters | BoschGroup | CNC Machine Operator (PA2) - 2nd shift - Startin | Lincolnton, NC, US | left alone (bot protection) | – | – | – | – |
| workday | mastercard | Analyst, Legal Compliance – Sanctions Monitoring | Pune, India | left alone (captcha) | – | – | – | – |
| workday | salesforce | Program Manager, Research & Insights | Indiana - Indianapolis | left alone (sign-in) | – | – | – | – |

Reports, screenshots and logs: `~/.stashr-jobs/runs/live-58-dry-runs-2026-12-12/` (round 1 in `runs/`, round 2 in `round2/`).

### 3.4 Sign-in edge cases (local test pages)

Each of these stops the run with nothing typed into it and nothing clicked to continue:
email-first sign-in, "Sign in with Google/LinkedIn" only, a sign-in pop-up over the job, "session expired", "create an account",
a sign-in at step 2 of a multi-step form, two-step verification, an emailed code, a password box, Workday's sign-in page.
A job page that merely has "Sign in" links in its header, beside a real form, is **not** treated as a wall. A job whose Apply
button opens a new tab is followed in the same tab.

### 3.5 Tablet form filling (local test pages)

The Hub's runner was first written as a test host in Playwright (`jobs-autopilot/tests/tablet.spec.ts`) that does exactly what the Kotlin
code does: the same two scripts, taps at the coordinates the script gives, keystrokes, the same order and checks. Result:
- all 6 form types (Greenhouse, Lever, Ashby, Workday-style, SmartRecruiters-style, generic) filled completely, with every value read back;
- one Greenhouse submit with the confirmation stored as evidence;
- the 4 blocker pages (CAPTCHA, bot check, closed job, already applied) stopped the run;
- sign-in walls: create-account, email-first, pop-up, "Sign in with Google" only, session expired → stopped as sign-in; two-step
  verification and emailed codes stopped too; a form with "Sign in" links in its header was filled.

## 4. Honest status

| Area | Status |
|---|---|
| Discovery, matching, resume intelligence, AI layer, answer policy, state machine, fence, recovery, email linking, reminders, worker API | **Implemented and tested** (unit + end-to-end) |
| Laptop worker on Greenhouse, Lever, Ashby | **Implemented; 54 real forms filled completely in a dry run.** Not yet *submitted* to a real company: that needs your approval of a genuine application |
| Sites with a CAPTCHA, bot protection or sign-in | **Left alone** (your instruction): the run stops, the site is remembered and its other postings are not queued. You apply there yourself |
| Workday | **Left alone** by default (always needs an account). The multi-step flow works on a local copy |
| SmartRecruiters | **Left alone**: its bot protection blocks automated browsers on this network |
| Company-specific career sites | Greenhouse jobs are opened through Greenhouse's own embeddable form, so custom company pages (e.g. Stripe) work; other custom sites: partial |
| Naukri / LinkedIn | Not part of this feature. Naukri's automation in the studied repos relies on private APIs and forged anti-bot tokens (rejected). LinkedIn stays with the existing tablet flow |
| Gmail monitoring | **Implemented and unit-tested**, wired into the existing monitor; not yet seen on a real email |
| Telegram questions and reminders | **Wired** (existing `askInTelegram` / reminders); not verified with a real Telegram message in this session |
| Tablet form filling | **Implemented, compiled and tested on local pages** (§3.5). On the real tablet: see the final report |
| Approval | **Telegram** ✅ Submit / ⏭ Skip (no website screen yet) |
| Production defaults | Assisted mode, automatic submit off, **auto-queue on** (jobs matching your resume join the line), the 15 company boards. Nothing is submitted without your ✅ |

## 5. Using it

1. One-time setup from the laptop (uses its existing pairing, `~/.stashr-mac.json`): creates the settings and the 15 company boards and
   uploads your resume. The resume is parsed on the server without any AI.
   ```bash
   cd jobs-autopilot && npm run setup -- --resume /path/to/Resume.pdf
   ```
2. From then on it runs by itself: discovery every few hours, matching jobs join the line, the tablet fills one at a time in its hours
   (07:30–18:00), Telegram asks you for answers only you know and for ✅ Submit.
3. Start in **assisted** mode; turn on auto only after a few approved applications look right.
4. The laptop can fill instead of the tablet: set `applyOn` to `laptop` in the settings and run `npm run worker`.
