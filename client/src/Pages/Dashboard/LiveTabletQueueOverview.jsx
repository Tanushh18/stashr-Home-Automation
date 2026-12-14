import React, { useCallback, useEffect, useRef, useState } from "react";
import { getHomeTabletQueue } from "../../api/client";
import "./LiveTabletQueueOverview.css";

const formatTime = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

function Metric({ label, value, detail, tone = "" }) {
  return <article className={"ov-queue-metric " + tone}>
    <span>{label}</span><strong>{value}</strong><small>{detail}</small>
  </article>;
}

export default function LiveTabletQueueOverview() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (busy.current) return;
    busy.current = true;
    if (!quiet) setRefreshing(true);
    try {
      const data = await getHomeTabletQueue({
        page: 1, pageSize: 1, status: "all",
        liPage: 1, liPageSize: 1, liStatus: "all", liPlatform: "all"
      });
      setSnapshot(data);
      setError("");
      setUpdatedAt(data?.generatedAt ? new Date(data.generatedAt) : new Date());
    } catch (err) {
      setError(err?.response?.data?.error || err?.message || "Live tablet queue is unavailable.");
    } finally {
      busy.current = false;
      if (!quiet) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const pipeline = snapshot?.summary?.jobPipeline || {};
  const tablet = snapshot?.tabletNow || {};
  const nextAt = pipeline.nextAt ? new Date(pipeline.nextAt) : null;
  const validNextAt = nextAt && Number.isFinite(nextAt.getTime());
  const nextValue = !pipeline.enabled ? "Paused" : validNextAt
    ? nextAt.getTime() <= Date.now() ? "Due now" : nextAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
    : "Not set";
  const nextDetail = !pipeline.enabled ? "Automation is turned off" : validNextAt ? formatTime(nextAt) : "No next run scheduled";

  return (
    <section id="dashboard-live-tablet-queue" className="ov-queue" aria-labelledby="ov-queue-title">
      <header className="ov-queue-head">
        <div><p className="ov-eyebrow">LIVE TABLET QUEUE</p><h2 id="ov-queue-title">Automation pipeline</h2><p>Live counts for the tablet, LinkedIn and Naukri. No task-by-task feed.</p></div>
        <div className="ov-queue-actions">
          <span className="ov-queue-live"><i /> LIVE · 5s</span>
          <button type="button" className="btn btn--quiet" onClick={() => void load()} disabled={refreshing}>{refreshing ? "Refreshing…" : "Refresh"}</button>
        </div>
      </header>
      {error ? <p className="ov-queue-error" role="alert">{error}</p> : null}
      {!snapshot ? <p className="ov-queue-loading">Loading live queue counts…</p> : (
        <div className="ov-queue-grid" aria-live="polite">
          <Metric label="Tablet right now" value={tablet.task || "—"} detail={[tablet.detail, tablet.since ? "since " + formatTime(tablet.since) : "", tablet.waiting ? tablet.waiting + " waiting" : "", !tablet.detail && tablet.why ? tablet.why : ""].filter(Boolean).join(" · ") || (tablet.online ? "Ready for the next task" : "Tablet is not connected")} tone={tablet.online ? "is-success" : "is-failed"} />
          <Metric label="Applied today (all)" value={pipeline.appliedTodayAll ?? 0} detail={String(pipeline.companyToday ?? 0) + " company forms · " + String(pipeline.todayDone ?? 0) + " LinkedIn/Naukri" + (pipeline.unconfirmedToday ? " · " + pipeline.unconfirmedToday + " unconfirmed" : "")} tone="is-today" />
          <Metric label="Total jobs" value={pipeline.total ?? 0} detail="All saved job records" tone="is-total" />
          <Metric label="Incoming" value={pipeline.incoming ?? 0} detail="Found and queued" tone="is-incoming" />
          <Metric label="Outgoing" value={pipeline.outgoing ?? 0} detail="Applying or sent to tablet" tone="is-outgoing" />
          <Metric label="Successful" value={pipeline.success ?? 0} detail={String(pipeline.ready ?? 0) + " dry-run forms ready · not submitted"} tone="is-success" />
          <Metric label="Applied today" value={pipeline.todayDone ?? 0} detail={String(pipeline.dailyTarget ?? 0) + " daily target across enabled platforms"} tone="is-today" />
          <Metric label="Daily target" value={pipeline.dailyTarget ?? 0} detail="Configured application limit" tone="is-target" />
          <Metric label="Discovered today" value={pipeline.discoveredToday ?? 0} detail="New job records created today" tone="is-discovered" />
          <Metric label="Success rate" value={String(pipeline.successRate ?? 0) + "%"} detail="Applied ÷ (applied + failed)" tone="is-rate" />
          <Metric label="Failed" value={pipeline.failed ?? 0} detail="Needs retry or review" tone="is-failed" />
          <Metric label="Needs answer" value={pipeline.waiting ?? 0} detail="Waiting for your input" tone="is-waiting" />
          <Metric label="Automation status" value={pipeline.enabledPlatforms ?? "0 / 2"} detail={pipeline.platformDetail || "LinkedIn OFF · Naukri OFF"} tone="is-platforms" />
          <Metric label="Next apply" value={nextValue} detail={nextDetail} tone="is-next" />
        </div>
      )}
      <footer className="ov-queue-footer"><span>Counts cover all saved LinkedIn and Naukri job records.</span><span>Updated {updatedAt ? updatedAt.toLocaleTimeString("en-IN") : "—"}</span></footer>
    </section>
  );
}
