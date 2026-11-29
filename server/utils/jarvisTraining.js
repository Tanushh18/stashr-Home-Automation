/**
 * Jarvis's training plan (docs/JARVIS_PLAN_2.md): every conversation is kept as a lesson (models/jarvisTurn.js); each night the
 * server trains a little on the newest ones (ml/qwen/nightly.sh); once a month the big round runs on Colab's GPU (train + test on
 * the held-back questions). The Jarvis page shows when that monthly round is due, gives the notebook and the dataset, and takes
 * the finished add-on back (installed by ml/jarvis/install_adapter.py). Telegram reminds the owner when it is due.
 *
 * Files on the server (~/stashr-jarvis): schedule.json { rounds: [{ at, name, agree, of, lessons }] }, state.json (nightly),
 * big/ (the dataset), rounds/<name>/ (each installed add-on), train.log.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = () => process.env.JARVIS_TRAIN_DIR || path.join(os.homedir(), "stashr-jarvis");
const EVERY_DAYS = 30;
const DAY = 24 * 3600 * 1000;

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fallback; } };

function schedule() { return readJson(path.join(DIR(), "schedule.json"), { rounds: [] }); }
function saveSchedule(s) { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(path.join(DIR(), "schedule.json"), JSON.stringify(s, null, 1)); }

/** The last lines of the training log that mean something (installs, nightly results). */
function logTail(n = 6) {
    try {
        return fs.readFileSync(path.join(DIR(), "train.log"), "utf8").split("\n").filter((l) => /installed|trained|score:|replaced|failed|not better/.test(l)).slice(-n);
    } catch { return []; }
}

/** Pure: when the next Colab round is due, from the rounds so far. */
function dueOf(rounds, now = Date.now()) {
    const last = rounds.length ? Date.parse(rounds[rounds.length - 1].at) : null;
    const due = last ? last + EVERY_DAYS * DAY : now;
    return { lastAt: last ? new Date(last).toISOString() : null, dueAt: new Date(due).toISOString(), overdue: now >= due, daysLeft: Math.ceil((due - now) / DAY) };
}

async function status(owner, now = Date.now()) {
    const s = schedule();
    const due = dueOf(s.rounds || [], now);
    let lessonsSince = 0;
    try {
        const T = require("../models/jarvisTurn");
        lessonsSince = await T.countDocuments({ owner, provider: "groq", ...(due.lastAt ? { at: { $gt: new Date(due.lastAt) } } : {}) });
    } catch { /* not connected */ }
    const nightly = readJson(path.join(DIR(), "state.json"), null);
    const big = readJson(path.join(DIR(), "big", "summary.json"), null);
    return {
        everyDays: EVERY_DAYS, ...due, lessonsSince,
        rounds: (s.rounds || []).slice(-6).reverse(),
        nightly: nightly ? { steps: nightly.steps || 0, live: nightly.live || null } : null,
        dataset: big ? { at: big.at, train: big.train, test: big.test, counts: big.counts } : null,
        log: logTail()
    };
}

/** Records an installed Colab round (called by the upload route once the install worked). */
function recordRound(round) {
    const s = schedule();
    s.rounds = [...(s.rounds || []), { at: new Date().toISOString(), ...round }].slice(-24);
    saveSchedule(s);
}

/** Once a day at 10:00 (India time): a Telegram note when the monthly round is due or overdue. */
let lastNote = "";
async function tickAll(now = Date.now(), { send = require("./homeAutomation").sendTelegram } = {}) {
    const ist = new Date(now + 5.5 * 3600 * 1000);
    const day = ist.toISOString().slice(0, 10);
    if (ist.getUTCHours() !== 10 || lastNote === day) return;
    lastNote = day;
    const due = dueOf(schedule().rounds || [], now);
    if (!due.overdue) return;
    const owners = await require("../models/homeSettings").find({}).select("owner jarvis").lean();
    for (const o of owners) {
        if (((o.jarvis || {}).enabled) === false) continue;
        await send(o.owner, "🧠 Jarvis's monthly training is due. Open Stashr → Jarvis → What Jarvis can do → Monthly training: download the notebook and the dataset, run them on Google Colab (about 2-3 hours), then upload the zip there.").catch(() => {});
    }
}

module.exports = { status, recordRound, dueOf, tickAll, schedule, DIR, EVERY_DAYS };
