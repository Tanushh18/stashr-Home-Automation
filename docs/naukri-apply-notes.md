# Naukri (Naukri Campus app) — how applying works (walked on the tablet, 18 Dec 2026)

App on tablet: package `naukriApp.appModules.login` = **Naukri Campus** (fresher app: tabs Home / Jobs / Prepare / Participate). Signed in as the user (profile 84%).

Steps seen, one by one:
1. Launch → splash → Home. A full-screen promo sheet can cover Home (close with Back).
2. Jobs tab → "Find fresher jobs": Jobs / Internships radio, skills box, location box, "Search jobs". The skills box keeps the last search text (comma-separated chips), so clear it before typing.
3. Results page: "N results", filters at the bottom (Work mode, Department, Location, Salary). Each card shows title, company, rating, location, salary, tags, and an **Apply** button right in the list. Ad cards ("Prepare with real interview experiences") sit between cards.
4. Card tap → job page: highlights, "0-1 Yrs", vacancies, location, salary, tabs Job Details / About Company / Reviews, sticky **Apply now** button.
5. Apply now → a bottom sheet **chat from the recruiter**: "Hi <name>, … answer all the recruiter's questions", then one question at a time (here: "Do you know Malayalam?" with Yes / no radio rows). Leaving asks "Are you sure? … exit?" YES/NO. There is no review page: the last answer sends the application.
6. Already applied jobs show "Applied" instead of the button.

What the code already does (`hub-app/.../linkedin/NaukriRunner.kt`, `server/utils/naukri.js`): opens the search by deep link, finds cards, opens a job, presses `tvApply`, runs `chatRound` (question text → `/home/agent/linkedin/answers` → taps option / types answer → Save/Next), detects APPLIED text, stops with `external:` when Naukri sends to the company site.

State in DB: NkSettings `enabled=false`, `submit=false`, 34 saved searches, daily limit 15; only 6 Naukri jobs ever found (1 applied). So Naukri is simply switched off, not broken.

To make it a real second source: turn `enabled` and `submit` on, keep the single-role searches, give it its own window outside the LinkedIn Easy window, and apply from the list's **Apply** button (skips opening each job) while the recruiter chat is answered through the same answer pipeline (rules + facts + models). Questions like language ("Do you know Malayalam?") must be answered truthfully from the resume.

## Local test, 18 Dec 2026 (driven from the laptop with adb, nothing enabled on the server)
- In Naukri apply, 2 sent: "Python Backend Developer-Trainee" (job page → Apply now → chat "Please upload your resume" → I'll do it later → chat asks a 50+ character headline → Back, "Are you sure?" YES → "Applied successfully") and "IBM Maximo Trainee" (list Apply → one tap, card turns "Applied", no chat).
- Company-site jobs seen: Infinite (opens a Skill India apprenticeship portal), Gramik (gramik.keka.com, a real company form), Futureacad. List Apply → sheet "You will be taken to the company's website" (Get job on email / Proceed) → Chrome custom tab.
- Chrome's share sheet shows only a title and "Copy URL": the link is taken through "Stashr Hub" (Hub 1.26.12).
- The post-apply chat (headline, resume upload) edits the Naukri profile: Hub 1.26.13 leaves it with Back + YES instead of answering.
- Search box: typing gives autocomplete chips; the recent-search chip under "Search jobs" starts a search at once. A full-screen promo can open on Home (Back closes it).
