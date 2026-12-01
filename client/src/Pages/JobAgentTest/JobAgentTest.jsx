import React, { useEffect, useState } from "react";
import {
  cancelVisualFormTest, getVisualFormTest, getVisualFormTestStatus, startVisualFormTest
} from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "./JobAgentTest.css";

const ACTIVE = new Set(["queued", "opening", "observing", "acting"]);
const STATUS = {
  queued: "Queued", opening: "Opening demo", observing: "Reading screen",
  acting: "Taking action", completed: "Completed", failed: "Failed", cancelled: "Cancelled"
};
const stamp = (v) => v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—";

export default function JobAgentTest() {
  const [health, setHealth] = useState(null);
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await getVisualFormTestStatus();
        if (alive) { setHealth(r); setRun((current) => current || r.latestRun || null); setError(""); }
      } catch (e) {
        if (alive) setError(errorMessage(e, "Could not load the visual form lab."));
      }
    };
    load();
    const timer = window.setInterval(load, 10000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!run?.id || !ACTIVE.has(run.status)) return undefined;
    let alive = true;
    const load = async () => {
      try {
        const r = await getVisualFormTest(run.id);
        if (alive && r.run) setRun(r.run);
      } catch (e) {
        if (alive) setError(errorMessage(e, "Could not refresh the test status."));
      }
    };
    const timer = window.setInterval(load, 1800);
    load();
    return () => { alive = false; window.clearInterval(timer); };
  }, [run?.id, run?.status]);

  const start = async () => {
    setBusy(true); setError("");
    try {
      const r = await startVisualFormTest();
      setRun(r.run || null);
    } catch (e) {
      setError(errorMessage(e, "Could not start the demo."));
    } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!run?.id) return;
    setBusy(true);
    try {
      const r = await cancelVisualFormTest(run.id);
      setRun(r.run || run);
    } catch (e) {
      setError(errorMessage(e, "Could not cancel the demo."));
    } finally { setBusy(false); }
  };

  if (!health) return <div className="rd-page"><Section title="Visual form lab"><Skeleton lines={5} /></Section></div>;
  const providers = health.vision?.providers || [];
  const hub = health.hub || {};
  const terminal = run && !ACTIVE.has(run.status);

  return (
    <div className="rd-page visual-lab">
      <header className="rd-pagehead">
        <h1>Visual form lab</h1>
        <p>Run an end-to-end screen-understanding test on Stashr Hub. The Hub captures its own demo form, asks a vision model for one safe action at a time, performs it and verifies the next screen.</p>
      </header>

      {error ? <div className="visual-lab__error" role="alert">{error}</div> : null}

      <Section title="Connection" subtitle="The test needs a paired Stashr Hub tablet and one configured vision-capable model.">
        <div className="visual-lab__grid">
          <div className="visual-lab__fact">
            <span>Stashr Hub</span>
            <strong className={hub.online ? "is-good" : "is-bad"}>{hub.online ? "Online" : "Offline"}</strong>
            <small>{hub.name || "No paired Hub found"}{hub.lastSeen ? " · last seen " + stamp(hub.lastSeen) : ""}</small>
          </div>
          <div className="visual-lab__fact">
            <span>Vision model</span>
            <strong className={health.vision?.ready ? "is-good" : "is-bad"}>{health.vision?.ready ? "Ready" : "Not configured"}</strong>
            <small>{providers.length ? providers.map((p) => p.label + " · " + p.model).join(" / ") : "Add a supported vision provider and model to the server environment."}</small>
          </div>
        </div>
      </Section>

      <Section title="Run a demo application" subtitle="This is a Stashr-owned sample form inside Hub. It does not open LinkedIn, submit a real job application, or use real personal data."
        actions={<span className={"visual-lab__pill " + (run ? "is-" + run.status : "")}>{run ? STATUS[run.status] || run.status : "Ready to test"}</span>}>
        <div className="visual-lab__intro">
          <div>
            <strong>What the test checks</strong>
            <ul>
              <li>Capture a screenshot and the Accessibility element tree.</li>
              <li>Understand different fields, buttons, checkboxes and radio choices.</li>
              <li>Fill only fixed synthetic demo answers.</li>
              <li>Verify every screen change and record the full timeline.</li>
            </ul>
          </div>
          <div className="visual-lab__actions">
            <button className="rd-btn is-primary" onClick={start} disabled={busy || !hub.online || !health.vision?.ready || Boolean(run && ACTIVE.has(run.status))}>
              {busy ? "Working…" : "Run demo application"}
            </button>
            {run && ACTIVE.has(run.status) ? <button className="rd-btn rd-btn" onClick={cancel} disabled={busy}>Cancel test</button> : null}
            {!hub.online ? <small>Bring the paired Hub online to enable the test.</small> : null}
            {!health.vision?.ready ? <small>Configure a vision model on the server to enable the test.</small> : null}
          </div>
        </div>
      </Section>

      {run ? (
        <Section title="Test status" subtitle={"Started " + stamp(run.createdAt) + " · last update " + stamp(run.updatedAt)}>
          <div className="visual-lab__stats">
            <div><span>Status</span><strong>{STATUS[run.status] || run.status}</strong></div>
            <div><span>Steps</span><strong>{run.step || 0}</strong></div>
            <div><span>Vision model</span><strong>{run.provider ? run.provider + " / " + run.model : "—"}</strong></div>
          </div>
          <p className="visual-lab__message">{run.message || "Waiting for the Hub…"}</p>
          {run.lastScreenSummary ? <details className="visual-lab__screen"><summary>Latest Accessibility screen summary</summary><p>{run.lastScreenSummary}</p></details> : null}
          {run.events?.length ? (
            <div className="visual-lab__timeline">
              {run.events.slice().reverse().map((event, i) => (
                <div className="visual-lab__event" key={String(event.at) + "-" + i}>
                  <span className={"visual-lab__dot is-" + event.status} />
                  <div><strong>{STATUS[event.status] || event.status}</strong><p>{event.note}</p><small>{stamp(event.at)} · step {event.step || 0}</small></div>
                </div>
              ))}
            </div>
          ) : <p className="visual-lab__muted">No events have been reported yet.</p>}
          {terminal ? <p className={"visual-lab__result is-" + run.status}>{run.status === "completed" ? "The demo form reached its verified success screen." : run.status === "failed" ? "The test stopped safely. Check the last event for the reason." : "The test was cancelled."}</p> : null}
        </Section>
      ) : null}

      <p className="visual-lab__disclaimer">Real LinkedIn and third-party job applications are intentionally not automated by this lab. Use this demo to validate the visual agent mechanics before integrating any permitted, user-approved workflow.</p>
    </div>
  );
}
