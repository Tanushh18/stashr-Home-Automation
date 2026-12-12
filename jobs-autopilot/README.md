# Stashr Jobs Autopilot — laptop worker

Fills job applications in a real browser on your Mac, for the jobs you queue on the Stashr Jobs page (Hub / web).
The server decides *what* to answer; this worker only opens the form, fills it, proves each value landed, and submits
**only** when the server's fence allows it (your approval in assisted mode, or every auto rule passing in auto mode).

## Setup (once)

```bash
cd jobs-autopilot
```
```bash
npm ci
```
```bash
npx playwright install chromium
```

Pairing: the worker uses the Mac agent's pairing (`~/.stashr-mac.json`, written by `mac-agent/install.sh`).
Nothing else to configure. To point it elsewhere, set `STASHR_SERVER` and `STASHR_TOKEN` in the environment.

## Commands

| Command | What it does |
|---|---|
| `npm run worker` | Works through queued applications until stopped (Ctrl-C finishes the current one first) |
| `npm run worker -- --once` | One application, then exit |
| `npm run scan -- <url>` | Lists the fields it finds on a form (fills nothing) |
| `npm run dry -- <url>` | Fills a real form with the **fake test person** (`fixtures/test-persona.json`) and a dummy resume, then stops. Never clicks Submit |
| `npm test` | 28 browser tests against the local test forms in `fixtures/` (no real site is contacted) |
| `npm run typecheck` | TypeScript check |

Watch it work: `SJA_HEADED=1 npm run worker -- --once`.

## Settings (environment, all optional)

| Variable | Default | Meaning |
|---|---|---|
| `SJA_HOME` | `~/.stashr-jobs` | Runs (screenshots, report.json), checkpoints, downloaded resumes (folders are 0700) |
| `SJA_HEADED` | off | `1` shows the browser |
| `SJA_APPROVAL_WAIT_MIN` | 20 | How long a filled form stays open waiting for your approval; after that it is closed unsubmitted and can be re-filled |
| `SJA_POLL_SEC` | 60 | How often an idle worker asks for work |
| `SJA_WORKER_ID` | host name | Name shown on the Hub |

## Safety rules (enforced in code and covered by tests)

- Submit is clicked **at most once per application**: the server grants one submit intent, and a local checkpoint is
  written *before* the click. After a crash it is never clicked again; the application becomes "unconfirmed" for you to check.
- "Submitted" only with evidence (confirmation text, reference number or confirmation URL). Otherwise "unconfirmed".
- CAPTCHAs, sign-in walls, email codes, a site's bot-protection page ("access temporarily restricted"), "already applied"
  and closed jobs stop the run and tell you what to do. Nothing is bypassed or retried, no accounts are created.
  An invisible CAPTCHA (reCAPTCHA's corner badge) only adds a warning: Submit may still ask you to solve a challenge.
- A site that showed a CAPTCHA, bot protection, a sign-in or an emailed code is **left alone** from then on: the server remembers
  it (per company on Greenhouse / Lever / Ashby) and never queues its postings again. Workday is left alone from the start
  (it always needs an account). Settings `leaveBlockedSites` / `forgetBlockedSites` turn this off or forget a site.
- Choice fields (lists, Yes/No buttons, radios) only ever get one of the form's own options. If none fits, the question goes to you.
- The resume counts as uploaded only when the page shows the file name *and* its upload has finished.
- Bot-trap fields and "if you are an AI…" fields are never filled. Diversity questions are declined or left blank.
- Tokens, emails and phone numbers are masked in logs.

Layout: `src/adapters` (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, generic), `src/form-detection`,
`src/fill`, `src/validation`, `src/runner`, `src/recovery`, `src/api`. Design notes: `docs/jobs-autopilot/`.
