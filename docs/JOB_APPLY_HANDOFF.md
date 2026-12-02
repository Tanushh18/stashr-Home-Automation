# Job auto-apply: handoff summary

Ye doc continue karne ke liye hai (local machine pe Claude ke saath). Isme goal, abhi ka state, Naukri ka issue, aur test karne ka tareeka hai.

## 1. Goal

Stashr khud job search kare, resume se match wali jobs choose kare, aur apply kare. Teen portals ke liye:

- **LinkedIn Easy Apply** (direct form): kaam kar raha hai, dry run mode mein.
- **Naukri** (direct apply): kaam kar raha hai, lekin company-site wali jobs ka issue hai (section 4).
- **Company websites / normal apply** (login, captcha, alag forms): abhi nahi hai. Yeh next big kaam hai (section 5).

Tablet (Stashr Hub, Android Accessibility) browser/app ko chalata hai. Server decide karta hai kya karna hai.

## 2. Abhi ka architecture

**Server** (`server/`):
- `utils/linkedin.js`: LinkedIn dispatcher. `tickOwner` har minute chalta hai: apply, gap, search, daily limit, WhatsApp/reminder ke saath tablet share karna. Yahin `saveFound` (jobs save), `answerPage` (form ke answers), `onAck` (tablet ka result), `learn` (raat ko), `pickSearch` (search rotation), `clearQuestionMessage` (answered question Telegram se hatana).
- `utils/naukri.js`: Naukri dispatcher, LinkedIn jaisa hi, alag settings ke saath (`models/nkSettings.js`).
- `utils/liBrain.js`: har question ka answer: pehle answer bank aur resume rules (`liSeed.js`), phir AI model, aur unknown ho to Telegram pe poochna.
- `models/`: `liSettings.js` (searches default list aur `searchStats` yahin hain), `nkSettings.js`, `liJob.js`, `liQuestion.js`, `liLog.js`.
- `router/linkedin.js`: website ke API aur tablet ke endpoints (`/home/agent/linkedin/*`).
- `router/homeMore.js`: camera. Live frames sirf Telegram pe jaate hain (DB mein kuch store nahi hota). Media (photos/clips) GridFS mein 24 ghante ke liye.
- `utils/telegramBot.js`: Telegram ke helpers (`sendLiveFrame`, `deleteMessageFor`, `notifyUserMedia`).

**Tablet** (`hub-app/app/src/main/java/com/tanush/stashr/hub/linkedin/`):
- `LinkedInRunner.kt`: LinkedIn search aur Easy Apply. Har page padh ke fields server ko bhejta hai, answers leke bharta hai, aur result ek line mein wapas bhejta hai (`applied:`, `ready:`, `needs_answer:`, `external:`, `failed:`, `not_found:`, `applied_before:`).
- `NaukriRunner.kt`: Naukri ka search aur apply.

**Website** (`client/src/Pages/LinkedIn/LinkedInApply.jsx`): settings, jobs table, questions, run log, "Search now" button.

**Tests**: `cd server && npm ci && npm test` (`node --test --test-concurrency=1 tests/*.test.js`). `mongodb-memory-server` pehli baar mongo binary download karega, isliye internet chahiye.

## 3. Jo abhi ho chuka hai (main pe hai)

- LinkedIn: jab 3 ya usse kam jobs line mein hon, to gap ke beech har 5 minute mein search. Search rotation: jo field lagatar kuch naya nahi laati, wo ek din rest karti hai (`pickSearch`).
- Naukri: wahi auto-search (commit `0b76674`).
- Resume se 8 nayi default searches (`DEFAULT_SEARCHES` in `models/liSettings.js`). Purane accounts ko ek baar merge hoti hain (`searchesMerged` flag).
- Answered LinkedIn question ka Telegram message delete ho jaata hai (`clearQuestionMessage`).
- Live camera sirf Telegram pe, `HomeLiveFrame` model hata diya gaya.

Latest main commit: `0b76674`.

## 4. Naukri ka issue

**Kya hota hai:** Naukri ki kuch jobs company website pe redirect karti hain. Dispatcher unhe `nk_apply` bhejta hai, tablet job kholta hai, aur Apply dabata hai. Phir Naukri popup dikhata hai "You will be taken to the company's website". Current `NaukriRunner.kt` (line ~167) is popup ko pehchanta hai, Back dabata hai (Proceed nahi), aur job ko `external` mark karta hai. Dec 2 ki log entry mein yahi hua, sahi kaam kar raha hai.

**Purana issue:** Nov 28 ki entries mein "failed: Pressed Apply but Naukri did not confirm" hai. Ye us waqt ke tablet build ka hai, jo popup nahi pehchanta tha. Koi application company site pe submit nahi hui, par status galat tha.

**Abhi bhi khula issue:**
1. **Apply dabane se pehle pata nahi chalta.** Apply button pe bas "Apply" likha hota hai, to har external job pe ek baar Apply tap hota hai. Harmless hai, par wasteful hai.
2. **External jobs "in line" mein ginti hoti hain.** Job apply karne tak status `found` rehta hai, to external jobs line ko bhari dikhati hain. Isse low-stock auto-search trigger nahi hota, jabki asal mein apply karne layak jobs khatam ho chuki hain.

**Fix options:**
- (a) Search/list ke card pe company-site marker dhoondho aur pehle se skip karo. Pehle check karna padega ki card pe koi marker hai ya nahi (Naukri ke card layout ko dekhna padega).
- (b) Job `external` mark hote hi use "in line" ginti se bahar kar do (status `external` already hai, bas `countDocuments` ke filter mein check karo, jo abhi `found` aur `queued` gin raha hai, to wo sahi hai).
- Recommended: (b) pehle, phir (a) jab card ka layout pata ho.

## 5. Company websites aur normal apply (next kaam)

**Branch `feat/visual-form-agent` (origin pe, main se alag):** ek demo lab hai: Qwen3-0.6B tablet pe chalta hai, sirf apne demo form pe, strict allow-list ke saath. Iska doc: `docs/VISUAL_FORM_AGENT.md` (us branch pe). Ye reuse hoga: `VisualFormRunner.kt` (observe→plan→act loop), `visualFormAgent.js` (`parsePlan`, action validation), `aiAssistant.completeVision` (vision providers).

**Plan (phases):**
1. Generic form read aur fill, dry run, Telegram alerts. Server ka `parsePlan` jaisa validation.
2. Captcha/OTP: screenshot Telegram pe, user reply mein answer, tablet type karega.
3. Login aur registration: credentials Stashr ke encrypted store mein (per-user data key, jo Telegram tokens pe pehle se hai). Password kabhi LLM ko nahi jaayega; tablet ek "secret slot" se type karega.
4. Real submit sirf user ke approval ke baad (Telegram pe review screenshot).

**Guardrails:** job ke domain tak hi, payment/bank pages pe ruk jao, screenshots DB mein store nahi, unknown field pe ruk ke poochna, rate limit aur daily cap.

**Pending decisions (ye user se pooche hain, abhi tak jawab nahi aaya):**
1. Auto-registration allow karna (random password generate karke)?
2. Submit: har job pe approval, ya batch approval?
3. Kis branch pe kaam: `feat/visual-form-agent` ke upar, ya `main` se naya branch?

## 6. Local pe test karne ka tareeka

```bash
# server
cd server
npm ci
npm test

# server chalana (MongoDB chahiye, aur config.env)
npm run dev:start

# website
cd client
npm ci
npm run dev

# tablet APK (JDK 21)
cd hub-app
./gradlew testDebugUnitTest assembleDebug --no-daemon
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Tablet pe: Stashr Hub ko Accessibility mein on karo, aur LinkedIn/Naukri app pe ek baar manually login karke rakho (kyunki tablet login nahi karta).

**Local test checklist:**
- Website `/linkedin` pe settings on karo, dry run mode mein (Really submit off).
- "Search now" dabao aur Run log mein dekho ki search result aaya.
- Jobs table mein "found" jobs dekho, aur ek job kholo (timeline dikhegi).
- Naukri pe ek external job ka case dekho: status `external` hona chahiye, aur Apply sirf ek baar tap hona chahiye.
- Telegram pe ek unknown question aaye to answer karke dekho ki job re-queue hoti hai.

## 7. Branch aur hook ka note

- Main pe sab kuch hai (`0b76674`). Branch `tanush/wizardly-darwin-pgpycu` pe `4ff302d` ke baad ke commits nahi hain, isliye Stop hook bar-bar "unpushed commit" bolta hai. Branch ko main ke saath sync karne ke liye: `git checkout tanush/wizardly-darwin-pgpycu && git merge --ff-only origin/main && git push`.
- `feat/visual-form-agent` alag branch hai, jisme demo lab hai. Usko main mein merge karne se pehle decide karna hai.

## 8. Jo Claude ko local pe bolna hai

> Ye repo ka `docs/JOB_APPLY_HANDOFF.md` padho. Phir section 4 (Naukri issue) ka fix karo: option (b) pehle, external jobs ko "in line" count se bahar karo, aur test likho. Test pass hone ke baad main pe push karo.
