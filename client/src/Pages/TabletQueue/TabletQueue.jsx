import React, { useCallback, useEffect, useRef, useState } from "react";
import { getHomeTabletQueue } from "../../api/client";
import { Skeleton } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "./TabletQueue.css";

const formatTime = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
};

function MetricCard({ label, value, detail, tone = "" }) {
  return (
    <article className={`ltq-metric ${tone}`}>
      <span className="ltq-metric-label">{label}</span>
      <strong className="ltq-metric-value">{value}</strong>
      <small className="ltq-metric-detail">{detail}</small>
    </article>
  );
}

export default function TabletQueue() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const loading = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (loading.current) return;
    loading.current = true;
    if (!quiet) setBusy(true);

    try {
      // The summary is account-wide; fetch only one row per list because this screen
      // is a KPI dashboard and does not render individual task/job records.
      const data = await getHomeTabletQueue({
        page: 1,
        pageSize: 1,
        status: "all",
        liPage: 1,
        liPageSize: 1,
        liStatus: "all",
        liPlatform: "all"
      });
      setSnapshot(data);
      setError("");
      setUpdatedAt(data?.generatedAt ? new Date(data.generatedAt) : new Date());
    } catch (e) {
      setError(errorMessage(e, "Could not load live job queue metrics."));
    } finally {
      loading.current = false;
      if (!quiet) setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => load(true), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const pipeline = snapshot?.summary?.jobPipeline || {};
  const nextAt = pipeline.nextAt ? new Date(pipeline.nextAt) : null;
  const validNextAt = nextAt && Number.isFinite(nextAt.getTime());
  const nextApplyValue = !pipeline.enabled
    ? "Paused"
    : validNextAt
      ? nextAt.getTime() <= Date.now()
        ? "Due now"
        : nextAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
      : "Not set";
  const nextApplyDetail = !pipeline.enabled
    ? "Automation is turned off"
    : validNextAt
      ? formatTime(nextAt)
      : "No next run scheduled";

  return (
    <main className="ltq-page">
      <header className="ltq-head">
        <div className="ltq-heading-copy">
          <span className="ltq-eyebrow">STASHR · AUTOMATION OVERVIEW</span>
          <h1>Live Job Queue</h1>
          <p>Live automation command centre · numbers only.</p>
        </div>
        <div className="ltq-head-actions">
          <span className="ltq-live"><i /> LIVE · 5s refresh</span>
          <button
            type="button"
            className="rd-btn rd-btn--primary"
            onClick={() => load()}
            disabled={busy}
          >
            {busy ? "Refreshing…" : "↻ Refresh"}
          </button>
        </div>
      </header>

      {error && <p className="ltq-alert" role="alert">{error}</p>}

      {!snapshot ? (
        <div className="ltq-loading"><Skeleton lines={4} /></div>
      ) : (
        <section className="ltq-metrics" aria-label="Live job queue metrics" aria-live="polite">
          <MetricCard label="Total jobs" value={pipeline.total ?? 0} detail="All saved job records" tone="is-total" />
          <MetricCard label="Incoming" value={pipeline.incoming ?? 0} detail="Found and queued" tone="is-incoming" />
          <MetricCard label="Outgoing" value={pipeline.outgoing ?? 0} detail="Applying and sent to tablet" tone="is-outgoing" />
          <MetricCard label="Successful" value={pipeline.success ?? 0} detail={`${pipeline.ready ?? 0} dry-run forms ready · not submitted`} tone="is-success" />
          <MetricCard label="Applied today" value={pipeline.todayDone ?? 0} detail={`${pipeline.dailyTarget ?? 0} daily target across enabled platforms`} tone="is-today" />
          <MetricCard label="Daily target" value={pipeline.dailyTarget ?? 0} detail="Configured application limit" tone="is-target" />
          <MetricCard label="Discovered today" value={pipeline.discoveredToday ?? 0} detail="New job records created today" tone="is-discovered" />
          <MetricCard label="Success rate" value={`${pipeline.successRate ?? 0}%`} detail="Applied ÷ (applied + failed)" tone="is-rate" />
          <MetricCard label="Failed" value={pipeline.failed ?? 0} detail="Needs retry or review" tone="is-failed" />
          <MetricCard label="Needs answer" value={pipeline.waiting ?? 0} detail="Waiting for your input" tone="is-waiting" />
          <MetricCard label="Automation status" value={pipeline.enabledPlatforms ?? "0 / 2"} detail={pipeline.platformDetail || "LinkedIn OFF · Naukri OFF"} tone="is-platforms" />
          <MetricCard label="Next apply" value={nextApplyValue} detail={nextApplyDetail} tone="is-next" />
        </section>
      )}

      <footer className="ltq-footer">
        <span>Counts cover all saved LinkedIn and Naukri job records.</span>
        <span>Updated {updatedAt ? updatedAt.toLocaleTimeString("en-IN") : "—"}</span>
      </footer>
    </main>
  );
}
