import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useVault } from "../../state/vault";
import {
  getHomeDevices, getHomeEvents, getHomeSettings, getJarvis,
  getServerManager, getServerLive, getAiManager,
  getWaOverview, getSmsOverview, getLinkedIn,
  getExpenses, getBillsDue, getVehicles, getReminderBoard,
  getTelegram, getShineCrmSummary, getShineCrmSources, getPhotoCloudDashboard, getGmailStatements,
  getRoomLive, getRenderOpsStatus
} from "../../api/client";
import { sectionCounts } from "../../lib/vaultView";
import { attentionItems, greeting, projectSummary } from "../../lib/dashboard";
import {
  Arrow, Refresh, HeartLine as HomeIcon, ShieldCheck, Folder, Globe,
  Clock, Alert, Grid, KeyLine, Star, User, Gear, LockLine
} from "../../Components/Icons/Icons";
import "./Dashboard.css";

const number = (...values) => {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};
const safeArray = (value) => Array.isArray(value) ? value : [];
const money = (value) => value === null ? "—" : new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0
}).format(value);
const compact = (value) => value === null ? "—" : new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const timeAgo = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const mins = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return mins + "m ago";
  if (mins < 1440) return Math.floor(mins / 60) + "h ago";
  return Math.floor(mins / 1440) + "d ago";
};
const statusTone = (tone) => tone === "good" ? "is-good" : tone === "bad" ? "is-bad" : tone === "warn" ? "is-warn" : "is-muted";

function MetricCard({ icon: Icon, label, value, detail, tone = "neutral", to }) {
  const content = (
    <>
      <span className={"ov-metric__icon " + statusTone(tone)}>{Icon ? <Icon size={19} /> : <Grid size={19} />}</span>
      <span className="ov-metric__copy">
        <span className="ov-metric__label">{label}</span>
        <strong>{value}</strong>
        <small>{detail}</small>
      </span>
      {to ? <Arrow size={15} /> : null}
    </>
  );
  return to
    ? <Link className={"ov-metric " + statusTone(tone)} to={to}>{content}</Link>
    : <div className={"ov-metric " + statusTone(tone)}>{content}</div>;
}

function StatusPill({ children, tone = "neutral" }) {
  return <span className={"ov-pill " + statusTone(tone)}><i />{children}</span>;
}

function SummaryRow({ label, value, detail, tone = "neutral", to }) {
  const inner = (
    <>
      <span className="ov-row__main">
        <strong>{label}</strong>
        {detail ? <small>{detail}</small> : null}
      </span>
      <span className={"ov-row__value " + statusTone(tone)}>{value}</span>
      {to ? <Arrow size={13} /> : null}
    </>
  );
  return to ? <Link className="ov-summary-row" to={to}>{inner}</Link> : <div className="ov-summary-row">{inner}</div>;
}

function OverviewCard({ id, title, subtitle, icon: Icon, to, className = "", children }) {
  return (
    <section id={id} className={"ov-card " + className}>
      <header className="ov-card__head">
        <span className="ov-card__icon">{Icon ? <Icon size={18} /> : <Grid size={18} />}</span>
        <span className="ov-card__heading">
          <strong>{title}</strong>
          {subtitle ? <small>{subtitle}</small> : null}
        </span>
        {to ? <Link className="ov-card__link" to={to} aria-label={"Open " + title}><Arrow size={15} /></Link> : null}
      </header>
      <div className="ov-card__body">{children}</div>
    </section>
  );
}

function EmptyModule({ label = "Summary unavailable" }) {
  return <p className="ov-empty-module">{label}</p>;
}

/** Stashr-wide command centre. Queue records and tablet task counters intentionally do not belong on this page. */
export default function Dashboard() {
  const { profile, items = [], trash = [], health = {}, breaches = {}, projects = [] } = useVault();
  const firstName = (profile?.name || "").trim().split(/\s+/)[0];
  const isAdmin = Boolean(profile?.isAdmin);
  const photosEnabled = Boolean(profile?.features?.photos);
  const vaultCounts = useMemo(() => sectionCounts(items, trash), [items, trash]);
  const projectStats = useMemo(() => projectSummary(projects || [], 3), [projects]);
  const breachChecked = Object.keys(breaches || {}).length > 0;
  const vaultAttention = useMemo(() => attentionItems(health, { breachChecked }), [health, breachChecked]);

  const [snapshot, setSnapshot] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [clock, setClock] = useState(new Date());

  const loadOverview = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);

    const calls = [
      ["home", () => getHomeDevices()],
      ["homeEvents", () => getHomeEvents(12)],
      ["homeSettings", () => getHomeSettings()],
      ["roomModel", () => getRoomLive()],
      ["jarvis", () => getJarvis()],
      ["wa", () => getWaOverview()],
      ["sms", () => getSmsOverview()],
      ["jobs", () => getLinkedIn()],
      ["expenses", () => getExpenses()],
      ["bills", () => getBillsDue(30)],
      ["vehicles", () => getVehicles()],
      ["reminders", () => getReminderBoard()],
      ["telegram", () => getTelegram()],
      ["gmail", () => getGmailStatements()]
    ];

    if (isAdmin) {
      calls.push(
        ["servers", () => getServerManager()],
        ["serverLive", () => getServerLive()],
        ["ai", () => getAiManager()],
        ["crm", () => getShineCrmSummary()],
        ["crmSources", () => getShineCrmSources()],
        ["renderOps", () => getRenderOpsStatus()]
      );
    }
    if (photosEnabled) calls.push(["photos", () => getPhotoCloudDashboard()]);

    const results = await Promise.all(calls.map(async ([key, request]) => {
      try {
        return [key, { ok: true, value: await request() }];
      } catch (error) {
        return [key, { ok: false, message: error?.response?.data?.error || error?.message || "Unavailable" }];
      }
    }));

    setSnapshot(Object.fromEntries(results));
    setUpdatedAt(new Date());
    setLoading(false);
    setRefreshing(false);
  }, [isAdmin, photosEnabled]);

  useEffect(() => {
    void loadOverview(false);
    const refreshTimer = window.setInterval(() => void loadOverview(true), 120000);
    const clockTimer = window.setInterval(() => setClock(new Date()), 30000);
    return () => {
      window.clearInterval(refreshTimer);
      window.clearInterval(clockTimer);
    };
  }, [loadOverview]);

  const read = (key) => snapshot[key]?.ok ? snapshot[key].value : null;
  const home = read("home");
  const events = safeArray(read("homeEvents")?.events);
  const rawSettings = read("homeSettings");
  const homeSettings = rawSettings?.settings || rawSettings || {};
  const roomModel = read("roomModel");
  const renderOps = read("renderOps");
  const jarvis = read("jarvis");
  const wa = read("wa");
  const sms = read("sms");
  const jobs = read("jobs");
  const expenses = read("expenses");
  const bills = read("bills");
  const vehicles = read("vehicles");
  const reminders = read("reminders");
  const telegram = read("telegram");
  const gmail = read("gmail");
  const servers = read("servers");
  const serverLive = read("serverLive");
  const ai = read("ai");
  const crm = read("crm");
  const crmSources = read("crmSources");
  const photos = read("photos");

  const devices = safeArray(home?.devices);
  const people = safeArray(home?.people);
  const onlineDevices = devices.filter((device) => device.online === true);
  const atHome = people.filter((person) => person.home === true);
  const away = people.filter((person) => person.home === false);
  const hubs = devices.filter((device) => device.kind === "hub");
  const tvs = devices.filter((device) => device.kind === "tv");
  const phoneDevices = devices.filter((device) => device.kind === "phone");
  const activeSchedules = safeArray(homeSettings.schedules).filter((entry) => entry && entry.enabled !== false);
  const activeScenes = safeArray(homeSettings.scenes).filter((entry) => entry && entry.enabled !== false);
  const roomStats = roomModel?.summary || {};
  const freshRoomLocations = safeArray(roomModel?.phones).filter((phone) => phone.current?.fresh && phone.current?.name);
  const automationFlags = [
    homeSettings.brief?.enabled, homeSettings.weekly?.enabled,
    homeSettings.camera?.auto, homeSettings.history?.enabled,
    homeSettings.modelDriven?.on, homeSettings.eta?.enabled
  ].filter(Boolean).length;
  const automationCount = activeSchedules.length + automationFlags;

  const waSheets = safeArray(wa?.sheets);
  const waSentToday = number(wa?.sentToday, ...waSheets.map((sheet) => sheet.sentToday).filter((value) => value !== undefined));
  const waPending = waSheets.reduce((total, sheet) => total + (number(sheet.counts?.pending) || 0), 0);
  const waFailed = waSheets.reduce((total, sheet) => total + (number(sheet.counts?.failed) || 0), 0);
  const smsDevices = safeArray(sms?.devices || sms?.phones || sms?.senders);
  const smsSenders = smsDevices.filter((device) => device.enabled !== false && device.role !== "ggnhome");
  const smsSentFromPhones = smsSenders.reduce((total, device) => total + (number(device.sentToday) || 0), 0);
  const smsSentToday = number(sms?.sentToday, sms?.todaySent, sms?.today?.sent, sms?.stats?.today?.sent, sms?.summary?.todaySent, smsSenders.length ? smsSentFromPhones : null);
  const smsOnline = smsSenders.filter((device) => device.online === true).length;

  const liCounts = jobs?.counts || {};
  const nkCounts = jobs?.naukriCounts || {};
  const jobsApplied = (number(liCounts.applied) || 0) + (number(nkCounts.applied) || 0);
  const jobsWaiting = (number(liCounts.needs_answer) || 0) + (number(nkCounts.needs_answer) || 0);
  const jobsFailed = (number(liCounts.failed) || 0) + (number(nkCounts.failed) || 0);
  const jobsFound = (number(liCounts.found) || 0) + (number(liCounts.queued) || 0) +
    (number(nkCounts.found) || 0) + (number(nkCounts.queued) || 0);

  const expenseTotals = expenses?.totals || {};
  const spent = number(expenseTotals.debit);
  const income = number(expenseTotals.credit);
  const net = number(expenseTotals.net);
  const flaggedExpenses = number(expenseTotals.flagged, expenses?.flaggedTotal);
  const dueBills = safeArray(bills?.due);
  const overdueBills = dueBills.filter((bill) => bill.state === "overdue");
  const billsToday = dueBills.filter((bill) => bill.state === "today");
  const dueAmount = dueBills.reduce((total, bill) => total + (number(bill.amount) || 0), 0);

  const reminderRows = safeArray(reminders?.reminders);
  const pendingReminders = reminderRows.filter((row) => ["scheduled", "sending"].includes(row.status));
  const vehicleAttention = safeArray(vehicles?.attention);
  const crmTotal = number(crm?.active, crm?.total);
  const crmStages = safeArray(crm?.stages);
  const crmNew = crmStages.filter((stage) => /new|inbox|fresh/i.test(stage.status || "")).reduce((n, stage) => n + (number(stage.count) || 0), 0);
  const crmSourceRows = safeArray(crmSources?.sources);
  const crmSyncErrors = crmSourceRows.filter((source) => source.enabled !== false && source.lastError).length;
  const lastCrmSync = crmSourceRows.map((source) => source.lastSyncedAt || source.lastCheckedAt).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;

  const photoConnections = safeArray(photos?.connections);
  const connectedPhotos = photoConnections.filter((connection) => connection.oauthMode === "connected" || connection.status === "connected");
  const photoItems = safeArray(photos?.media || photos?.items);
  const photoJobs = safeArray(photos?.jobs);
  const photoFailed = photoJobs.filter((job) => ["failed", "blocked"].includes(job.status)).length;

  const serverRows = safeArray(servers?.servers);
  const serverUp = serverRows.filter((server) =>
    server.up === true || server.online === true || server.ok === true || server.healthy === true ||
    server.status === "ok" || server.status === "healthy" ||
    server.health?.status === "ok" || server.health?.status === "healthy"
  ).length;
  const modelInstalled = safeArray(ai?.local?.models);
  const modelLoaded = safeArray(ai?.local?.loaded);
  const activeGroq = safeArray(ai?.groq?.services).filter((service) => service.status === "ready" || service.status === "online" || service.status === "healthy").length;
  const serverHealth = serverRows.length ? (serverUp === serverRows.length ? "Healthy" : serverUp > 0 ? "Partial" : "Attention") : "Not configured";
  const aiHealth = ai?.local?.reachable ? "Online" : "Unavailable";
  const jarvisEnabled = jarvis ? jarvis.enabled !== false : null;
  const telegramConnected = telegram?.connected === true || telegram?.status === "connected";

  const attention = [];
  if (health?.weak) attention.push({ id: "weak", label: health.weak + " weak vault password" + (health.weak === 1 ? "" : "s"), to: "/security-center", tone: "warn" });
  if (health?.reused) attention.push({ id: "reused", label: health.reused + " reused vault password" + (health.reused === 1 ? "" : "s"), to: "/security-center", tone: "warn" });
  if (health?.breached) attention.push({ id: "breached", label: health.breached + " password breach alert" + (health.breached === 1 ? "" : "s"), to: "/security-center", tone: "bad" });
  if (overdueBills.length) attention.push({ id: "bills", label: overdueBills.length + " overdue bill" + (overdueBills.length === 1 ? "" : "s"), to: "/bills", tone: "bad" });
  if (vehicleAttention.length) attention.push({ id: "vehicle", label: vehicleAttention.length + " vehicle document need attention", to: "/vehicles", tone: "warn" });
  if (jobsWaiting) attention.push({ id: "jobs", label: jobsWaiting + " job application question" + (jobsWaiting === 1 ? "" : "s") + " need review", to: "/linkedin", tone: "warn" });
  if (waFailed) attention.push({ id: "wa", label: waFailed + " WhatsApp send failure" + (waFailed === 1 ? "" : "s"), to: "/whatsapp", tone: "warn" });
  if (flaggedExpenses) attention.push({ id: "expense", label: flaggedExpenses + " transaction" + (flaggedExpenses === 1 ? "" : "s") + " need review", to: "/money", tone: "warn" });
  if (isAdmin && serverRows.length && serverUp < serverRows.length) attention.push({ id: "servers", label: (serverRows.length - serverUp) + " server" + (serverRows.length - serverUp === 1 ? "" : "s") + " not healthy", to: "/server-manager", tone: "bad" });
  if (photoFailed) attention.push({ id: "photos", label: photoFailed + " Photo Cloud import issue" + (photoFailed === 1 ? "" : "s"), to: "/photos", tone: "warn" });

  const homeKpi = home ? (devices.length ? onlineDevices.length + "/" + devices.length : "Not linked") : "—";
  const serverKpi = isAdmin && servers ? (serverRows.length ? serverUp + "/" + serverRows.length : "Not configured") : "—";
  const automationKpi = rawSettings ? String(automationCount) : "—";
  const messageKpi = waSentToday === null && smsSentToday === null ? "—" :
    (waSentToday === null ? "—" : compact(waSentToday)) + " / " + (smsSentToday === null ? "—" : compact(smsSentToday));
  const moneyKpi = spent === null ? "—" : money(spent);
  const attentionKpi = attention.length ? String(attention.length) : "0";
  const homeStateTone = home ? (!devices.length ? "neutral" : onlineDevices.length === devices.length ? "good" : "warn") : "neutral";
  const attentionTone = attention.length ? "warn" : "good";

  const connectedPhoneSummary = phoneDevices.length
    ? phoneDevices.slice(0, 3).map((device) => device.person || device.name).filter(Boolean).join(", ")
    : "No family phones linked";
  const nextReminder = [...pendingReminders].sort((a, b) => new Date(a.dueAt || 0) - new Date(b.dueAt || 0))[0];
  const nextReminderDate = nextReminder?.dueAt ? new Date(nextReminder.dueAt) : null;
  const nextReminderDateLabel = nextReminderDate && !Number.isNaN(nextReminderDate.getTime())
    ? nextReminderDate.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
    : "Due date not available";
  const vm = serverLive?.vm || {};
  const vmMachine = vm.machine || {};
  const photoStorage = photos?.totals || {};
  const moneyMonth = expenses?.month || new Date().toISOString().slice(0, 7);
  const schedulerTick = renderOps?.lastTick || null;
  const schedulerTone = !renderOps ? "neutral" : renderOps.schedulerEnabled === false ? "warn" : !schedulerTick ? "neutral" : schedulerTick.status === "success" ? "good" : "warn";
  const photoUsedGb = number(photoStorage.usedGb);
  const photoLimitGb = number(photoStorage.limitGb);
  const photoFreeGb = number(photoStorage.freeGb);
    const updateLabel = updatedAt ? "Updated " + updatedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Waiting for first sync";

  const quickGroups = [
    { title: "Home & automation", items: [
      { label: "Smart Home", to: "/smart-home", icon: HomeIcon, feature: "smartHome" },
      { label: "Family places", to: "/places", icon: User, feature: "smartHome" },
      { label: "Tablet queue", to: "/tablet-queue", icon: Clock, feature: "smartHome" },
    ] },
    { title: "Communication & work", items: [
      { label: "WhatsApp", to: "/whatsapp", icon: Star, feature: "smartHome" },
      { label: "SMS", to: "/sms", icon: Clock, feature: "smartHome" },
      { label: "Job auto-apply", to: "/linkedin", icon: Folder, feature: "smartHome" },
      { label: "Company-site jobs", to: "/linkedin/company-sites", icon: Globe, feature: "smartHome" },
    ] },
    { title: "Personal operations", items: [
      { label: "Money & expenses", to: "/money", icon: Grid, feature: "money" },
      { label: "Bills", to: "/bills", icon: Clock, feature: "money" },
      { label: "Reminders", to: "/reminders", icon: Alert, feature: "money" },
      { label: "Vehicles", to: "/vehicles", icon: Globe, feature: "money" },
    ] },
    { title: "Workspace & vault", items: [
      { label: "Projects", to: "/projects", icon: Folder, feature: "projects" },
      { label: "Password vault", to: "/passwords", icon: KeyLine },
      { label: "Security centre", to: "/security-center", icon: ShieldCheck },
      { label: "Photo Cloud", to: "/photos", icon: User, feature: "photos" },
      { label: "Stashr Chat", to: "/chat", icon: LockLine, feature: "chat" },
      { label: "Password generator", to: "/generator", icon: KeyLine },
    ] },
    ...(isAdmin ? [{ title: "Infrastructure & products", items: [
      { label: "Server Manager", to: "/server-manager", icon: Globe },
      { label: "AI Infrastructure", to: "/ai", icon: Star },
      { label: "Render Control Center", to: "/render", icon: Gear },
      { label: "Project servers", to: "/project-servers", icon: Folder },
      { label: "ShineOne Estate", to: "/media", icon: User },
      { label: "ggnHome admin", to: "/ggnhome-admin", icon: HomeIcon },
    ] }] : []),
    { title: "Navigation", items: [
      { label: "All functions & routes", to: "/index", icon: Grid },
      { label: "Apps & downloads", to: "/apps", icon: Arrow },
      { label: "Account settings", to: "/settings", icon: Gear },
    ] },
  ].map((group) => ({ ...group, items: group.items.filter((item) => !item.feature || profile?.features?.[item.feature] !== false) })).filter((group) => group.items.length);

  return (
    <main className="page dash stashr-overview" aria-labelledby="dash-title">
      <div className="ui-page">
        <header className="ov-hero">
          <div className="ov-hero__copy">
            <p className="ov-eyebrow"><span /> STASHR / OVERVIEW</p>
            <h1 id="dash-title">{greeting(clock.getHours())}{firstName ? ", " + firstName : ""}</h1>
            <p>One place for your home, automations, infrastructure and everyday operations.</p>
            <div className="ov-clock">
              <strong>{clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</strong>
              <span>{clock.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
            </div>
          </div>
          <div className="ov-hero__actions">
            <span className="ov-sync-state"><i className={loading ? "is-loading" : ""} />{loading ? "Syncing modules" : updateLabel}</span>
            <button type="button" className="btn btn--quiet" onClick={() => void loadOverview(true)} disabled={refreshing || loading}>
              <Refresh size={15} /> {refreshing ? "Refreshing" : "Refresh"}
            </button>
            <Link to="/index" className="btn btn--primary"><Grid size={15} /> All functions</Link>
            <Link to="/apps" className="btn btn--quiet"><Arrow size={15} /> App downloads</Link>
          </div>
        </header>

        <section className="ov-section-heading"><div><p className="ov-eyebrow">01 / SYSTEM PULSE</p><h2>Stashr at a glance</h2></div><span>Live module snapshot</span></section>
        <section id="dashboard-system-pulse" className="ov-metrics" aria-label="Stashr at a glance">
          <MetricCard icon={HomeIcon} label="Home devices online" value={homeKpi} detail={home ? (atHome.length + " home · " + away.length + " away") : "Home status unavailable"} tone={homeStateTone} to="/smart-home" />
          <MetricCard icon={Gear} label="Active automations" value={automationKpi} detail={rawSettings ? (activeSchedules.length + " schedules · " + activeScenes.length + " scenes") : "Automation settings unavailable"} tone={automationCount ? "good" : "neutral"} to="/smart-home" />
          {isAdmin
            ? <MetricCard icon={Globe} label="Infrastructure" value={serverKpi} detail={servers ? serverHealth + " · " + (serverRows.length || 0) + " registered" : "Admin server data unavailable"} tone={servers && !serverRows.length ? "neutral" : servers && serverUp < serverRows.length ? "warn" : servers ? "good" : "neutral"} to="/server-manager" />
            : <MetricCard icon={ShieldCheck} label="Vault security" value={number(health?.score) === null ? "—" : number(health.score) + "/100"} detail={vaultAttention.length ? vaultAttention.length + " security checks to review" : items.length + " saved items"} tone={number(health?.score) === null ? "neutral" : health.score >= 80 ? "good" : health.score >= 55 ? "warn" : "bad"} to="/security-center" />}
          <MetricCard icon={Star} label="Messages today" value={messageKpi} detail="WhatsApp / SMS activity" tone={waFailed ? "warn" : "neutral"} to="/whatsapp" />
          <MetricCard icon={Folder} label="Jobs to review" value={compact(jobsWaiting)} detail={jobs ? compact(jobsApplied) + " submitted" : "Job summary unavailable"} tone={jobsWaiting ? "warn" : "neutral"} to="/linkedin" />
          <MetricCard icon={Grid} label="Monthly spending" value={moneyKpi} detail={moneyMonth} tone={flaggedExpenses ? "warn" : "neutral"} to="/money" />
          <MetricCard icon={Alert} label="Needs attention" value={attentionKpi} detail={attention.length ? "Items need your review" : "No flags in loaded summaries"} tone={attentionTone} to={attention[0]?.to || "/index"} />
        </section>

        {attention.length ? (
          <section id="dashboard-attention" className="ov-attention" aria-label="Items needing attention">
            <div className="ov-attention__title"><Alert size={17} /><strong>Needs your attention</strong><span>{attention.length} items</span></div>
            <div className="ov-attention__items">
              {attention.slice(0, 5).map((item) => (
                <Link key={item.id} to={item.to} className={"ov-attention__item " + statusTone(item.tone)}>
                  <i />{item.label}<Arrow size={13} />
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        <section id="dashboard-today-focus" className="ov-focus">
          <div className="ov-focus__heading"><div><p className="ov-eyebrow">02 / TODAY</p><h2>Today's focus</h2></div><span>{attention.length ? attention.length + " flagged items" : "No flagged issues"}</span></div>
          <div className="ov-focus__grid">
            <Link to={nextReminder ? "/reminders" : "/bills"} className="ov-focus-card">
              <span className="ov-focus-card__icon"><Clock size={18} /></span>
              <span><small>Next reminder</small><strong>{nextReminder ? (nextReminder.title || nextReminder.label || "Scheduled reminder") : (bills ? (dueBills.length ? dueBills.length + " bills due soon" : "Nothing upcoming") : "Bill summary unavailable")}</strong><em>{nextReminder ? nextReminderDateLabel : overdueBills.length ? overdueBills.length + " overdue bills" : "Open reminders & bills"}</em></span>
              <Arrow size={15} />
            </Link>
            <Link to="/money" className="ov-focus-card">
              <span className="ov-focus-card__icon"><Grid size={18} /></span>
              <span><small>Monthly spending</small><strong>{moneyKpi}</strong><em>{bills ? (overdueBills.length ? overdueBills.length + " overdue · " : "") + dueBills.length + " bills due in 30 days" : "Bill summary unavailable"}</em></span>
              <Arrow size={15} />
            </Link>
            <Link to="/linkedin" className="ov-focus-card">
              <span className="ov-focus-card__icon"><Folder size={18} /></span>
              <span><small>Work queue</small><strong>{jobs ? (jobsWaiting ? jobsWaiting + " applications need answers" : compact(jobsApplied) + " applications submitted") : "Job summary unavailable"}</strong><em>{jobs ? "LinkedIn & Naukri" : "No live job data returned"}</em></span>
              <Arrow size={15} />
            </Link>
            <Link to="/whatsapp" className="ov-focus-card">
              <span className="ov-focus-card__icon"><Star size={18} /></span>
              <span><small>Messages today</small><strong>{messageKpi}</strong><em>WhatsApp scheduled · SMS sent</em></span>
              <Arrow size={15} />
            </Link>
          </div>
        </section>

        <section id="dashboard-area-navigation" className="ov-quick">
          <div className="ov-quick__heading"><div><p className="ov-eyebrow">03 / NAVIGATION</p><h2>Stashr by area</h2><small>Related functions are grouped together. The route index contains every smaller destination.</small></div><Link to="/index" className="ov-card__link">Full index <Arrow size={14} /></Link></div>
          <div className="ov-quick__groups">
            {quickGroups.map((group) => (
              <section className="ov-quick__group" key={group.title}>
                <h3>{group.title}</h3>
                <div className="ov-quick__grid">
                  {group.items.map((item) => { const Icon = item.icon; return <Link className="ov-quick-link" to={item.to} key={item.label}><span><Icon size={17} /></span><strong>{item.label}</strong><Arrow size={13} /></Link>; })}
                </div>
              </section>
            ))}
          </div>
        </section>

        <section className="ov-section-heading"><div><p className="ov-eyebrow">04 / LIVE MODULES</p><h2>Operational breakdown</h2><p>Each area is grouped by what it manages. Open any card to go to its full screen.</p></div><Link to="/index" className="ov-section-link">Browse every route <Arrow size={14}/></Link></section>
        <details id="dashboard-operational-breakdown" className="ov-details">
          <summary><span><strong>Detailed module breakdown</strong><small>Expand only when you need the full operational details</small></span><span className="ov-details__action">Expand <Arrow size={14}/></span></summary>
          <div className="ov-module-groups">
          <section className="ov-module-group"><header><span>01</span><div><h3>Home & automation</h3><p>Household state, presence and assistant routines</p></div></header><div className="ov-grid">
          <OverviewCard id="dashboard-card-home-family" title="Home & Family" subtitle="Presence, connected devices and the latest home activity" icon={HomeIcon} to="/smart-home" className="ov-card--home">
            {home ? (
              <>
                <div className="ov-big-stats">
                  <div><strong>{atHome.length}</strong><small>At home</small></div>
                  <div><strong>{away.length}</strong><small>Away</small></div>
                  <div><strong>{onlineDevices.length}/{devices.length}</strong><small>Devices online</small></div>
                </div>
                <div className="ov-divider" />
                <SummaryRow label="Home Hub" value={hubs.length ? (hubs.some((device) => device.online) ? "Online" : "Offline") : "Not paired"} tone={hubs.some((device) => device.online) ? "good" : "warn"} />
                <SummaryRow label="TV devices" value={tvs.length ? (tvs.filter((device) => device.online).length + "/" + tvs.length + " online") : "None linked"} tone={tvs.length && tvs.every((device) => device.online) ? "good" : "neutral"} />
                <SummaryRow label="Family phones" value={phoneDevices.length ? phoneDevices.length + " linked" : "Not linked"} detail={connectedPhoneSummary} />
                {roomModel ? <SummaryRow label="Room model" value={roomModel.running ? "Running" : "Stopped"} detail={`${number(roomStats.trained) || 0}/${number(roomStats.phones) || 0} phones trained · ${safeArray(roomModel.rooms).length} rooms`} tone={roomModel.running ? "good" : "neutral"} /> : null}
                {freshRoomLocations.length ? <div className="ov-footnote">Now in: {freshRoomLocations.slice(0, 3).map((phone) => `${phone.person}: ${phone.current.name}`).join(" · ")}</div> : null}
                {events[0] ? <div className="ov-latest-event"><span>Latest activity</span><strong>{events[0].text}</strong><small>{timeAgo(events[0].at)}</small></div> : null}
              </>
            ) : <EmptyModule label="Home status is currently unavailable." />}
          </OverviewCard>

          <OverviewCard id="dashboard-card-automation-jarvis" title="Automation & Jarvis" subtitle="Schedules, routines and assistant availability" icon={Gear} to="/smart-home">
            {rawSettings ? (
              <>
                <div className="ov-feature-line"><span>Configured routines</span><strong>{automationCount}</strong></div>
                <SummaryRow label="Schedules" value={activeSchedules.length} />
                <SummaryRow label="Scenes available" value={activeScenes.length} />
                <SummaryRow label="Arrival / ETA automation" value={homeSettings.eta?.enabled ? "Enabled" : "Off"} tone={homeSettings.eta?.enabled ? "good" : "neutral"} />
              </>
            ) : <EmptyModule label="Home automation settings unavailable." />}
            <div className="ov-divider" />
            {jarvis ? (
              <>
                <div className="ov-assistant-line">
                  <span className="ov-assistant-orb"><Star size={17} /></span>
                  <span><strong>Jarvis</strong><small>{jarvis.model?.name || jarvis.model?.model || jarvis.brain?.mode || "Personal assistant"}</small></span>
                  <StatusPill tone={jarvisEnabled ? "good" : "warn"}>{jarvisEnabled ? "Enabled" : "Off"}</StatusPill>
                </div>
                <SummaryRow label="Voice assistant" value={jarvis.speed?.ready || jarvis.model?.ready ? "Ready" : "Status available"} tone={jarvis.speed?.ready || jarvis.model?.ready ? "good" : "neutral"} />
              </>
            ) : <EmptyModule label="Jarvis status unavailable." />}
          </OverviewCard>
          </div></section>

          {isAdmin ? (
            <section className="ov-module-group"><header><span>02</span><div><h3>Infrastructure & AI</h3><p>Server fleet, model runtime and scheduled operations</p></div></header><div className="ov-grid">
            <OverviewCard id="dashboard-card-infrastructure" title="Infrastructure" subtitle="Servers, runtime and AI capacity" icon={Globe} to="/server-manager">
              {servers ? (
                <>
                  <div className="ov-big-stats">
                    <div><strong>{serverUp}/{serverRows.length}</strong><small>Servers healthy</small></div>
                    <div><strong>{ai ? modelInstalled.length : "—"}</strong><small>AI models</small></div>
                    <div><strong>{ai ? modelLoaded.length : "—"}</strong><small>Loaded</small></div>
                  </div>
                  <div className="ov-divider" />
                  <SummaryRow label="Server fleet" value={serverHealth} tone={serverHealth === "Healthy" ? "good" : serverHealth === "Partial" ? "warn" : "bad"} />
                  <SummaryRow label="Local AI runtime" value={aiHealth} tone={ai?.local?.reachable ? "good" : "warn"} />
                  <SummaryRow label="Groq services" value={ai ? activeGroq + "/" + safeArray(ai.groq?.services).length + " ready" : "—"} tone={ai && activeGroq ? "good" : "neutral"} />
                  <SummaryRow label="Background scheduler" value={!renderOps ? "Unavailable" : renderOps.schedulerEnabled === false ? "Disabled" : schedulerTick ? schedulerTick.status : "Waiting for first run"} tone={schedulerTone} />
                  {schedulerTick?.completedAt ? <div className="ov-footnote">Last scheduler cycle {timeAgo(schedulerTick.completedAt)} · every {renderOps.schedulerIntervalMinutes || 5} min</div> : null}
                  {serverLive?.vm?.machine ? <div className="ov-footnote">{vmMachine.name || vmMachine.hostname || "Primary VM"}{vmMachine.uptime ? " · uptime " + vmMachine.uptime : ""}</div> : null}
                </>
              ) : <EmptyModule label="Server monitoring is unavailable or restricted." />}
            </OverviewCard>
            </div></section>
          ) : null}

          <section className="ov-module-group"><header><span>03</span><div><h3>Communication & work</h3><p>Messages, applications and lead operations</p></div></header><div className="ov-grid">
          <OverviewCard id="dashboard-card-messaging" title="Messaging" subtitle="WhatsApp, SMS and notification integrations" icon={Star} to="/whatsapp">
            <div className="ov-feature-line"><span>WhatsApp sender</span><StatusPill tone={wa ? (wa.settings?.enabled ? "good" : "warn") : "neutral"}>{wa ? (wa.settings?.enabled ? "Enabled" : "Paused") : "Unavailable"}</StatusPill></div>
            <SummaryRow label="Scheduled today" value={waSentToday === null ? "—" : waSentToday} detail={waPending ? waPending + " waiting in recipient lists" : "Across configured sheets"} />
            <SummaryRow label="Send failures" value={wa ? waFailed : "—"} tone={waFailed ? "warn" : "neutral"} />
            <div className="ov-divider" />
            <div className="ov-feature-line"><span>SMS service</span><StatusPill tone={sms ? "good" : "neutral"}>{sms ? "Connected" : "Unavailable"}</StatusPill></div>
            <SummaryRow label="SMS phones online" value={sms ? (smsDevices.length ? smsOnline + "/" + smsDevices.length : "Connected") : "—"} />
            <SummaryRow label="SMS sent today" value={smsSentToday === null ? "—" : smsSentToday} />
            <SummaryRow label="Telegram alerts" value={telegram ? (telegramConnected ? "Connected" : "Not connected") : "—"} tone={telegramConnected ? "good" : "neutral"} />
          </OverviewCard>

          <OverviewCard id="dashboard-card-work-leads" title="Work & Leads" subtitle="Job automation and CRM performance" icon={Folder} to="/linkedin">
            {jobs ? (
              <>
                <div className="ov-big-stats">
                  <div><strong>{compact(jobsApplied)}</strong><small>Applied</small></div>
                  <div><strong>{compact(jobsWaiting)}</strong><small>Need answers</small></div>
                  <div><strong>{compact(jobsFailed)}</strong><small>Failed</small></div>
                </div>
                <div className="ov-divider" />
                <SummaryRow label="LinkedIn" value={jobs.settings?.enabled ? "Enabled" : "Off"} tone={jobs.settings?.enabled ? "good" : "neutral"} />
                <SummaryRow label="Naukri" value={jobs.naukri?.enabled ? "Enabled" : "Off"} tone={jobs.naukri?.enabled ? "good" : "neutral"} />
                <SummaryRow label="Jobs discovered / queued" value={jobsFound} />
              </>
            ) : <EmptyModule label="Job automation summary unavailable." />}
            {isAdmin ? (
              <>
                <div className="ov-divider" />
                <div className="ov-feature-line"><span>CRM active leads</span><strong>{crm ? compact(crmTotal) : "—"}</strong></div>
                <SummaryRow label="New leads" value={crm ? crmNew : "—"} />
                <SummaryRow label="Lead sync sources" value={crmSources ? `${crmSourceRows.filter((source) => source.enabled !== false).length} enabled` : "—"} tone={crmSyncErrors ? "warn" : "neutral"} />
                <SummaryRow label="Source sync errors" value={crmSources ? crmSyncErrors : "—"} tone={crmSyncErrors ? "warn" : "good"} />
                {lastCrmSync ? <div className="ov-footnote">Last lead-source check {timeAgo(lastCrmSync)}</div> : null}
              </>
            ) : null}
          </OverviewCard>
          </div></section>

          <section className="ov-module-group"><header><span>04</span><div><h3>Personal operations & security</h3><p>Finance, reminders, vehicles and the protected vault</p></div></header><div className="ov-grid">
          <OverviewCard id="dashboard-card-money-bills" title="Money & Bills" subtitle={"Personal finances · " + moneyMonth} icon={Grid} to="/money">
            {expenses ? (
              <>
                <div className="ov-big-stats ov-big-stats--money">
                  <div><strong>{money(spent)}</strong><small>Spent</small></div>
                  <div><strong>{money(income)}</strong><small>Income</small></div>
                  <div><strong className={net !== null && net < 0 ? "is-negative" : ""}>{money(net)}</strong><small>Net</small></div>
                </div>
                <SummaryRow label="Transactions" value={number(expenses.totalRows, expenses.rows?.length) ?? "—"} />
                <SummaryRow label="Items needing review" value={flaggedExpenses ?? "—"} tone={flaggedExpenses ? "warn" : "neutral"} />
              </>
            ) : <EmptyModule label="Money summary unavailable." />}
            <div className="ov-divider" />
            <SummaryRow label="Bills due within 30 days" value={bills ? dueBills.length : "—"} detail={bills ? (overdueBills.length + " overdue · " + billsToday.length + " due today · " + money(dueAmount)) : "Bill summary unavailable"} tone={overdueBills.length ? "bad" : dueBills.length ? "warn" : "neutral"} to="/bills" />
            <SummaryRow label="Gmail statements" value={gmail ? (gmail.connected ? "Connected" : gmail.configured ? "Not connected" : "Not configured") : "—"} tone={gmail?.connected ? "good" : "neutral"} />
          </OverviewCard>

          <OverviewCard id="dashboard-card-reminders-vehicles" title="Reminders & Vehicles" subtitle="Upcoming personal actions and document renewals" icon={Clock} to="/reminders">
            {reminders ? (
              <>
                <div className="ov-feature-line"><span>Pending reminders</span><strong>{pendingReminders.length}</strong></div>
                <SummaryRow label="Next reminder" value={nextReminder ? nextReminderDateLabel : "None scheduled"} />
              </>
            ) : <EmptyModule label="Reminder summary unavailable." />}
            <div className="ov-divider" />
            {vehicles ? (
              <>
                <div className="ov-feature-line"><span>Vehicles tracked</span><strong>{safeArray(vehicles.vehicles).length}</strong></div>
                <SummaryRow label="Documents expiring / expired" value={vehicleAttention.length} tone={vehicleAttention.length ? "warn" : "good"} to="/vehicles" />
                {vehicleAttention[0] ? <div className="ov-footnote">{vehicleAttention[0].vehicle || vehicleAttention[0].name} · {vehicleAttention[0].label || vehicleAttention[0].type || "Document"} · {vehicleAttention[0].state || vehicleAttention[0].expiresOn}</div> : null}
              </>
            ) : <EmptyModule label="Vehicle summary unavailable." />}
          </OverviewCard>

          <OverviewCard id="dashboard-card-vault-security" title="Vault & Security" subtitle="Credentials, security score and protection" icon={ShieldCheck} to="/security-center">
            <div className="ov-security-score">
              <div className={"ov-score-ring " + (health.score >= 80 ? "is-good" : health.score >= 55 ? "is-warn" : "is-bad")} style={{ "--score": number(health.score) || 0 }}>
                <strong>{number(health.score) ?? "—"}</strong><small>/100</small>
              </div>
              <div><strong>{items.length} saved items</strong><small>{vaultAttention.length ? vaultAttention.length + " security items to review" : "No current vault flags"}</small></div>
            </div>
            <div className="ov-divider" />
            <SummaryRow label="Logins" value={vaultCounts.__logins || 0} to="/passwords?section=__logins" />
            <SummaryRow label="Secure notes" value={vaultCounts.__note || 0} to="/passwords?section=__note" />
            <SummaryRow label="Weak / reused" value={(number(health.weak) || 0) + " / " + (number(health.reused) || 0)} tone={health.weak || health.reused ? "warn" : "good"} />
            <SummaryRow label="Two-factor authentication" value={profile?.twoFactorEnabled ? "Enabled" : "Check security settings"} tone={profile?.twoFactorEnabled ? "good" : "neutral"} />
            {profile?.twoFactorEnabled === undefined ? <div className="ov-footnote">Security controls and device sessions are available in Security Centre.</div> : null}
          </OverviewCard>
          </div></section>

          <section className="ov-module-group"><header><span>05</span><div><h3>Projects & storage</h3><p>Connected project records and your media library</p></div></header><div className="ov-grid">
          <OverviewCard id="dashboard-card-projects-hosting" title="Projects & Hosting" subtitle="Connected projects, deployments and environments" icon={Folder} to="/projects">
            <div className="ov-big-stats">
              <div><strong>{projectStats.total}</strong><small>Projects</small></div>
              <div><strong>{projectStats.active}</strong><small>Active</small></div>
              <div><strong>{projectStats.deployed}</strong><small>Deployed</small></div>
            </div>
            <div className="ov-divider" />
            <SummaryRow label="Broken projects" value={projectStats.broken} tone={projectStats.broken ? "warn" : "good"} to="/projects" />
            {projectStats.recent.length ? projectStats.recent.map((project) => (
              <SummaryRow key={project.id} label={project.name || "Untitled project"} value={(project.status || "planning").replace(/_/g, " ")} to={"/projects/" + project.id} />
            )) : <EmptyModule label="No projects have been added yet." />}
          </OverviewCard>

          {photosEnabled ? (
            <OverviewCard id="dashboard-card-photo-cloud" title="Photo Cloud" subtitle="Connected storage and indexed media" icon={Folder} to="/photos">
              {photos ? (
                <>
                  <div className="ov-big-stats">
                    <div><strong>{connectedPhotos.length}</strong><small>Accounts linked</small></div>
                    <div><strong>{compact(photoItems.length)}</strong><small>Indexed items</small></div>
                    <div><strong>{photoFailed}</strong><small>Import issues</small></div>
                  </div>
                  <div className="ov-divider" />
                  <SummaryRow label="Storage used" value={photoUsedGb === null ? "—" : `${photoUsedGb.toFixed(1)} / ${photoLimitGb === null ? "—" : photoLimitGb.toFixed(1)} GB`} detail={photoFreeGb === null ? "" : `${photoFreeGb.toFixed(1)} GB free`} />
                  <SummaryRow label="Cloud accounts" value={photoConnections.length ? photoConnections.map((account) => account.label).slice(0, 2).join(", ") : "No accounts connected"} />
                </>
              ) : <EmptyModule label="Photo Cloud summary is unavailable." />}
            </OverviewCard>
          ) : null}
          </div></section>
          </div>
        </details>

        <OverviewCard id="dashboard-recent-activity" title="Recent home activity" subtitle="Latest events reported by your connected home devices" icon={Clock} to="/smart-home" className="ov-activity">
          {events.length ? (
            <div className="ov-activity-list">
              {events.slice(0, 5).map((event, index) => (
                <div className="ov-activity-item" key={event.id || event.at || index}>
                  <span className="ov-activity-dot" />
                  <span className="ov-activity-copy"><strong>{event.text}</strong><small>{event.device || "Stashr Home"} · {timeAgo(event.at)}</small></span>
                </div>
              ))}
            </div>
          ) : <EmptyModule label="No recent home events were returned." />}
        </OverviewCard>

        <footer className="ov-footer">
          <span>Stashr · Personal Home & Services Command Centre</span>
          <span>{loading ? "Loading summaries…" : updateLabel + " · auto-refreshes every 2 minutes"}</span>
        </footer>
      </div>
    </main>
  );
}
