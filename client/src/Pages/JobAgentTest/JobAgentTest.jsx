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
  const localModel = health.onDeviceModel || { ready: false, model: "Qwen3-0.6B INT4" };
  const hub = health.hub || {};
  const terminal = run && !ACTIVE.has(run.status);

  return (
    <div className="rd-page visual-lab">
      <header className="rd-pagehead">
        <h1>Local AI form lab</h1>
        <p>Run an end-to-end test using Android Accessibility and Qwen3-0.6B directly on the tablet. The demo screen text stays on-device; screenshots are not uploaded to a vision API.</p>
      </header>

      {error ? <div className="visual-lab__error" role="alert">{error}</div> : null}

      <Section title="Connection" subtitle="The test needs a paired Stashr Hub tablet. The local Qwen model downloads to the tablet the first time you run it.">
        <div className="visual-lab__grid">
          <div className="visual-lab__fact">
            <span>Stashr Hub</span>
            <strong className={hub.online ? "is-good" : "is-bad"}>{hub.online ? "Online" : "Offline"}</strong>
            <small>{hub.name || "No paired Hub found"}{hub.lastSeen ? " · last seen " + stamp(hub.lastSeen) : ""}</small>
          </div>
          <div className="visual-lab__fact">
            <span>On-device language model</span>
            <strong className={localModel.ready ? "is-good" : "is-bad"}>{localModel.ready ? "Ready to download" : "Not available"}</strong>
            <small>{localModel.model || "Qwen3-0.6B INT4"} · first download about 328 MiB · GPU when supported, CPU fallback</small>
          </div>
        </div>
      </Section>

      <Section title="Run a demo application" subtitle="This is a Stashr-owned sample form inside Hub. It does not open LinkedIn, submit a real job application, or use real personal data."
        actions={<span className={"visual-lab__pill " + (run ? "is-" + run.status : "")}>{run ? STATUS[run.status] || run.status : "Ready to test"}</span>}>
        <div className="visual-lab__intro">
          <div>
            <strong>What the test checks</strong>
            <ul>
              <li>Read labels, hints, input types and controls from the Android Accessibility tree.</li>
              <li>Use Qwen3-0.6B locally to choose one safe action at a time; no screenshot upload.</li>
              <li>Fill only fixed synthetic demo answers.</li>
              <li>Verify every screen change and record the full timeline.</li>
            </ul>
          </div>
          <div className="visual-lab__actions">
            <button className="rd-btn is-primary" onClick={start} disabled={busy || !hub.online || Boolean(run && ACTIVE.has(run.status))}>
              {busy ? "Working…" : "Run demo application"}
            </button>
            {run && ACTIVE.has(run.status) ? <button className="rd-btn rd-btn" onClick={cancel} disabled={busy}>Cancel test</button> : null}
            {!hub.online ? <small>Bring the paired Hub online to enable the test.</small> : null}
            {hub.online ? <small>The tablet downloads the local model on its first run. Keep Wi-Fi on and allow about 400 MiB free storage.</small> : null}
          </div>
        </div>
      </Section>

      {run ? (
        <Section title="Test status" subtitle={"Started " + stamp(run.createdAt) + " · last update " + stamp(run.updatedAt)}>
          <div className="visual-lab__stats">
            <div><span>Status</span><strong>{STATUS[run.status] || run.status}</strong></div>
            <div><span>Steps</span><strong>{run.step || 0}</strong></div>
            <div><span>Local model</span><strong>{run.provider ? run.provider + " / " + run.model : "—"}</strong></div>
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

      <p className="visual-lab__disclaimer">This lab submits only its local synthetic demo form. Real LinkedIn Easy Apply uses the separate Accessibility-first LinkedIn runner: saved profile/rules and answer bank first, Groq for suitable unknown text questions, and your own Qwen model for suggestions and nightly learning. Sensitive or uncertain questions wait for your answer; real submission stays behind the existing explicit submit setting.</p>
    </div>
  );
}
