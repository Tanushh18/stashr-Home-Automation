import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../../api/client";
import "./AIManagerPanel.css";

const bytes = (n) => !Number.isFinite(Number(n)) || Number(n) <= 0 ? "–" : (Number(n) / 1024 ** 3).toFixed(2) + " GB";
const when = (v) => v ? new Date(v).toLocaleString() : "–";
const short = (v, n = 150) => String(v || "").length > n ? String(v).slice(0, n) + "…" : String(v || "");
const errText = (e, fallback) => api.errorMessage(e, fallback);

function State({ value }) {
  const v = String(value || "unknown").toLowerCase();
  const tone = ["completed", "approved", "ok", "running", "training", "online", "tracking", "installed", "loaded"].includes(v) ? "good" : ["failed", "rejected", "error", "offline"].includes(v) ? "bad" : "wait";
  return <span className={"aim__state aim__state--" + tone}>{value || "unknown"}</span>;
}

function TrainingState({ label, data }) {
  return (
    <div className="aim__training-card">
      <div className="aim__row"><strong>{label}</strong><State value={data && data.available ? "tracking" : "not found"} /></div>
      {data && data.available ? (
        <p>{Number(data.steps || 0).toLocaleString()} training steps{data.live ? " · " + Math.round((data.live.agree || 0) * 100) + "% held-out agreement · " + data.live.of + " tests" : " · no promoted checkpoint yet"}</p>
      ) : <p>No local training checkpoint was found on this machine.</p>}
      {data && data.live && data.live.at ? <small>Last accepted checkpoint: {data.live.at}</small> : null}
    </div>
  );
}

export default function AIManagerPanel() {
  const [overview, setOverview] = useState(null);
  const [examples, setExamples] = useState([]);
  const [modelStatus, setModelStatus] = useState(null);
  const [modelStatusError, setModelStatusError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [scope, setScope] = useState("general");
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState("");
  const [targetSource, setTargetSource] = useState("manual");
  const [teacherModel, setTeacherModel] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [next, queue] = await Promise.all([api.getAiManager(), api.getAiLearningExamples()]);
      setOverview(next);
      setExamples(queue.examples || []);
      setError("");
    } catch (e) {
      setError(errText(e, "Could not read AI Manager. Confirm that the updated Stashr API has been deployed."));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  const refreshModelStatus = useCallback(async () => {
    try { setModelStatus(await api.getModelTrainingStatus()); setModelStatusError(""); }
    catch (e) { setModelStatusError(errText(e, "Could not read live model-training status.")); }
  }, []);
  useEffect(() => {
    refreshModelStatus();
    const timer = setInterval(refreshModelStatus, 5000);
    return () => clearInterval(timer);
  }, [refreshModelStatus]);
  const pullRunning = overview && overview.pullJob && overview.pullJob.status === "running";
  useEffect(() => {
    if (!pullRunning) return undefined;
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [pullRunning, refresh]);

  const installed = useMemo(() => new Set((overview && overview.local && overview.local.models || []).map((m) => m.name)), [overview]);
  const unloadModel = async (model) => {
    setSaving(true); setError(""); setNotice("");
    try {
      await api.unloadAiModel(model);
      setNotice(model + " unloaded from memory. Its model files remain installed.");
      await refresh();
    } catch (e) { setError(errText(e, "Could not unload the model.")); }
    finally { setSaving(false); }
  };

  const startPull = async (model) => {
    setSaving(true); setNotice(""); setError("");
    try {
      await api.pullAiModel(model);
      setNotice("Download started. Progress will refresh here; existing models are untouched.");
      await refresh();
    } catch (e) { setError(errText(e, "Could not start the model download.")); }
    finally { setSaving(false); }
  };

  const draftWithGroq = async () => {
    if (!confirmed) { setError("Confirm that the prompt is sanitized before sending it to Groq."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api.draftAiLearningExample({ scope, prompt, consent: true, sanitized: true });
      setTarget(result.draft || "");
      setTargetSource("groq-teacher");
      setTeacherModel(result.model || "configured Groq model");
      setNotice("Groq drafted an answer. Review and edit it before submitting for approval.");
    } catch (e) { setError(errText(e, "Groq could not draft an answer.")); }
    finally { setSaving(false); }
  };

  const addExample = async (event) => {
    event.preventDefault();
    setSaving(true); setError(""); setNotice("");
    try {
      await api.addAiLearningExample({ scope, prompt, target, source: targetSource, model: teacherModel, consent: confirmed, sanitized: confirmed });
      setPrompt(""); setTarget(""); setTargetSource("manual"); setTeacherModel(""); setConfirmed(false);
      setNotice("Example added to the pending review queue. It will not be exported until approved.");
      await refresh();
    } catch (e) { setError(errText(e, "Could not save the training example.")); }
    finally { setSaving(false); }
  };

  const reviewExample = async (id, action) => {
    setSaving(true); setError(""); setNotice("");
    try {
      await api.reviewAiLearningExample(id, action);
      setNotice(action === "approve" ? "Example approved for the curated training export." : "Example rejected and excluded from training.");
      await refresh();
    } catch (e) { setError(errText(e, "Could not update the example.")); }
    finally { setSaving(false); }
  };

  const exportExamples = async () => {
    setSaving(true); setError("");
    try {
      const blob = await api.downloadAiLearningExamples();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "stashr-approved-ai-examples.ndjson";
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      setNotice("Downloaded approved, sanitized examples as NDJSON.");
    } catch (e) { setError(errText(e, "Could not export approved examples.")); }
    finally { setSaving(false); }
  };

  const pullJob = overview && overview.pullJob;
  const local = overview && overview.local;
  const host = overview && overview.host;
  const learning = overview && overview.learning;
  const shared = learning && learning.sharedExamples || {};
  const pending = examples.filter((x) => x.status === "pending");
  const trainingModels = modelStatus && modelStatus.models || {};
  const trainingRows = [
    { key: "placesByPhone", label: "Places by Phone", data: trainingModels.placesByPhone, detail: (d) => (d.samples || 0).toLocaleString() + " location samples · " + (d.phones == null ? "phone count available after run" : d.phones + " phones") + " · " + (d.places || 0) + " learned places", last: (d) => d.lastTrainedAt ? "Last trained " + when(d.lastTrainedAt) : "No completed training recorded yet" },
    { key: "dealRadar", label: "Deal Radar", data: trainingModels.dealRadar, detail: (d) => d.training ? (d.training.labels || 0).toLocaleString() + " labels · epoch " + (d.training.epoch || 0) + "/" + (d.training.epochs || 0) : "Waiting for the next eligible training run", last: (d) => d.lastTickAt ? "Worker checked " + when(d.lastTickAt) : "Worker has not reported a completed tick yet" },
    { key: "jarvis", label: "Jarvis", data: trainingModels.jarvis, detail: (d) => (d.steps || 0).toLocaleString() + " nightly training steps · monthly round " + (d.monthlyDue ? "due" : "not due"), last: (d) => d.lastCheckpoint ? "Last checkpoint " + when(d.lastCheckpoint) : "No nightly checkpoint recorded yet" }
  ];

  return (
    <section className="aim card">
      <header className="aim__header">
        <div>
          <span className="aim__eyebrow">Central AI control plane</span>
          <h2>AI Manager</h2>
          <p>One managed local inference runtime, Groq as the optional cloud teacher, and task-specific learning pipelines.</p>
        </div>
        <button className="btn btn--ghost btn--sm" type="button" onClick={refresh} disabled={loading}>{loading ? "Refreshing…" : "Refresh AI status"}</button>
      </header>

      {error ? <p className="aim__alert aim__alert--error">{error}</p> : null}
      {notice ? <p className="aim__alert aim__alert--ok">{notice}</p> : null}

      <div className="aim__runtime">
        <div className="aim__runtime-main">
          <div className="aim__row"><h3>Local Ollama runtime</h3><State value={local && local.reachable ? "online" : "offline"} /></div>
          <p>{local && local.endpoint ? local.endpoint : "Checking localhost:11434"} · one model at a time</p>
          {local && local.error ? <small>{local.error}</small> : null}
        </div>
        <div className="aim__host-stats">
          <div><strong>{host ? host.cpuCores : "–"}</strong><span>OCPU</span></div>
          <div><strong>{host ? host.freeMemoryGb : "–"} GB</strong><span>Free RAM</span></div>
          <div><strong>{host && host.disk ? host.disk.freeGb : "–"} GB</strong><span>Free disk</span></div>
        </div>
      </div>

      <div className="aim__section">
        <div className="aim__section-head"><div><h3>Installed models</h3><p>Models stay separate; these are the current application role assignments.</p></div></div>
        <div className="aim__roles">
          <div><span>Stashr assistant fallback</span><strong>{overview && overview.roles ? overview.roles.assistant : "–"}</strong></div>
          <div><span>Jarvis local brain</span><strong>{overview && overview.roles ? overview.roles.jarvis : "–"}</strong></div>
          <div><span>Jarvis CPU threads</span><strong>{overview && overview.roles ? overview.roles.jarvisThreads : "–"}</strong></div>
        </div>
        <div className="aim__models">
          {(local && local.models || []).map((m) => {
            const loaded = (local.loaded || []).some((x) => x.name === m.name);
            return <article className="aim__model" key={m.name}>
              <div className="aim__row"><strong>{m.name}</strong><State value={loaded ? "loaded" : "installed"} /></div>
              <p>{m.sizeGb ? m.sizeGb.toFixed(2) + " GB" : bytes(m.sizeBytes)}{m.parameterSize ? " · " + m.parameterSize : ""}{m.quantization ? " · " + m.quantization : ""}</p>
              <div className="aim__model-foot"><small>Updated {when(m.modifiedAt)}</small>{loaded ? <button className="btn btn--ghost btn--sm" type="button" disabled={saving} onClick={() => unloadModel(m.name)}>Unload from RAM</button> : null}</div>
            </article>;
          })}
          {local && local.reachable && !(local.models || []).length ? <p className="aim__empty">No Ollama models are installed.</p> : null}
        </div>
        <h4 className="aim__subheading">Benchmark candidates</h4>
        <p className="aim__hint">Downloads are optional and never change the active model. The server requires at least 8 GB free disk and 6 GB available RAM.</p>
        <div className="aim__candidates">
          {(overview && overview.candidates || []).map((m) => (
            <article className="aim__candidate" key={m.name}>
              <div><strong>{m.label}</strong><small>{m.purpose} · approximately {m.approximateDownloadGb} GB</small></div>
              {installed.has(m.name) ? <State value="installed" /> : <button className="btn btn--secondary btn--sm" type="button" disabled={saving || !local || !local.reachable || !(overview.safety && overview.safety.pullAllowed) || pullRunning} onClick={() => startPull(m.name)}>Download</button>}
            </article>
          ))}
        </div>
        {pullJob ? <div className="aim__job">
          <div className="aim__row"><strong>Model download: {pullJob.model}</strong><State value={pullJob.status} /></div>
          <small>Started {when(pullJob.startedAt)}{pullJob.finishedAt ? " · finished " + when(pullJob.finishedAt) : ""}</small>
          {pullJob.error ? <p>{pullJob.error}</p> : null}
          <pre>{(pullJob.lines || []).join("\n") || "Waiting for download output…"}</pre>
        </div> : null}
      </div>

      <div className="aim__section">
        <div className="aim__section-head"><div><h3>Provider and task routing</h3><p>Groq keys are never returned to the browser; only counts and existing pool limits are shown.</p></div></div>
        <div className="aim__provider-top"><div><strong>{overview && overview.groq ? overview.groq.keyCount : 0}</strong><span>Configured Groq keys</span></div><span>Existing Groq Pool controls quotas and per-service key assignments.</span></div>
        <div className="aim__provider-list">
          {(overview && overview.groq && overview.groq.services || []).map((s) => (
            <div className="aim__provider" key={s.id}>
              <div><strong>{s.label}</strong><small>{s.keyCount} permitted key(s) · {s.requestsToday} requests · {s.tokensToday.toLocaleString()} tokens today</small></div>
              <State value={s.status} />
            </div>
          ))}
        </div>
        <p className="aim__hint">Open <a href="/groq">Groq Pool</a> to configure existing provider budgets. Groq is an inference/teacher service here, not an automatic fine-tuning service.</p>
      </div>

      <div className="aim__section">
        <div className="aim__section-head"><div><h3>Existing learning pipelines</h3><p>These remain task-specific and continue to use their own quality gates.</p></div></div>
        <div className="aim__training">
          <TrainingState label="LinkedIn / Stashr Qwen" data={learning && learning.linkedin} />
          <TrainingState label="Jarvis" data={learning && learning.jarvis} />
          <div className="aim__training-card"><div className="aim__row"><strong>Deal Radar</strong><State value="existing pipeline" /></div><p>Groq-labelled deal examples train the structured title, price and deal classifier; promotion is evaluated against a held-out split.</p><small>Managed on the existing Deal Model page.</small></div>
        </div>
      </div>

      <div className="aim__section">
        <div className="aim__section-head"><div><h3>Live model-training status</h3><p>Refreshes every 5 seconds. Status is reported by the running server, not inferred from whether a model is loaded in RAM.</p></div><span className="aim__hint">{modelStatus && modelStatus.generatedAt ? "Updated " + when(modelStatus.generatedAt) : "Connecting…"}</span></div>
        {modelStatusError ? <p className="aim__alert aim__alert--error">{modelStatusError}</p> : null}
        <div className="aim__training-status">
          {trainingRows.map(({ key, label, data, detail, last }) => <article className="aim__training-card" key={key}>
            <div className="aim__row"><strong>{label}</strong><State value={data && data.running ? "training" : key === "jarvis" ? "scheduled / idle" : "not training"} /></div>
            <p>{data ? detail(data) : "Waiting for status…"}</p>
            <small>{data ? last(data) : ""}{data && data.running && data.step ? " · " + data.step : ""}</small>
            {data && data.lastError ? <small className="aim__training-error">{data.lastError}</small> : null}
          </article>)}
        </div>
      </div>

      <div className="aim__section">
        <div className="aim__section-head">
          <div><h3>Approved shared learning dataset</h3><p>Only sanitized examples you explicitly submit and approve are included. Raw chats and private app records are not collected.</p></div>
          <button className="btn btn--secondary btn--sm" type="button" onClick={exportExamples} disabled={saving || !(shared.approved > 0)}>Export approved ({shared.approved || 0})</button>
        </div>
        <div className="aim__counts">
          <div><strong>{shared.pending || 0}</strong><span>Pending</span></div>
          <div><strong>{shared.approved || 0}</strong><span>Approved</span></div>
          <div><strong>{shared.rejected || 0}</strong><span>Rejected</span></div>
        </div>
        <form className="aim__form" onSubmit={addExample}>
          <label>Dataset scope
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="general">General AI</option><option value="stashr">Stashr</option><option value="dealradar">Deal Radar</option>
            </select>
          </label>
          <label>Sanitized prompt
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={4000} rows={3} placeholder="Enter a non-sensitive example prompt…" required />
          </label>
          <label>Target answer {targetSource === "groq-teacher" ? "(Groq draft — review before submitting)" : ""}
            <textarea value={target} onChange={(e) => { setTarget(e.target.value); setTargetSource("manual"); }} maxLength={6000} rows={3} placeholder="Enter the corrected answer you want the model to learn…" required />
          </label>
          <button className="btn btn--secondary btn--sm" type="button" onClick={draftWithGroq} disabled={saving || prompt.trim().length < 5 || !confirmed}>Draft answer with Groq</button>
          <label className="aim__consent"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I have removed personal data, passwords, API keys, private messages and confidential information, and approve this example for training.</label>
          <button className="btn btn--primary" type="submit" disabled={saving || !confirmed || prompt.trim().length < 5 || target.trim().length < 2}>{saving ? "Saving…" : "Submit for review"}</button>
        </form>
        <div className="aim__queue">
          <h4>Recent examples awaiting review ({pending.length})</h4>
          {pending.slice(0, 20).map((row) => (
            <article className="aim__example" key={row._id}>
              <div className="aim__row"><strong>{row.scope} · {row.source}</strong><State value={row.status} /></div>
              <p><b>Prompt:</b> {short(row.prompt, 220)}</p><p><b>Target:</b> {short(row.target, 260)}</p>
              <small>Submitted {when(row.createdAt)} by {row.submittedByEmail || "admin"}</small>
              <div className="aim__actions">
                <button className="btn btn--secondary btn--sm" type="button" disabled={saving} onClick={() => reviewExample(row._id, "approve")}>Approve</button>
                <button className="btn btn--ghost btn--sm" type="button" disabled={saving} onClick={() => reviewExample(row._id, "reject")}>Reject</button>
              </div>
            </article>
          ))}
          {!pending.length ? <p className="aim__empty">No examples are waiting for review.</p> : null}
        </div>
      </div>
      <p className="aim__footnote">Model downloads and shared-dataset exports are explicit admin actions. This page does not automatically replace production models or launch GPU training.</p>
    </section>
  );
}
