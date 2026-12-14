/**
 * Stashr Home: the TV and the always-on tablet report here, and you see and control them from the Stashr web page.
 *
 *   Signed-in user                                   Device (token in "Authorization: Bearer sh_...")
 *   GET    /home/devices                             POST /home/agent/report   status in, commands out
 *   POST   /home/devices            add a device
 *   DELETE /home/devices/:id
 *   POST   /home/devices/:id/token  new token
 *   POST   /home/devices/:id/commands
 *   PUT    /home/devices/:id/lan/:key   name / room of a Wi-Fi device
 *   GET    /home/events
 *
 * A device token can only call /home/agent/report. It cannot read the vault or anything else.
 */
const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const HomeDevice = require("../models/homeDevice");
const HomeSettings = require("../models/homeSettings");
const HomeEvent = require("../models/homeEvent");
const home = require("../utils/home");
const assistant = require("../utils/homeAssistant");
const jarvis = require("../utils/jarvis");
const movies = require("../utils/homeMovies");
const MovieSettings = require("../models/homeMovieSettings");
const { record } = require("../utils/homeEvents");
const automation = require("../utils/homeAutomation");
const HomeSpeed = require("../models/homeSpeed");
const waSender = require("../utils/waSender");

const MAX_DEVICES = 20;
/** A command marked sent this long ago that the tablet says it never received is sent again (its check-in answer was lost). */
const REDELIVER_MS = 50 * 1000;
// A family phone reports every 15 minutes (Android does not allow more often in the background).
const PHONE_ONLINE_MS = 75 * 60 * 1000; // the location app checks in as rarely as every 30 min, and phones doze
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const agentLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: "Too many reports." });

const fail = (res, error, fallback) => res.status(Number.isInteger(error.status) ? error.status : 500).json({ error: Number.isInteger(error.status) ? error.message : fallback });
const validId = (id) => mongoose.isValidObjectId(id);

/** What the web page and the app are allowed to see about a device. Never the token hash. */
function publicDevice(d, now = Date.now()) {
    const out = {
        id: String(d._id), name: d.name, kind: d.kind, tokenHint: d.tokenHint || "", viaHub: Boolean(d.parent),
        online: d.syncPaused ? false : d.kind === "phone" ? Boolean(d.lastSeen) && now - new Date(d.lastSeen).getTime() < PHONE_ONLINE_MS : Boolean(d.online) && home.isOnline(d, now),
        // Syncing off: no last-seen time, no location, battery or Wi-Fi anywhere (the stored copies are erased too, see PUT /sync).
        lastSeen: d.syncPaused ? null : d.lastSeen || null, onlineSince: d.syncPaused ? null : d.onlineSince || null, syncPaused: Boolean(d.syncPaused),
        standby: d.kind === "hub" && Boolean(d.standby), controlSeenAt: d.kind === "hub" ? d.controlSeenAt || null : null,
        standbyReachable: d.kind === "hub" && Boolean(d.controlSeenAt) && now - new Date(d.controlSeenAt).getTime() < 45 * 1000,
        status: d.syncPaused ? (d.status && d.status.agent ? { agent: d.status.agent } : {}) : d.status || {},
        ...(d.kind === "phone" ? { roomOn: Boolean(d.roomOn) } : {}),
        ...(d.kind === "phone" ? { push: { on: Boolean(d.fcmSet), seenAt: d.fcmSeenAt || null, askedAt: d.fcmPushedAt || null, misses: d.fcmMisses || 0 } } : {}),
        commands: (d.commands || []).slice(-10).reverse().map((c) => ({ id: c.id, type: c.type, args: c.args, status: c.status, result: c.result, createdAt: c.createdAt }))
    };
    if (d.kind === "hub") {
        const labels = d.lanLabels || {};
        // The list is only as live as the tablet's last scan. A tablet that is off, or has not scanned for 15 minutes, cannot say what is on
        // the Wi-Fi now, so a row it last saw "up" is not shown as up (and carries no ping): it is "last seen" until a new scan says otherwise.
        const scanAt = Number(d.status && d.status.scan && d.status.scan.at) || 0;
        out.lanLive = Boolean(out.online) && scanAt > 0 && now - scanAt < home.LAN_GONE_MS;
        out.lan = Object.entries(d.lanBook || {}).map(([key, v]) => {
            const l = labels[key] || {};
            const up = Boolean(v.up) && now - Number(v.lastSeen || 0) < home.LAN_GONE_MS;
            return {
                key, ...v, up, pingMs: up ? v.pingMs : undefined, label: l.label || "", room: l.room || "", tag: l.tag || "", person: l.person || "",
                wakeMac: l.mac || (v.mac && v.mac !== "02:00:00:00:00:00" ? v.mac : ""), risks: home.risksOf(v.ports),
                stale: !up && now - Number(v.lastSeen || 0) > 24 * 3600 * 1000
            };
        }).sort((a, b) => (b.up - a.up) || (b.lastSeen - a.lastSeen));
    }
    if (d.kind === "phone") out.person = d.person || "";
    return out;
}

/** Joins each family phone to the Wi-Fi row at its address, so the row shows the phone's name and health. */
function linkPhones(devices) {
    const phones = devices.filter((d) => d.kind === "phone" && d.status && d.status.wifi && d.status.ip);
    for (const hub of devices.filter((d) => d.kind === "hub")) {
        for (const row of hub.lan || []) {
            const p = phones.find((x) => x.status.ip === row.ip && row.up);
            if (p) row.phone = { id: p.id, name: p.name, person: p.person, battery: (home.batteryOf(p.status) || {}).pct ?? null, charging: Boolean((home.batteryOf(p.status) || {}).charging), storage: p.status.storage, online: p.online, lastSeen: p.lastSeen };
        }
    }
    return devices;
}

/* ───────── you ───────── */

router.get("/home/devices", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const list = await HomeDevice.find({ owner: req.rootUser._id }).sort({ createdAt: 1 }).lean();
        const devices = linkPhones(list.map((d) => publicDevice(d)));
        const people = home.presence(list.filter((d) => d.kind === "hub"), list.filter((d) => d.kind === "phone"), Date.now(), (await automation.settingsOf(req.rootUser._id)).homeSpot);
        return res.json({ devices, people });
    } catch (e) { return fail(res, e, "Could not load your devices."); }
});


/**
 * The tablet's durable work queue. Unlike HomeDevice.commands (a rolling last-50 delivery buffer),
 * TabletTask is the paged audit trail for every queued, delivered and acknowledged task.
 */
function localDayBounds(date, timeZone) {
    try { new Intl.DateTimeFormat("en", { timeZone }).format(new Date(date)); }
    catch { timeZone = "Asia/Kolkata"; }
    const dateText = automation.localParts(date, timeZone).date;
    const [year, month, day] = dateText.split("-").map(Number);
    const wall = Date.UTC(year, month - 1, day);
    const midnight = (target) => {
        let guess = target;
        for (let i = 0; i < 3; i++) {
            const parts = new Intl.DateTimeFormat("en-GB", {
                timeZone, year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
            }).formatToParts(new Date(guess));
            const v = Object.fromEntries(parts.map((x) => [x.type, x.value]));
            const hour = v.hour === "24" ? 0 : Number(v.hour);
            const represented = Date.UTC(Number(v.year), Number(v.month) - 1, Number(v.day), hour, Number(v.minute), Number(v.second));
            guess += target - represented;
        }
        return new Date(guess);
    };
    return { date: dateText, start: midnight(wall), end: midnight(wall + 86400000) };
}

/**
 * Aggregate KPI snapshot for the paired Hub. The website queue uses the owner's login JWT;
 * the tablet uses its paired-device token. Retained device commands are backfilled before counting, but task rows are never exposed.
 */
router.get("/home/agent/tablet-queue/summary", agentLimiter, (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the home tablet can read this summary." });
        res.set("Cache-Control", "no-store");
        const owner = req.device.owner;
        const now = Date.now();
        const settings = await automation.settingsOf(owner);
        const tz = settings.timezone || "Asia/Kolkata";
        const day = localDayBounds(now, tz);
        const HomeTask = require("../models/tabletTask");
        const taskLog = require("../utils/tabletTaskLog");
        const queueDevices = await HomeDevice.find({ owner, kind: { $ne: "phone" } })
            .select("owner name kind online standby lastSeen controlSeenAt syncPaused commands").lean();
        await Promise.all(queueDevices.map((device) => taskLog.backfillDevice(device)));
        const LiJob = require("../models/liJob");
        const LiSettings = require("../models/liSettings");
        const NkSettings = require("../models/nkSettings");
        const [queued, sent, doneToday, failedToday, linkedinTodayApplied, linkedinTodayReady, todayDone,
            discoveredToday, liCounts, priorityRows, liSettings, nkSettings] = await Promise.all([
            HomeTask.countDocuments({ owner, status: "queued" }),
            HomeTask.countDocuments({ owner, status: "sent" }),
            HomeTask.countDocuments({ owner, status: "done", doneAt: { $gte: day.start, $lt: day.end } }),
            HomeTask.countDocuments({ owner, status: "failed", doneAt: { $gte: day.start, $lt: day.end } }),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: day.date, status: "applied" }),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: day.date, status: "ready" }),
            LiJob.countDocuments({ owner, day: day.date, status: "applied" }),
            LiJob.countDocuments({ owner, createdAt: { $gte: day.start, $lt: day.end } }),
            LiJob.aggregate([{ $match: { owner } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
            HomeTask.aggregate([{ $match: { owner, status: "queued" } }, { $group: { _id: "$priority", count: { $sum: 1 } } }]),
            LiSettings.findOne({ owner }).select("enabled dailyLimit nextAt").lean(),
            NkSettings.findOne({ owner }).select("enabled dailyLimit nextAt").lean()
        ]);
        const linkedin = Object.fromEntries(liCounts.map((x) => [x._id, x.count]));
        const countJobs = (status) => Number(linkedin[status] || 0);
        const nextCandidates = [liSettings, nkSettings]
            .filter((x) => x && x.enabled && x.nextAt)
            .map((x) => new Date(x.nextAt).getTime())
            .filter(Number.isFinite);
        const jobPipeline = {
            total: Object.values(linkedin).reduce((sum, value) => sum + Number(value || 0), 0),
            incoming: countJobs("found") + countJobs("queued"),
            outgoing: countJobs("applying") + countJobs("acked"),
            success: countJobs("applied"),
            todayDone,
            dailyTarget: (liSettings && liSettings.enabled ? Number(liSettings.dailyLimit || 0) : 0) +
                (nkSettings && nkSettings.enabled ? Number(nkSettings.dailyLimit || 0) : 0),
            discoveredToday,
            successRate: (countJobs("applied") + countJobs("failed")) > 0
                ? Math.round(countJobs("applied") / (countJobs("applied") + countJobs("failed")) * 100)
                : 0,
            ready: countJobs("ready"),
            failed: countJobs("failed"),
            waiting: countJobs("needs_answer"),
            nextAt: nextCandidates.length ? new Date(Math.min(...nextCandidates)).toISOString() : null,
            enabled: Boolean((liSettings && liSettings.enabled) || (nkSettings && nkSettings.enabled)),
            enabledPlatforms: `${Number(Boolean(liSettings && liSettings.enabled)) + Number(Boolean(nkSettings && nkSettings.enabled))} / 2`,
            platformDetail: `LinkedIn ${liSettings && liSettings.enabled ? "ON" : "OFF"} · Naukri ${nkSettings && nkSettings.enabled ? "ON" : "OFF"}`,
            platforms: {
                linkedin: Boolean(liSettings && liSettings.enabled),
                naukri: Boolean(nkSettings && nkSettings.enabled)
            }
        };
        const priorityQueue = { tasks: 0, linkedin: 0, whatsapp: 0 };
        for (const row of priorityRows) {
            const priority = Number(row._id);
            if (priority === 0) priorityQueue.tasks = row.count;
            else if (priority === 1) priorityQueue.linkedin = row.count;
            else if (priority === 2) priorityQueue.whatsapp = row.count;
        }
        return res.json({
            generatedAt: new Date(now).toISOString(),
            today: day.date,
            timeZone: tz,
            summary: {
                queued, sent, doneToday, failedToday, completedToday: doneToday,
                linkedinTodayApplied, linkedinTodayReady, linkedin, jobPipeline, priorityQueue
            }
        });
    } catch (e) { return fail(res, e, "Could not load the tablet queue summary."); }
});

router.get("/home/tablet-queue", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const owner = req.rootUser._id;
        const now = Date.now();
        const settings = await automation.settingsOf(owner);
        const tz = settings.timezone || "Asia/Kolkata";
        const day = localDayBounds(now, tz);
        const HomeTask = require("../models/tabletTask");
        const taskLog = require("../utils/tabletTaskLog");
        const devices = await HomeDevice.find({ owner, kind: { $ne: "phone" } })
            .select("owner name kind online standby lastSeen controlSeenAt syncPaused commands").lean();
        await Promise.all(devices.map((d) => taskLog.backfillDevice(d)));
        // Fill priority on retained audit records created before this policy existed.
        if (await HomeTask.exists({ owner, priority: { $exists: false } })) {
            const missing = { owner, priority: { $exists: false } };
            await HomeTask.updateMany({ ...missing, type: { $in: ["li_apply", "li_search", "nk_apply", "nk_search"] } }, { $set: { priority: 1 } });
            await HomeTask.updateMany({ ...missing, type: "send_wa", "args.archive": false }, { $set: { priority: 0 } });
            await HomeTask.updateMany({ ...missing, type: "send_whatsapp" }, { $set: { priority: 0 } });
            await HomeTask.updateMany({ ...missing, type: "send_wa" }, { $set: { priority: 2 } });
            await HomeTask.updateMany(missing, { $set: { priority: 0 } });
        }

        const status = String(req.query.status || "all");
        const validStatuses = new Set(["all", "queued", "sent", "done", "failed"]);
        if (!validStatuses.has(status)) return res.status(400).json({ error: "Unknown tablet queue status." });
        const taskQuery = { owner, ...(status === "all" ? {} : { status }) };
        const { pageParams, windowOf } = require("../utils/paging");
        const w = windowOf(await HomeTask.countDocuments(taskQuery), pageParams(req.query, { size: 20, max: 100 }));
        const taskSort = status === "done" || status === "failed"
            ? { createdAt: -1, _id: -1 }
            : { priority: 1, createdAt: 1, _id: 1 }; // All / Upcoming / Sent: P1 reminders, P2 job applications, P3 WhatsApp sender
        const rawTasks = await HomeTask.find(taskQuery).sort(taskSort).skip(w.skip).limit(w.pageSize).lean();
        const commandIds = rawTasks.filter((t) => ["li_apply", "nk_apply", "li_search", "nk_search"].includes(t.type)).map((t) => t.commandId);
        const linkedJobs = commandIds.length ? await require("../models/liJob").find({ owner, commandId: { $in: commandIds } })
            .select("commandId title company location platform status result score scoreWhy posted postedAt events updatedAt appliedAt").lean() : [];
        const byCommand = new Map(linkedJobs.map((j) => [j.commandId, j]));
        const tasks = rawTasks.map((t) => {
            const job = byCommand.get(t.commandId);
            return {
                id: String(t._id), commandId: t.commandId, type: t.type, args: t.args || {},
                priority: home.priorityOfCommand({ type: t.type, args: t.args || {}, priority: t.priority }),
                title: job ? job.title : "", company: job ? job.company : "",
                device: t.deviceName, status: t.status, result: t.result || "",
                source: t.source, createdAt: t.createdAt, sentAt: t.sentAt || null, doneAt: t.doneAt || null,
                events: (t.events || []).slice(-12), linkedIn: job ? {
                    title: job.title, company: job.company, location: job.location, platform: job.platform,
                    status: job.status, result: job.result, score: job.score, scoreWhy: job.scoreWhy,
                    posted: job.posted || "", postedAt: job.postedAt || null,
                    updatedAt: job.updatedAt, appliedAt: job.appliedAt || null, events: (job.events || []).slice(-12)
                } : null
            };
        });

        const LiJob = require("../models/liJob");
        const liStatus = String(req.query.liStatus || "all");
        const liStatuses = new Set(["all", "found", "queued", "applying", "acked", "needs_answer", "applied", "ready", "failed", "skipped", "external"]);
        if (!liStatuses.has(liStatus)) return res.status(400).json({ error: "Unknown LinkedIn queue status." });
        const liPlatform = String(req.query.liPlatform || "all");
        const liQuery = { owner };
        if (liStatus === "found") liQuery.status = { $in: ["found", "queued"] };
        else if (liStatus !== "all") liQuery.status = liStatus;
        if (liPlatform === "linkedin") liQuery.platform = { $ne: "naukri" };
        else if (liPlatform === "naukri") liQuery.platform = "naukri";
        const liW = windowOf(await LiJob.countDocuments(liQuery), pageParams({ page: req.query.liPage, pageSize: req.query.liPageSize }, { size: 10, max: 50 }));
        const liRows = await LiJob.find(liQuery).sort({ updatedAt: -1, _id: -1 }).skip(liW.skip).limit(liW.pageSize)
            .select("title company location platform status result score scoreWhy posted postedAt attempts events createdAt updatedAt appliedAt day").lean();
        const liJobs = liRows.map((j) => ({
            id: String(j._id), title: j.title, company: j.company, location: j.location, platform: j.platform,
            status: j.status, result: j.result, score: j.score, scoreWhy: j.scoreWhy, posted: j.posted || "", postedAt: j.postedAt || null, attempts: j.attempts,
            createdAt: j.createdAt, updatedAt: j.updatedAt, appliedAt: j.appliedAt || null, day: j.day,
            events: (j.events || []).slice(-16)
        }));

        const LiSettings = require("../models/liSettings");
        const NkSettings = require("../models/nkSettings");
        const [queued, sent, doneToday, failedToday, liTodayApplied, liTodayReady, jobsDoneToday, discoveredToday, liCounts, priorityRows, liSettings, nkSettings] = await Promise.all([
            HomeTask.countDocuments({ owner, status: "queued" }),
            HomeTask.countDocuments({ owner, status: "sent" }),
            HomeTask.countDocuments({ owner, status: "done", doneAt: { $gte: day.start, $lt: day.end } }),
            HomeTask.countDocuments({ owner, status: "failed", doneAt: { $gte: day.start, $lt: day.end } }),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: day.date, status: "applied" }),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: day.date, status: "ready" }),
            LiJob.countDocuments({ owner, day: day.date, status: "applied" }),
            LiJob.countDocuments({ owner, createdAt: { $gte: day.start, $lt: day.end } }),
            LiJob.aggregate([{ $match: { owner } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
            HomeTask.aggregate([{ $match: { owner, status: "queued" } }, { $group: { _id: "$priority", count: { $sum: 1 } } }]),
            LiSettings.findOne({ owner }).select("enabled submit dailyLimit nextAt lastSearchAt").lean(),
            NkSettings.findOne({ owner }).select("enabled submit dailyLimit nextAt lastSearchAt").lean()
        ]);
        const linkedin = Object.fromEntries(liCounts.map((x) => [x._id, x.count]));
        const countJobs = (status) => Number(linkedin[status] || 0);
        const nextCandidates = [liSettings, nkSettings]
            .filter((x) => x && x.enabled && x.nextAt)
            .map((x) => new Date(x.nextAt).getTime())
            .filter(Number.isFinite);
        const jobPipeline = {
            total: Object.values(linkedin).reduce((sum, value) => sum + Number(value || 0), 0),
            incoming: countJobs("found") + countJobs("queued"),
            outgoing: countJobs("applying") + countJobs("acked"),
            success: countJobs("applied"),
            todayDone: jobsDoneToday,
            dailyTarget: (liSettings && liSettings.enabled ? Number(liSettings.dailyLimit || 0) : 0) + (nkSettings && nkSettings.enabled ? Number(nkSettings.dailyLimit || 0) : 0),
            discoveredToday,
            successRate: (countJobs("applied") + countJobs("failed")) > 0
                ? Math.round(countJobs("applied") / (countJobs("applied") + countJobs("failed")) * 100)
                : 0,
            ready: countJobs("ready"),
            failed: countJobs("failed"),
            waiting: countJobs("needs_answer"),
            nextAt: nextCandidates.length ? new Date(Math.min(...nextCandidates)).toISOString() : null,
            enabled: Boolean((liSettings && liSettings.enabled) || (nkSettings && nkSettings.enabled)),
            enabledPlatforms: `${Number(Boolean(liSettings && liSettings.enabled)) + Number(Boolean(nkSettings && nkSettings.enabled))} / 2`,
            platformDetail: `LinkedIn ${liSettings && liSettings.enabled ? "ON" : "OFF"} · Naukri ${nkSettings && nkSettings.enabled ? "ON" : "OFF"}`,
            platforms: {
                linkedin: Boolean(liSettings && liSettings.enabled),
                naukri: Boolean(nkSettings && nkSettings.enabled)
            }
        };
        // Company-site forms (the Jobs Autopilot) are not LiJob records: they count here too.
        const JobApplicationM = require("../models/jobApplication");
        const [companyToday, unconfirmedToday] = await Promise.all([
            JobApplicationM.countDocuments({ owner, "submission.intentAt": { $gte: day.start, $lt: day.end }, status: { $nin: ["submission_unconfirmed", "failed", "withdrawn"] } }),
            JobApplicationM.countDocuments({ owner, "submission.intentAt": { $gte: day.start, $lt: day.end }, status: "submission_unconfirmed" })
        ]);
        jobPipeline.companyToday = companyToday;
        jobPipeline.unconfirmedToday = unconfirmedToday;
        jobPipeline.appliedTodayAll = jobsDoneToday + companyToday;
        // What the tablet is doing right now: its running command (and what waits behind it).
        const NOW_LABEL = { job_apply: "Filling a company application", li_apply: "LinkedIn Easy Apply", li_search: "LinkedIn search", nk_apply: "Naukri apply", nk_search: "Naukri search", send_wa: "WhatsApp message", send_whatsapp: "WhatsApp message" };
        const hub = devices.find((d) => d.kind === "hub" && d.online && home.isOnline(d, now)) || devices.find((d) => d.online && home.isOnline(d, now)) || null;
        const cmds = hub ? (hub.commands || []) : [];
        const running = cmds.filter((c) => c.status === "sent").sort((a, b) => new Date(b.sentAt || 0) - new Date(a.sentAt || 0))[0] || null;
        const waiting = cmds.filter((c) => c.status === "pending").length;
        const tabletNow = {
            online: Boolean(hub), device: hub ? hub.name : "",
            task: running ? (NOW_LABEL[running.type] || String(running.type || "").replace(/_/g, " ")) : (hub ? "Idle" : "Offline"),
            detail: running && running.args ? [running.args.company, running.args.title].filter(Boolean).join(" · ") : "",
            since: running ? (running.sentAt || running.createdAt || null) : null, waiting, why: "", whyAt: null
        };
        if (!running && hub) {
            const st = await require("../models/jobAutopilotSettings").findOne({ owner }).select("lastDispatch").lean();
            const d = st && st.lastDispatch;
            if (d && d.at) { tabletNow.why = d.idle ? `Company forms: ${d.idle}` : (d.sent ? "Just sent a company form" : ""); tabletNow.whyAt = d.at; }
        }
        const priorityQueue = { tasks: 0, linkedin: 0, whatsapp: 0 };
        for (const row of priorityRows) {
            const p = Number(row._id);
            if (p === 0) priorityQueue.tasks = row.count;
            else if (p === 1) priorityQueue.linkedin = row.count;
            else if (p === 2) priorityQueue.whatsapp = row.count;
        }
        return res.json({
            generatedAt: new Date(now).toISOString(), today: day.date, timeZone: tz, tabletNow,
            devices: devices.map((d) => ({
                id: String(d._id), name: d.name, kind: d.kind,
                online: Boolean(d.online) && home.isOnline(d, now), standby: Boolean(d.standby),
                standbyReachable: Boolean(d.controlSeenAt) && now - new Date(d.controlSeenAt).getTime() < 45000,
                syncPaused: Boolean(d.syncPaused), lastSeen: d.lastSeen || null, controlSeenAt: d.controlSeenAt || null
            })),
            summary: { queued, sent, doneToday, failedToday, completedToday: doneToday, linkedinTodayApplied: liTodayApplied, linkedinTodayReady: liTodayReady, linkedin, jobPipeline, priorityQueue },
            tasks: { items: tasks, total: w.total, page: w.page, pages: w.pages, pageSize: w.pageSize, status },
            linkedinJobs: { items: liJobs, total: liW.total, page: liW.page, pages: liW.pages, pageSize: liW.pageSize, status: liStatus, platform: liPlatform }
        });
    } catch (e) { return fail(res, e, "Could not load the tablet queue."); }
});

router.post("/home/devices", authenticate, writeLimiter, async (req, res) => {
    try {
        const name = String((req.body && req.body.name) || "").trim().slice(0, 60);
        const kind = String((req.body && req.body.kind) || "");
        if (!name) return res.status(400).json({ error: "Give the device a name." });
        if (!["tv", "hub"].includes(kind)) return res.status(400).json({ error: "Device kind must be tv or hub." });
        if (await HomeDevice.countDocuments({ owner: req.rootUser._id, parent: { $exists: false } }) >= MAX_DEVICES) return res.status(400).json({ error: `You can add up to ${MAX_DEVICES} devices.` });
        const token = home.newToken();
        // The tablet app signs in and registers itself. Signing in again on the same tablet (same name) takes over
        // its place with a fresh token, instead of adding a second tablet.
        if (kind === "hub" && req.body.reuse === true) {
            const again = await HomeDevice.findOneAndUpdate({ owner: req.rootUser._id, kind: "hub", name, parent: { $exists: false } }, { $set: { tokenHash: home.hashToken(token), tokenHint: token.slice(-4) } }, { returnDocument: "after" });
            if (again) return res.status(200).json({ device: publicDevice(again), token });
        }
        const device = await HomeDevice.create({ owner: req.rootUser._id, name, kind, tokenHash: home.hashToken(token), tokenHint: token.slice(-4) });
        return res.status(201).json({ device: publicDevice(device), token });
    } catch (e) { return fail(res, e, "Could not add the device."); }
});

router.post("/home/devices/:id/token", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Device not found." });
        const token = home.newToken();
        const r = await HomeDevice.updateOne({ _id: req.params.id, owner: req.rootUser._id, parent: { $exists: false } }, { $set: { tokenHash: home.hashToken(token), tokenHint: token.slice(-4) } });
        if (!r.matchedCount) return res.status(404).json({ error: "Device not found." });
        return res.json({ token });
    } catch (e) { return fail(res, e, "Could not make a new token."); }
});

router.put("/home/devices/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        const name = String((req.body && req.body.name) || "").trim().slice(0, 60);
        if (!validId(req.params.id) || !name) return res.status(400).json({ error: "Give the device a name." });
        const r = await HomeDevice.updateOne({ _id: req.params.id, owner: req.rootUser._id }, { $set: { name } });
        if (!r.matchedCount) return res.status(404).json({ error: "Device not found." });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, "Could not rename it."); }
});

// Pause or resume syncing for one device (a phone's location, the tablet, the TV): it stays linked, but nothing it sends is stored and it is shown offline until resumed.
router.put("/home/devices/:id/standby", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id) || typeof (req.body && req.body.standby) !== "boolean") return res.status(400).json({ error: "Say whether Stashr should be in standby." });
        const standby = req.body.standby;
        const d = await HomeDevice.findOne({ _id: req.params.id, owner: req.rootUser._id, kind: "hub", parent: { $exists: false } });
        if (!d) return res.status(404).json({ error: "Tablet not found." });
        if (d.syncPaused) return res.status(409).json({ error: "Resume syncing before changing tablet mode." });
        if (Boolean(d.standby) === standby) return res.json({ ok: true, standby, online: Boolean(d.online) && home.isOnline(d) });
        await HomeDevice.updateOne({ _id: d._id }, { $set: { standby, ...(standby ? { online: false } : {}) } });
        if (!standby) {
            await HomeDevice.updateOne({ _id: d._id }, { $set: { "commands.$[c].createdAt": new Date(), "commands.$[c].status": "pending" } }, { arrayFilters: [{ "c.status": { $in: ["pending", "sent"] } }] });
        }
        await record({ owner: d.owner, device: d._id, deviceName: d.name, kind: standby ? "standby_on" : "standby_off", text: standby ? `📴 ${d.name}: Stashr mode switched off from the website` : `✅ ${d.name}: Stashr mode switched on from the website` }).catch(() => {});
        return res.json({ ok: true, standby, online: false, applied: Boolean(d.controlSeenAt) && Date.now() - new Date(d.controlSeenAt).getTime() < 45 * 1000 });
    } catch (e) { return fail(res, e, "Could not change tablet mode."); }
});

router.put("/home/devices/:id/sync", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id) || typeof (req.body && req.body.paused) !== "boolean") return res.status(400).json({ error: "Say whether syncing is paused." });
        const paused = req.body.paused;
        const d = await HomeDevice.findOne({ _id: req.params.id, owner: req.rootUser._id, parent: { $exists: false } });
        if (!d) return res.status(404).json({ error: "Device not found." });
        if (Boolean(d.syncPaused) === paused) return res.json({ ok: true, syncPaused: paused });
        const set = { syncPaused: paused };
        if (paused) set.online = false;
        const ids = paused ? [d._id, ...(await HomeDevice.find({ owner: d.owner, parent: d._id }).distinct("_id"))] : [d._id];
        // Turning it off erases what was stored about where it is and when it last reported, so no screen can show an old position or time.
        const update = paused ? { $set: set, $unset: { lastSeen: "", onlineSince: "", "status.location": "", "status.battery": "", "status.charging": "", "status.wifi": "", "status.ip": "" } } : { $set: set };
        await HomeDevice.updateMany({ _id: { $in: ids } }, update);
        await record({ owner: d.owner, device: d._id, deviceName: d.name, kind: paused ? "sync_paused" : "sync_resumed", text: paused ? `Syncing with ${d.name} is paused from the website` : `Syncing with ${d.name} is back on` });
        return res.json({ ok: true, syncPaused: paused });
    } catch (e) { return fail(res, e, "Could not change syncing."); }
});

router.delete("/home/devices/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Device not found." });
        const r = await HomeDevice.deleteOne({ _id: req.params.id, owner: req.rootUser._id });
        if (!r.deletedCount) return res.status(404).json({ error: "Device not found." });
        await HomeDevice.deleteMany({ owner: req.rootUser._id, parent: req.params.id });
        await HomeEvent.deleteMany({ owner: req.rootUser._id, device: req.params.id });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, "Could not remove the device."); }
});

// A device that was linked again under another name: move everything of the old entry (:id) to the one you keep (into), then remove the old one.
router.post("/home/devices/:id/merge", authenticate, writeLimiter, async (req, res) => {
    try {
        const out = await require("../utils/homeMerge").mergeDevices(req.rootUser._id, req.params.id, req.body && req.body.into);
        return res.json({ ok: true, ...out });
    } catch (e) { return fail(res, e, "Could not merge the devices."); }
});

router.post("/home/devices/:id/commands", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Device not found." });
        const device = await HomeDevice.findOne({ _id: req.params.id, owner: req.rootUser._id }).lean();
        if (!device) return res.status(404).json({ error: "Device not found." });
        const command = home.cleanCommand(device.kind, String((req.body && req.body.type) || ""), req.body && req.body.args);
        if (!command) return res.status(400).json({ error: "That command is not allowed for this device." });
        // A call or a link for a family phone goes as a Firebase push (Stashr Location shows a notification to tap); it is not queued.
        if (device.kind === "phone" && home.PUSH_ONLY.has(command.type)) {
            const ok = await require("../utils/phoneCommands").pushCommand(device, command);
            await record({ owner: req.rootUser._id, device: device._id, deviceName: device.name, kind: "command", text: `Sent to ${device.name}: ${command.type}` });
            return ok ? res.status(202).json({ pushed: true }) : res.status(409).json({ error: "Could not reach that phone (no push address; open Stashr Location on it once)." });
        }
        // Asking twice to remove the same movie does not queue it twice.
        const twin = home.DURABLE.has(command.type) && (device.commands || []).find((c) => c.type === command.type && (c.args || {}).name === command.args.name && (c.status === "pending" || c.status === "sent"));
        if (twin) return res.status(202).json({ id: twin.id, queued: true, online: home.isOnline(device) });
        const waiting = (device.commands || []).filter((c) => (c.status === "pending" || c.status === "sent") && !home.DURABLE.has(c.type)).length;
        if (waiting >= home.MAX_COMMANDS) return res.status(429).json({ error: "Too many commands are waiting. Wait for the device to catch up." });
        const entry = { id: new mongoose.Types.ObjectId().toString(), ...command, priority: home.priorityOfCommand(command), status: "pending", result: "", createdAt: new Date() };
        await HomeDevice.updateOne({ _id: device._id }, { $push: { commands: { $each: [entry], $slice: -50 } } });
        await require("../utils/tabletTaskLog").queued(device, entry, "website", `Added ${command.type.replace(/_/g, " ")} from Stashr`).catch((e) => console.warn("[tablet-queue] website enqueue audit failed:", e.message));
        await record({ owner: req.rootUser._id, device: device._id, deviceName: device.name, kind: "command", text: `Sent to ${device.name}: ${command.type}${command.args.name ? " " + command.args.name : ""}` });
        return res.status(202).json({ id: entry.id, queued: home.DURABLE.has(command.type), online: home.isOnline(device) });
    } catch (e) { return fail(res, e, "Could not send the command."); }
});

/**
 * Lock a family phone's screen from here. It goes by Firebase push (instant, kept for 2 minutes at most), and the phone does it
 * only when its owner switched "Remote lock" on in Stashr Location. The answer says exactly what happened: this only says the push
 * was sent; the phone writes status.lock when it has locked (or why it could not), which the page and the app show.
 */
/** A plain reason for a Firebase refusal, never the raw answer (it can name the project). */
function fcmHint(sent) {
    const r = String((sent && sent.reason) || "");
    if (sent && sent.dead) return "its push address is no longer valid: open Stashr Location on it once";
    if (/token HTTP|invalid_grant|auth|JWT|signature|private_key/i.test(r)) return "the Firebase key on the server was refused: it must be the full service-account JSON key (not google-services.json)";
    if (/SENDER_ID_MISMATCH|mismatch/i.test(r)) return "the server's Firebase key is for a different project than the Stashr Location app (it must be project stashr-where)";
    if (/HTTP 403|PERMISSION_DENIED|has not been used|disabled/i.test(r)) return "Firebase refused it: use a key from project stashr-where and make sure the Firebase Cloud Messaging API (V1) is enabled there";
    if (/HTTP 401/.test(r)) return "the Firebase key was refused";
    return "try again in a minute";
}

router.post("/home/devices/:id/lock", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Device not found." });
        const device = await HomeDevice.findOne({ _id: req.params.id, owner: req.rootUser._id }).select("+fcmToken");
        if (!device) return res.status(404).json({ error: "Device not found." });
        if (device.kind !== "phone" || !device.status || device.status.agent !== "stashr-where") return res.status(400).json({ error: "Only a phone running Stashr Location can be locked from here." });
        const fcm = require("../utils/fcm");
        // 501 / 424, not 503 / 502: the apps read 502-504 as "the server is asleep" and would hide this message behind a generic one.
        if (!fcm.enabled()) return res.status(501).json({ error: "Phone push is not set up on this server (no Firebase key), so the lock cannot be sent. Add the Firebase service-account key as STASHR_FIREBASE_KEY on the server." });
        if (!device.fcmToken) return res.status(409).json({ error: `${device.name} has no push address yet. Open Stashr Location on it once.` });
        const sent = await fcm.sendData(device.fcmToken, { type: "lock" }, "120s");
        if (sent.dead) await HomeDevice.updateOne({ _id: device._id }, { $set: { fcmToken: "", fcmSet: false } }).catch(() => {});
        if (!sent.ok) return res.status(424).json({ error: `Firebase did not accept the lock for ${device.name}: ${fcmHint(sent)}.`, detail: process.env.NODE_ENV === "production" ? undefined : sent.reason });
        await record({ owner: req.rootUser._id, device: device._id, deviceName: device.name, kind: "command", text: `Lock sent to ${device.name} (waiting for the phone to confirm)` });
        return res.status(202).json({ ok: true, sent: true, device: device.name, note: "Sent. The phone confirms when it has locked; if its owner has not switched Remote lock on, it will not." });
    } catch (e) { return fail(res, e, "Could not send the lock."); }
});

router.put("/home/devices/:id/lan/:key", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id) || !/^[a-z0-9-]{1,60}$/.test(req.params.key)) return res.status(404).json({ error: "Device not found." });
        const b = req.body || {};
        const label = String(b.label || "").trim().slice(0, 60);
        const room = String(b.room || "").trim().slice(0, 60);
        const person = String(b.person || "").trim().slice(0, 40);
        const tag = home.TAGS.includes(b.tag) ? b.tag : "";
        const mac = b.mac ? (home.okMac(b.mac) ? home.normMac(b.mac) : null) : "";
        if (mac === null) return res.status(400).json({ error: "That MAC address does not look right (like aa:bb:cc:dd:ee:ff)." });
        const r = await HomeDevice.updateOne({ _id: req.params.id, owner: req.rootUser._id, kind: "hub" }, { $set: { ["lanLabels." + req.params.key]: { label, room, person, tag, mac } } });
        if (!r.matchedCount) return res.status(404).json({ error: "Device not found." });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, "Could not save."); }
});

router.get("/home/events", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
        const events = await HomeEvent.find({ owner: req.rootUser._id }).sort({ at: -1 }).limit(limit).lean();
        return res.json({ events: events.map((e) => ({ id: String(e._id), device: e.deviceName, kind: e.kind, text: e.text, at: e.at })) });
    } catch (e) { return fail(res, e, "Could not load events."); }
});

/** "volume up", "open netflix", "status": one sentence in, the command out to the right device. */
router.post("/home/assistant", authenticate, writeLimiter, async (req, res) => {
    try {
        const out = await runSentence(req.rootUser._id, String((req.body && req.body.text) || "").slice(0, 200));
        if (out.error) return res.status(out.status || 400).json({ error: out.error });
        return res.json(out);
    } catch (e) { return fail(res, e, "Could not do that."); }
});

/* ───────── Jarvis (utils/jarvis.js) ───────── */

// The Jarvis panel: is the model ready, and the family phones with a tick for the ones Jarvis may read and control.
router.get("/home/jarvis", authenticate, async (req, res) => {
    try {
        require("../utils/jarvisTts").warm();          // the Jarvis page is open: have the voice ready for the first answer
        res.set("Cache-Control", "no-store");
        const owner = req.rootUser._id;
        const s = await automation.settingsOf(owner);
        const picked = new Set(((s.jarvis || {}).phones || []).map(String));
        const phones = await HomeDevice.find({ owner, kind: "phone" }).lean();
        return res.json({
            enabled: (s.jarvis || {}).enabled !== false,
            replyLang: (s.jarvis || {}).replyLang === "match" ? "match" : "en",
            model: await jarvis.modelStatus(),
            brain: require("../utils/jarvisBrain").status(s),
            proactive: require("../utils/jarvisProactive").settingsOf(s),
            speed: jarvis.speed(),
            phones: phones.map((p) => ({ id: String(p._id), name: p.name, person: p.person || "", app: (p.status || {}).agent === "stashr-where" ? "Stashr Location" : "Stashr app", picked: picked.has(String(p._id)), push: Boolean(p.fcmSet), syncPaused: Boolean(p.syncPaused), lastSeen: p.syncPaused ? null : p.lastSeen || null })),
            tools: jarvis.TOOLS.map((t) => ({ name: t.name, use: t.use, confirm: Boolean(t.confirm), phone: Boolean(t.phone) }))
        });
    } catch (e) { return fail(res, e, "Could not load Jarvis."); }
});

// The master switch: Jarvis on or off on every device at once (each device reads it from its next check-in or answer).
router.put("/home/jarvis/enabled", authenticate, writeLimiter, async (req, res) => {
    try {
        if (typeof (req.body && req.body.enabled) !== "boolean") return res.status(400).json({ error: "Say on or off." });
        const owner = req.rootUser._id;
        await automation.settingsOf(owner);
        await HomeSettings.updateOne({ owner }, { $set: { "jarvis.enabled": req.body.enabled } });
        if (!req.body.enabled) jarvis.pending.delete(String(owner));            // nothing waits for a "yes" while it is off
        return res.json({ ok: true, enabled: req.body.enabled });
    } catch (e) { return fail(res, e, "Could not save."); }
});

// How Jarvis answers: replyLang "en" (always English, the default) or "match" (Hindi / Hinglish answered in Hinglish).
router.put("/home/jarvis/style", authenticate, writeLimiter, async (req, res) => {
    try {
        const lang = req.body && req.body.replyLang;
        if (!["en", "match"].includes(lang)) return res.status(400).json({ error: "replyLang must be en or match." });
        const owner = req.rootUser._id;
        await automation.settingsOf(owner);
        await HomeSettings.updateOne({ owner }, { $set: { "jarvis.replyLang": lang } });
        return res.json({ ok: true, replyLang: lang });
    } catch (e) { return fail(res, e, "Could not save."); }
});

// Which model answers: auto (cloud first until the in-house model has learned enough), local (in-house only) or cloud.
router.put("/home/jarvis/brain", authenticate, writeLimiter, async (req, res) => {
    try {
        const brain = require("../utils/jarvisBrain");
        const mode = String((req.body && req.body.mode) || "");
        if (!brain.MODES.includes(mode)) return res.status(400).json({ error: "Pick auto, local or cloud." });
        const owner = req.rootUser._id;
        await automation.settingsOf(owner);
        await HomeSettings.updateOne({ owner }, { $set: { "jarvis.brain": mode } });
        return res.json({ ok: true, brain: brain.status({ jarvis: { brain: mode } }) });
    } catch (e) { return fail(res, e, "Could not save."); }
});

// The tablet's Jarvis HUD: live tiles (servers from the last 5-minute check, phones now, money this month, bills, next reminder).
router.get("/home/jarvis/hud", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await require("../utils/jarvisProactive").hud(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not load the HUD."); }
});

// Jarvis speaking first on the tablet: on/off, the morning briefing and its time, quiet hours.
router.put("/home/jarvis/proactive", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        const hhmm = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ""));
        for (const k of ["on", "briefing"]) if (typeof b[k] === "boolean") set[`jarvis.proactive.${k}`] = b[k];
        for (const k of ["briefingAt", "quietFrom", "quietTo"]) if (b[k] !== undefined) { if (!hhmm(b[k])) return res.status(400).json({ error: `${k} must be HH:MM.` }); set[`jarvis.proactive.${k}`] = b[k]; }
        if (!Object.keys(set).length) return res.status(400).json({ error: "Nothing to change." });
        const owner = req.rootUser._id;
        await automation.settingsOf(owner);
        await HomeSettings.updateOne({ owner }, { $set: set });
        return res.json({ ok: true, proactive: require("../utils/jarvisProactive").settingsOf(await automation.settingsOf(owner)) });
    } catch (e) { return fail(res, e, "Could not save."); }
});

// The phones Jarvis may use: only this account's own phones are kept.
router.put("/home/jarvis/phones", authenticate, writeLimiter, async (req, res) => {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String).filter(validId).slice(0, MAX_DEVICES) : null;
        if (!ids) return res.status(400).json({ error: "Send the list of phones." });
        const owner = req.rootUser._id;
        const mine = (await HomeDevice.find({ owner, kind: "phone", _id: { $in: ids } }).select("_id").lean()).map((d) => String(d._id));
        await automation.settingsOf(owner);
        await HomeSettings.updateOne({ owner }, { $set: { "jarvis.phones": mine } });
        return res.json({ ok: true, phones: mine });
    } catch (e) { return fail(res, e, "Could not save."); }
});

// The website's Jarvis: the same path as the tablet (rules first, then the model), with a longer wait.
router.post("/home/jarvis/ask", authenticate, writeLimiter, async (req, res) => {
    try {
        const out = await runSentence(req.rootUser._id, String((req.body && req.body.text) || "").slice(0, 300));
        if (out.error) return res.status(out.status || 400).json({ error: out.error });
        return res.json({ by: "rules", ...out });
    } catch (e) { return fail(res, e, "Jarvis could not do that."); }
});

/**
 * Hub commands go to the new Stashr Hub app when there is one (it can play music, run the camera and speed tests);
 * a Wi-Fi scan goes to every tablet.
 */
function hubsFor(owned, type) {
    const hubs = owned.filter((d) => d.kind === "hub");
    if (type === "scan_now") return hubs;
    // An old pairing of a tablet that is gone must never win: the tablet that is online now comes first, then the one seen most recently.
    const now = Date.now();
    const rank = (d) => [(d.status || {}).agent === "stashr-hub" ? 0 : 1, Boolean(d.online) && home.isOnline(d, now) ? 0 : 1, -(d.lastSeen ? new Date(d.lastSeen).getTime() : 0)];
    const best = hubs.slice().sort((a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    return best.slice(0, 1);
}

/** One sentence, from the page, the tablet's microphone or Telegram, to commands. Shared by the routes. */
/** The Jarvis master switch (Smart Home → What is switched on): off = Jarvis answers nowhere (tablet, website, laptop, phones). Telegram's own commands stay. */
const jarvisOn = async (owner) => ((await automation.settingsOf(owner)).jarvis || {}).enabled !== false;
const JARVIS_OFF = "Jarvis is switched off. Turn it on again on the Stashr website: Smart Home, What is switched on, Jarvis.";

async function runSentence(owner, sentence, opts = {}) {
    if (!opts.noJarvis) {
        // The settings are read once here and handed to Jarvis (the on/off switch, the brain, the permissions all come from them).
        const first = await automation.settingsOf(owner);
        if ((first.jarvis || {}).enabled === false) return { reply: JARVIS_OFF, off: true, sent: [] };
        opts = { ...opts, preload: { settings: first } };
    }
    // Jarvis asked "Lock Papa's phone? Say yes": this "yes" / "no" is its answer, not a TV command ("stop", "ok").
    if (!opts.noJarvis && jarvis.answersPending(owner, sentence)) return askJarvis(owner, sentence, opts);
    // "Hey Jarvis, …": the rules below get the request without the name. What speech recognition mishears is put right first.
    const named = jarvis.stripWake(jarvis.fixHeard(sentence));
    if (named !== String(sentence || "").trim()) sentence = named;
    if (!opts.noJarvis && jarvis.wantsJarvis(sentence)) return askJarvis(owner, sentence, opts);
    // A question about the past ("Papa kab nikle kal?", "kal raat tablet kab band hua", "Papa kahan kahan gaya") is answered from the
    // timeline. The devices and settings the rules need are read at the same time (one round trip instead of three in a row).
    const [asked, owned, settings] = await Promise.all([
        require("../utils/homeAsk").answer(owner, sentence).catch(() => null),
        HomeDevice.find({ owner }).lean(),
        opts.preload && opts.preload.settings ? opts.preload.settings : automation.settingsOf(owner)
    ]);
    if (asked) return { reply: asked, sent: [] };
    const scenes = (settings.scenes && settings.scenes.length ? settings.scenes : automation.DEFAULT_SCENES);
    const devices = linkPhones(owned.map((d) => publicDevice(d)));
    const out = assistant.parse(sentence, devices, scenes);
    // The rules did not understand: Jarvis (the model on this server) works out what was meant and which tool to use.
    if (out.unknown && !opts.noJarvis) return askJarvis(owner, sentence, opts);
    if (out.status) return { reply: assistant.statusLine(devices), sent: [] };
    if (out.presence) return { reply: assistant.presenceLine(home.presence(owned.filter((d) => d.kind === "hub"), owned.filter((d) => d.kind === "phone"), Date.now(), settings.homeSpot)), sent: [] };
    if (out.coming) return { reply: automation.comingReply(settings, owned), sent: [] };
    if (out.locate) {
        await HomeSettings.updateOne({ owner }, { $set: { locateUntil: new Date(Date.now() + 90 * 1000) } });
        void require("../utils/phonePush").nudgeOwner(owner, Date.now()).catch(() => {});
        return { reply: "Asking the family phones for a fresh location. A phone that is saving battery answers within a few minutes; ask /coming again then.", sent: [] };
    }
    if (out.today) {
        if (opts.fromHub) return { reply: out.reply, open: "today", sent: [] };
        const target = hubsFor(owned, "show_today")[0];
        const entry = target && await automation.queue(target, "show_today", {});
        return entry ? { reply: out.reply, sent: [{ device: target.name, id: entry.id, type: "show_today" }] } : { error: "The tablet is not added to Stashr Home yet.", status: 400 };
    }
    if (out.scene) {
        const scene = scenes.find((s) => s.id === out.scene);
        const n = await automation.runSteps(owner, owned, scene.steps, `Scene “${scene.name}”`);
        return { reply: n ? out.reply : "That scene has nothing the devices can do right now.", sent: [] };
    }
    if (out.youtube) {
        const tv = owned.find((d) => d.kind === "tv");
        const video = await require("../utils/homeYoutube").firstVideo(out.youtube, { music: out.music });
        const entry = tv && video && await automation.queue(tv, "open_url", { url: video.url });
        if (!entry) return { error: "Could not send that to the TV.", status: 400 };
        return { reply: video.exact ? `Playing “${video.title}” on the TV’s YouTube app.` : `Opening a YouTube search for “${video.title}” on the TV.`, sent: [{ device: tv.name, id: entry.id, type: "open_url" }] };
    }
    if (out.wake !== undefined) {
        const want = String(out.wake || "").toLowerCase();
        for (const hub of owned.filter((d) => d.kind === "hub")) {
            for (const [key, l] of Object.entries(hub.lanLabels || {})) {
                const mac = l.mac || ((hub.lanBook || {})[key] || {}).mac;
                if (!mac || !home.okMac(mac)) continue;
                if (want && !String(l.label || "").toLowerCase().includes(want)) continue;
                const target = hubsFor(owned, "wake")[0];
                const entry = target && await automation.queue(target, "wake", { mac });
                if (entry) return { reply: `Waking ${l.label || mac}.`, sent: [{ device: target.name, id: entry.id, type: "wake" }] };
            }
        }
        return { reply: "Add the computer's MAC address in its Wi-Fi row (Name / room) first, then say “wake <its name>”.", sent: [] };
    }
    const sent = [];
    for (const c of out.commands || []) {
        const targets = c.kind === "hub" ? hubsFor(owned, c.type) : owned.filter((d) => d.kind === c.kind).slice(0, 1);
        for (const target of targets) {
            const waiting = (target.commands || []).filter((x) => x.status === "pending" || x.status === "sent").length;
            if (waiting >= home.MAX_COMMANDS) return { error: "Too many commands are waiting. Wait for the device to catch up.", status: 429 };
            const entry = await automation.queue(target, c.type, c.args);
            if (entry) sent.push({ device: target.name, id: entry.id, type: entry.type });
        }
    }
    return { reply: out.reply, sent };
}

/**
 * Jarvis for one sentence. The tablet waits at most 20 s for an answer, so from the tablet a slow answer is shown there later
 * (an announce), unless the tablet is busy with WhatsApp or LinkedIn right then (a screen popping up would break that run).
 */
async function askJarvis(owner, sentence, opts = {}) {
    const deps = jarvis.realDeps(owner, { preload: opts.preload || {}, rules: (command) => runSentence(owner, command, { ...opts, noJarvis: true, preload: undefined }) });
    const late = async (out) => {
        if (!out || !out.reply) return;
        const owned = await HomeDevice.find({ owner, kind: "hub" }).lean();
        const target = hubsFor(owned, "announce")[0];
        const busy = target && (target.commands || []).some((c) => ["send_wa", "send_whatsapp", "li_apply", "li_search", "job_apply"].includes(c.type) && (c.status === "pending" || c.status === "sent") && Date.now() - new Date(c.createdAt).getTime() < 15 * 60 * 1000);
        if (target && !busy) await automation.queue(target, "announce", { text: out.reply.slice(0, 200), speak: true });
    };
    const timed = opts.fromHub && !opts.onText;           // a streaming talk never needs the "answer later" path
    const out = await jarvis.ask(owner, sentence, { deps, budgetMs: timed ? (opts.hubWaitMs || 17000) : 0, late: timed ? late : null, onText: opts.onText || null, alts: opts.alts || [], source: opts.fromHub ? "tablet" : opts.source || "website", signal: opts.signal || null, spoken: opts.spoken });
    return { sent: [], ...out };
}

/**
 * A talk turn as a stream of JSON lines (the website's and the tablet's talk mode): {"t":"text","text":…} while the answer is
 * being written, so the first sentence can be spoken at once, then {"t":"done", reply, sent, confirm, …}. "no-transform" keeps
 * the gzip layer from holding the lines back.
 */
async function talkStream(res, owner, text, opts = {}) {
    res.status(200).set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const send = (o) => { if (!res.writableEnded && !res.destroyed) { res.write(JSON.stringify(o) + "\n"); if (typeof res.flush === "function") res.flush(); } };
    // The app went away mid-answer (the person talked over Jarvis, or closed the page): the model stops writing at once instead
    // of finishing an answer nobody hears. Actions already running finish; no new ones start.
    const ctl = new AbortController();
    const gone = () => { if (!res.writableEnded) ctl.abort(Object.assign(new Error("client closed"), { name: "AbortError" })); };
    res.on("close", gone);
    let streamed = false;
    try {
        const out = await runSentence(owner, String(text || "").slice(0, 500), { ...opts, signal: ctl.signal, onText: (piece) => { streamed = true; send({ t: "text", text: piece }); } });
        send({ t: "done", ...(out.error ? { reply: out.error, error: true } : out), streamed });
    } catch (e) {
        send({ t: "done", reply: "Jarvis could not do that.", error: true, streamed });
    }
    res.off("close", gone);
    if (!res.writableEnded) res.end();
}
router.talkStream = talkStream;

/** The recogniser's other guesses for the same words (at most 3 short strings): a clear rule in one of them wins. Pure. */
const altsOf = (body) => (Array.isArray(body && body.alts) ? body.alts.filter((a) => typeof a === "string" && a.trim()).slice(0, 3).map((a) => a.slice(0, 300)) : []);
router.altsOf = altsOf;

// `voice: false` (the website's "Silent" switch): the answer is only read, so it may use short lists; otherwise it is spoken.
router.post("/home/jarvis/talk", authenticate, writeLimiter, (req, res) => talkStream(res, req.rootUser._id, req.body && req.body.text, { alts: altsOf(req.body), source: "website", spoken: !(req.body && req.body.voice === false) }));

// Every device in one list (utils/jarvisDevices.js): online or not, battery, what it can do.
router.get("/home/jarvis/devices", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json({ devices: await require("../utils/jarvisDevices").list(req.rootUser._id) }); }
    catch (e) { return fail(res, e, "Could not load the devices."); }
});

// What Jarvis may use (devices and data), switched by the owner.
router.get("/home/jarvis/permissions", authenticate, async (req, res) => {
    try {
        const D = require("../utils/jarvisDevices");
        const p = D.permissionsOf(await automation.settingsOf(req.rootUser._id));
        res.set("Cache-Control", "no-store");
        return res.json({ permissions: D.PERMISSIONS.map(([key, label]) => ({ key, label, on: p[key] })) });
    } catch (e) { return fail(res, e, "Could not load the permissions."); }
});
router.put("/home/jarvis/permissions", authenticate, writeLimiter, async (req, res) => {
    try {
        const D = require("../utils/jarvisDevices");
        const body = req.body || {};
        const set = {};
        for (const [key] of D.PERMISSIONS) if (typeof body[key] === "boolean") set[`jarvis.permissions.${key}`] = body[key];
        if (!Object.keys(set).length) return res.status(400).json({ error: "Nothing to change." });
        await automation.settingsOf(req.rootUser._id);
        await HomeSettings.updateOne({ owner: req.rootUser._id }, { $set: set });
        return res.json({ ok: true, permissions: D.permissionsOf(await automation.settingsOf(req.rootUser._id)) });
    } catch (e) { return fail(res, e, "Could not save the permissions."); }
});

// Jarvis's activity log: the actions it took (the last 100).
router.get("/home/jarvis/activity", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json({ activity: await require("../utils/jarvisDevices").activity(req.rootUser._id, 100) }); }
    catch (e) { return fail(res, e, "Could not load the activity."); }
});

// The laptop link (utils/laptopLink.js): the Stashr tab on the laptop checks in and takes its commands.
router.post("/home/laptop/poll", authenticate, async (req, res) => {
    try {
        const b = req.body || {};
        res.set("Cache-Control", "no-store");
        return res.json({ commands: require("../utils/laptopLink").poll(req.rootUser._id, { battery: b.battery, charging: b.charging, visible: b.visible, name: b.name }), jarvis: { enabled: await jarvisOn(req.rootUser._id) } });
    } catch (e) { return fail(res, e, "Could not check in."); }
});

// Memory: what Jarvis remembers about you (facts), and a fresh conversation.
router.get("/home/jarvis/memory", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await require("../utils/jarvisMemory").overview(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not load the memory."); }
});
router.post("/home/jarvis/memory/forget", authenticate, writeLimiter, async (req, res) => {
    try { return res.json({ forgotten: await require("../utils/jarvisMemory").forget(req.rootUser._id, String((req.body && req.body.what) || "")) }); }
    catch (e) { return fail(res, e, "Could not forget that."); }
});
// A suggested memory ("Is learning Azure", from something he said): kept as a fact, or dropped. { text, keep }
router.post("/home/jarvis/memory/suggested", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        if (typeof b.text !== "string" || !b.text.trim() || typeof b.keep !== "boolean") return res.status(400).json({ error: "Send text and keep (true or false)." });
        const out = await require("../utils/jarvisMemory").decide(req.rootUser._id, b.text.slice(0, 300), b.keep);
        return out.error ? res.status(404).json(out) : res.json(out);
    } catch (e) { return fail(res, e, "Could not change the memory."); }
});

router.post("/home/jarvis/new", authenticate, writeLimiter, async (req, res) => {
    try { await require("../utils/jarvisMemory").clearTalk(req.rootUser._id); return res.json({ ok: true }); }
    catch (e) { return fail(res, e, "Could not start a new conversation."); }
});

/* ───────── a device ───────── */

const agentAuth = async (req, res, next) => {
    const m = /^Bearer (sh_[a-f0-9]{48})$/.exec(req.headers.authorization || "");
    if (!m) return res.status(401).json({ error: "Bad device token." });
    const device = await HomeDevice.findOne({ tokenHash: home.hashToken(m[1]) });
    if (!device) return res.status(401).json({ error: "Bad device token." });
    req.device = device;
    next();
};

/**
 * One report from a device, whether it came itself or through the tablet. Stores the status, notes what changed
 * (on, standby, a movie added, a device joined the Wi-Fi), settles the results of earlier commands and hands out new
 * ones. `seenAt` is when the device really spoke, which for a TV behind the tablet is a moment ago.
 * Returns { error } or { commands }.
 */
async function ingest(d, body, seenAt = new Date()) {
    const now = seenAt, prev = d.status || {};
    const wasOnline = Boolean(d.online) && home.isOnline(d, now.getTime());
    const base = { owner: d.owner, device: d._id, deviceName: d.name };

    // The device is switching itself off (TV standby): show it as off at once instead of after a timeout.
    if (body.leaving === true) {
        await HomeDevice.updateOne({ _id: d._id }, { $set: { online: false, "status.screen": "off" } });
        if (wasOnline) await record({ ...base, kind: "offline", text: `${d.name} switched off`, notify: true });
        return { commands: [] };
    }

    const status = home.cleanStatus(body.status);
    if (!status) return { error: "Status is missing or too big." };

    const set = { lastSeen: now, online: true };
    if (!wasOnline) set.onlineSince = now;
    // Back after being away a while: a minute's warm-up before any screen job (safe mode, utils/home.js handOut).
    if (!wasOnline && d.kind === "hub" && d.lastSeen && now.getTime() - new Date(d.lastSeen).getTime() >= home.AWAY_MS) set.warmUntil = new Date(now.getTime() + home.WARMUP_MS);
    const events = [];
    if (d.kind === "hub" && status.wifi && status.wifi.bssid) void require("../utils/homeMap").noteAp(d, status.wifi.bssid, now.getTime());

    if (d.kind === "hub") {
        const labels = { ...(d.lanLabels || {}) };
        const merged = home.mergeLan(d.lanBook || {}, status.lan, labels, now.getTime());
        void require("../utils/lanSnap").keep(d.owner, d._id, merged.book, now.getTime());     // the history of what was on the Wi-Fi, for training later
        // A device that now reports its name moves from its IP key to its name key: so does your label.
        for (const m of merged.moves || []) if (labels[m.from] && !labels[m.to]) { labels[m.to] = labels[m.from]; delete labels[m.from]; }
        if ((merged.moves || []).length) set.lanLabels = labels;
        set.lanBook = merged.book;
        const settings = await automation.settingsOf(d.owner);
        const local = automation.localParts(now.getTime(), (settings && settings.timezone) || "Asia/Kolkata");
        events.push(...automation.lanAlerts(merged.events, labels, settings, local));
        status.lanCount = Object.values(merged.book).filter((x) => x.up).length;
        delete status.lan;
        // An internet speed test the tablet ran since its last report.
        const sp = status.speed;
        if (sp && sp.at && sp.at !== (prev.speed && prev.speed.at) && Number.isFinite(Number(sp.down))) {
            await HomeSpeed.create({ owner: d.owner, device: d._id, at: new Date(Number(sp.at) || now), down: Math.round(Number(sp.down) * 10) / 10, up: Math.round(Number(sp.up || 0) * 10) / 10, ping: Math.round(Number(sp.ping || 0)), server: String(sp.server || "").slice(0, 60) });
        }
    } else if (d.kind === "tv") {
        events.push(...home.diffMovies(prev, status));
        const up = status.upload || {};
        if (up.lastAt && up.lastName && up.lastAt !== (prev.upload && prev.upload.lastAt)) events.push({ kind: "upload", text: `Uploaded to the USB drive: ${up.lastName}` });
    }
    set.status = status;
    await HomeDevice.updateOne({ _id: d._id }, { $set: set });

    // Online / on / standby: what you asked to be told about the TV.
    if (d.kind === "tv") {
        const screenOn = status.screen !== "off", wasScreenOn = prev.screen !== "off";
        if (!wasOnline) events.push({ kind: "online", text: screenOn ? `${d.name} is on` : `${d.name} is connected (standby)`, notify: screenOn });
        else if (screenOn && !wasScreenOn) events.push({ kind: "online", text: `${d.name} turned on`, notify: true });
        else if (!screenOn && wasScreenOn) events.push({ kind: "standby", text: `${d.name} went to standby`, notify: true });
    } else if (!wasOnline && d.kind === "hub") {
        events.push({ kind: "online", text: `${d.name} is back online`, notify: true });
    }
    // Every small change at home reaches Telegram: movies, uploads, devices joining or leaving, TV on/standby.
    const LOUD = new Set(["movie_added", "movie_removed", "upload", "paired", "unpaired"]);
    for (const e of events.slice(0, 30)) await record({ ...base, ...e, notify: e.notify === undefined ? LOUD.has(e.kind) : e.notify });
    // Things the tablet noticed while the server could not be reached (local mode), with the time they happened.
    if (d.kind === "hub" && Array.isArray(body.localEvents)) {
        const nowMs = now.getTime();
        for (const le of body.localEvents.slice(0, 100)) {
            if (!le || !["arrived", "left", "camera", "local"].includes(le.kind) || typeof le.text !== "string" || !le.text.trim()) continue;
            const at = Number(le.at);
            if (!Number.isFinite(at) || at > nowMs + 60000 || at < nowMs - 3 * 24 * 3600 * 1000) continue;
            await record({ ...base, kind: le.kind === "local" ? "local" : le.kind, text: `(offline mode) ${le.text.trim().slice(0, 250)}`, at: new Date(at) });
        }
    }
    // The TV's USB drive lists what it holds; complete copies of Drive movies can be cleared from Drive.
    if (d.kind === "tv") void movies.settle(d.owner, status.movies);

    if (d.kind === "phone" && status.location) void automation.settingsOf(d.owner).then(async (st) => { const all = await HomeDevice.find({ owner: d.owner }).lean(); if ((st.places || []).length) await automation.geoTick(d.owner, Date.now(), st, all); if (status.agent !== "stashr-where") await automation.etaTick(d.owner, Date.now(), st, all); }).catch(() => {});

    // Results of earlier commands. A command the device asked to retry waits for its next report, so it is not bounced straight back.
    const retried = new Set();
    for (const a of (Array.isArray(body.acks) ? body.acks.slice(0, 20) : [])) {
        if (!a || typeof a.id !== "string") continue;
        // The Wi-Fi motion test takes two minutes: its result goes to the timeline and to Telegram when it arrives.
        const ran = (d.commands || []).find((c) => c.id === a.id && c.type === "wifi_motion_test" && (c.status === "pending" || c.status === "sent"));
        if (ran) await record({ owner: d.owner, device: d._id, deviceName: d.name, kind: "wifi_test", text: `📡 ${String(a.message || "").slice(0, 200)}`, notify: false });
        // A removal that cannot happen yet ("Retry: ...", e.g. the movie is still being prepared) goes back in the queue; a movie that
        // is already gone counts as removed.
        const durable = (d.commands || []).find((c) => c.id === a.id && home.DURABLE.has(c.type));
        const msg = String(a.message || "").slice(0, 200);
        let status = a.ok ? "done" : "failed", result = msg;
        if (durable && !a.ok && /^retry/i.test(msg)) { status = "pending"; retried.add(a.id); }
        else if (durable && !a.ok && /not on this tv/i.test(msg)) { status = "done"; result = "Already gone from the TV"; }
        await HomeDevice.updateOne({ _id: d._id }, {
            $set: status === "pending"
                ? { "commands.$[c].status": "pending", "commands.$[c].result": msg }
                : { "commands.$[c].status": status, "commands.$[c].result": result, "commands.$[c].doneAt": new Date() }
        }, { arrayFilters: [{ "c.id": a.id, "c.status": { $in: ["pending", "sent"] } }] });
        await require("../utils/tabletTaskLog").transition(d._id, a.id, status === "pending" ? "queued" : status, {
            result: status === "done" ? result : msg,
            note: status === "pending" ? `Tablet requested a retry: ${msg}` : status === "done" ? `Completed: ${msg}` : `Failed: ${msg}`
        }).catch((e) => console.log("[tablet-queue] ack audit failed:", e.message));
        // A WhatsApp group message (a place's "reached office"): what the tablet answered goes to the timeline, so a message that
        // did not go out is never silent.
        const grp = (d.commands || []).find((c) => c.id === a.id && c.type === "send_whatsapp" && (c.status === "pending" || c.status === "sent"));
        if (grp) {
            const to = grp.args && grp.args.group;
            await record(a.ok
                ? { owner: d.owner, device: d._id, deviceName: d.name, kind: "place_sent", text: `✅ WhatsApp sent to ${to}: “${String((grp.args && grp.args.text) || "").slice(0, 80)}”.` }
                : { owner: d.owner, device: d._id, deviceName: d.name, kind: "place_failed", notify: true, text: `❌ WhatsApp to ${to} was not sent: ${String(a.message || "the tablet gave no reason").slice(0, 160)}.` }).catch(() => {});
        }
        // A WhatsApp send: the tablet's answer decides whether the message counts as sent.
        if (d.kind === "hub") await waSender.onAck(d, a).catch((e) => console.log("[wa] ack failed:", e.message));
        if (d.kind === "hub") await require("../utils/linkedin").onAck(d, a).catch((e) => console.log("[linkedin] ack failed:", e.message));
    }

    // A command that went out but never reached the tablet goes out again. The answer carrying it can be lost (the tablet gives up
    // on a slow answer after 45 s, e.g. while Jarvis keeps the server busy) after the command was already marked sent; it then sat
    // as "sent" until it timed out, and LinkedIn and WhatsApp waited behind it. The tablet lists the commands it received ("got");
    // one sent a while ago that it does not list never arrived.
    if (Array.isArray(body.got)) {
        const got = new Set(body.got.slice(0, 300).map(String));
        const before = await HomeDevice.findById(d._id).select("commands").lean();
        const lost = (before.commands || []).filter((c) => c.status === "sent" && !got.has(c.id) && c.sentAt && Date.now() - new Date(c.sentAt).getTime() > REDELIVER_MS).map((c) => c.id);
        if (lost.length) {
            await HomeDevice.updateOne({ _id: d._id }, { $set: { "commands.$[c].status": "pending" } }, { arrayFilters: [{ "c.status": "sent", "c.id": { $in: lost } }] });
            await Promise.all(lost.map((commandId) => require("../utils/tabletTaskLog").transition(d._id, commandId, "queued", { note: "Tablet did not confirm receipt; returned to queue" }).catch(() => null)));
            console.log(`[home] ${d.name}: ${lost.length} command(s) never reached it, sending again`);
        }
    }

    // New commands go out once: pending becomes sent.
    const fresh = await HomeDevice.findById(d._id).select("commands").lean();
    // Safe mode (utils/home.js handOut): screen jobs one at a time, none in the first minute after the tablet is back online.
    const out = (d.kind === "hub"
        ? home.handOut(fresh.commands, { warmUntil: set.warmUntil || d.warmUntil, now: now.getTime(), skip: retried })
        : (fresh.commands || []).filter((c) => c.status === "pending" && !retried.has(c.id))).map((c) => ({ id: c.id, type: c.type, args: c.args }));
    if (out.length) {
        const sentAt = new Date();
        await HomeDevice.updateOne({ _id: d._id }, { $set: { "commands.$[c].status": "sent", "commands.$[c].sentAt": sentAt } }, { arrayFilters: [{ "c.status": "pending", "c.id": { $in: out.map((c) => c.id) } }] });
        await Promise.all(out.map((command) => require("../utils/tabletTaskLog").transition(d._id, command.id, "sent", { at: sentAt, note: "Sent to tablet on check-in" }).catch(() => null)));
    }
    // The WhatsApp messages among them now count as "received by the tablet" on the sender's timeline.
    if (d.kind === "hub") await waSender.onDelivered(out.filter((c) => c.type === "send_wa").map((c) => c.id)).catch(() => {});
    // Every device learns the Jarvis master switch from its check-in (the tablet stops listening for "Hey Jarvis" when off).
    const jarvisEnabled = d.kind === "tv" ? undefined : await jarvisOn(d.owner).catch(() => true);
    return { commands: out, ...(jarvisEnabled === undefined ? {} : { jarvis: { enabled: jarvisEnabled } }) };
}

const MAX_CHILDREN = 3;

/* ───────── movies from Google Drive to the TV's USB drive ───────── */

router.get("/home/movies/settings", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const [connections, settings] = await Promise.all([movies.connectionsOf(req.rootUser._id), MovieSettings.findOne({ owner: req.rootUser._id }).lean()]);
        const ctx = settings && settings.folderId ? await movies.context(req.rootUser._id) : null;
        let waiting = null, error = null, needsReconnect = false;
        const RECONNECT = "Google refused the saved Drive connection, so the TV cannot copy movies. Press Reconnect Google Drive below.";
        if (ctx && !ctx.missing) {
            // The TV downloads with the saved login itself, so check that login now, not only when a list call fails.
            if (!(await movies.loginWorks(ctx))) { needsReconnect = true; error = RECONNECT; }
            else { try { waiting = (await movies.list(ctx)).map((f) => ({ name: f.name, size: f.size })); } catch (e) { error = e.message; if (/HTTP 40[13]/.test(e.message)) { needsReconnect = true; error = RECONNECT; } } }
        }
        else if (ctx && ctx.missing) error = "The chosen Google account is not connected any more.";
        return res.json({
            connections,
            settings: { connectionId: (settings && settings.connectionId) || "", folderId: (settings && settings.folderId) || "", deleteAfterSync: Boolean(settings && settings.deleteAfterSync) },
            canDelete: Boolean(ctx && ctx.canDelete), waiting, error, needsReconnect, lastDelete: (settings && settings.lastDelete) || null
        });
    } catch (e) { return fail(res, e, "Could not load the movie settings."); }
});

router.put("/home/movies/settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        const folderId = movies.folderIdFrom(b.folder);
        if (!folderId) return res.status(400).json({ error: "Paste the Drive folder's link." });
        const connections = await movies.connectionsOf(req.rootUser._id);
        const connection = connections.find((c) => c.id === String(b.connectionId || "")) || (connections.length === 1 ? connections[0] : null);
        if (!connection) return res.status(400).json({ error: connections.length ? "Pick a Google account." : "Connect Google Drive first (the button in Movies from Google Drive)." });
        const deleteAfterSync = b.deleteAfterSync === true;
        if (deleteAfterSync && !connection.canDelete) return res.status(400).json({ error: "This Google connection can only read Drive. Reconnect it with full Drive access to delete movies after they reach the TV." });
        await MovieSettings.updateOne({ owner: req.rootUser._id }, { $set: { connectionId: connection.id, folderId, deleteAfterSync } }, { upsert: true });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, "Could not save the movie settings."); }
});

// The TV gets what it needs to download movies from Google itself (the server no longer carries the movie bytes).
router.get("/home/movies/grant", agentLimiter, async (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        const ctx = await movies.context(req.device.owner);
        if (!ctx || ctx.missing) return res.status(404).json({ error: "no movie folder" });
        return res.json(movies.grant(ctx));
    } catch (e) { return fail(res, e, "Could not prepare the movie download."); }
});

/** The TV that reports through the tablet becomes a device of its own the first time it is seen. */
async function childOf(hub, key, name) {
    if (!/^[a-z0-9]{1,20}$/.test(key)) return null;
    let child = await HomeDevice.findOne({ owner: hub.owner, parent: hub._id, childKey: key });
    if (child) return child;
    if (await HomeDevice.countDocuments({ parent: hub._id }) >= MAX_CHILDREN) return null;
    return HomeDevice.create({ owner: hub.owner, parent: hub._id, childKey: key, kind: "tv", name: String(name || "TV").trim().slice(0, 60) || "TV" });
}

// The location app's widget: the same reminders as /reminder in Telegram (utils/reminders.js), sent with the device token.
const reminders = require("../utils/reminders");
router.get("/home/agent/reminders/contacts", agentLimiter, (req, res, next) => agentAuth(req, res, next), (req, res) => {
    res.json({ contacts: reminders.CONTACTS.map((c) => ({ key: c.key, name: c.name })) });
});
router.post("/home/agent/reminders", agentLimiter, (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        const b = req.body || {};
        const r = await reminders.createScheduled(req.device.owner, { contact: b.contact, text: b.text, when: b.when }, req.device.name || "widget", "widget");
        if (r.error) return res.status(400).json({ error: r.error });
        res.status(201).json({ id: String(r.reminder._id), name: r.reminder.name, dueAt: r.reminder.dueAt });
    } catch (e) { res.status(500).json({ error: "Could not save the reminder." }); }
});

// Tablet mode, switched on the tablet: it goes quiet (shown offline, no "disconnected" alert) and its commands wait. Switching it back
// off restarts the 10-minute clock of every waiting command, so nothing queued meanwhile is given up on before the tablet takes it.
router.post("/home/agent/control", agentLimiter, (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        const d = req.device;
        if (d.kind !== "hub") return res.status(403).json({ error: "Control polling is only for the home tablet." });
        const now = new Date();
        await HomeDevice.updateOne({ _id: d._id }, { $set: { controlSeenAt: now, ...(d.standby ? { online: false } : {}) } });
        res.set("Cache-Control", "no-store");
        return res.json({ ok: true, standby: Boolean(d.standby), syncPaused: Boolean(d.syncPaused), serverTime: now.toISOString() });
    } catch (e) { return fail(res, e, "Could not check tablet mode."); }
});

router.post("/home/agent/standby", agentLimiter, (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        const d = req.device, on = Boolean(req.body && req.body.on);
        await HomeDevice.updateOne({ _id: d._id }, { $set: { standby: on, controlSeenAt: new Date(), ...(on ? { online: false } : {}) } });
        if (!on) {
            await HomeDevice.updateOne({ _id: d._id }, { $set: { "commands.$[c].createdAt": new Date(), "commands.$[c].status": "pending" } }, { arrayFilters: [{ "c.status": { $in: ["pending", "sent"] } }] });
        }
        if (Boolean(d.standby) !== on) await record({ owner: d.owner, device: d._id, deviceName: d.name, kind: on ? "standby_on" : "standby_off", text: on ? `📴 ${d.name} is in tablet mode: Stashr work waits until it is back` : `✅ ${d.name} is back on Stashr: waiting work runs now` }).catch(() => {});
        return res.json({ ok: true, standby: on });
    } catch (e) { return fail(res, e, "Could not change tablet mode."); }
});

router.post("/home/agent/report", agentLimiter, (req, res, next) => agentAuth(req, res, next), async (req, res) => {
    try {
        const d = req.device, body = req.body || {};
        // A web-requested standby is authoritative: switch to control-only polling and keep all work queued on the server.
        if (d.kind === "hub" && d.standby) {
            const now = new Date();
            await HomeDevice.updateOne({ _id: d._id }, { $set: { online: false, controlSeenAt: now } });
            return res.json({ ok: true, standby: true, commands: [], childCommands: {}, serverTime: now.toISOString() });
        }
        // Paused from the website: nothing is stored and no commands go out. The device keeps asking now and then, so it notices when syncing is back on.
        if (d.syncPaused) return res.json({ ok: true, paused: true, commands: [], childCommands: {}, serverTime: new Date().toISOString() });
        const own = await ingest(d, body);
        if (own.error) return res.status(400).json({ error: own.error });

        // The tablet carries the TV's reports: each is stored as a device of its own, and the TV's commands come back here.
        const childCommands = {};
        if (d.kind === "hub" && Array.isArray(body.children)) {
            for (const c of body.children.slice(0, MAX_CHILDREN)) {
                if (!c || typeof c !== "object") continue;
                const key = String(c.key || ""), status = c.status && typeof c.status === "object" ? c.status : null;
                const child = await childOf(d, key, c.name || (status && status.deviceName));
                if (!child) continue;
                const ago = Math.min(Math.max(Number(c.seenAgoMs) || 0, 0), 10 * 60 * 1000);
                const r = await ingest(child, { status, leaving: c.leaving === true, acks: c.acks }, new Date(Date.now() - ago));
                childCommands[key] = r.commands || [];
            }
        }
        const out = { ok: true, commands: own.commands, childCommands, serverTime: new Date().toISOString(), ...(own.jarvis ? { jarvis: own.jarvis } : {}) };
        // The key for the tablet's local mode (tablet and TV talk to each other on the home Wi-Fi when the server is unreachable).
        if (d.kind === "hub" || d.kind === "tv") out.local = { key: await automation.localKeyOf(d.owner), port: 8765 };
        // Who is home (the tablet's PIN can follow a phone: locked while that phone is away, open while it is home).
        if (d.kind === "hub") out.presence = await presenceOf(d.owner).catch(() => []);
        return res.json(out);
    } catch (e) { return fail(res, e, "Could not save the report."); }
});

/** Each family phone: home, away or coming, from its last location (utils/phoneNow.js). Cheap: two reads, no network. */
async function presenceOf(owner, now = Date.now()) {
    const settings = await automation.settingsOf(owner);
    const phones = await require("../utils/dailyModelStore").phonesNow(owner, { settings, tz: settings.timezone || "Asia/Kolkata", now });
    return phones.map((p) => ({ name: p.name || p.person, person: p.person, state: p.state, km: p.distanceKm ?? null, ageMin: p.fixAgeMin ?? null, wifi: Boolean(p.wifi) }));
}

router.agentAuth = agentAuth;
router.presenceOf = presenceOf;
router.publicDevice = publicDevice;
router.linkPhones = linkPhones;
router.ingest = ingest;
router.runSentence = runSentence;
router.hubsFor = hubsFor;
module.exports = router;
