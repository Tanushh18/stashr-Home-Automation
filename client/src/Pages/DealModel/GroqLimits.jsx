import React, { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { getGroqLimits, refreshGroqLimits } from "../../api/client";
import { usePolling } from "../Render/renderHooks";
import "./DealModel.css";
import "./GroqLimits.css";

const n = (v) => (v == null ? "–" : Number(v).toLocaleString("en-IN"));
const dur = (s) => {
  if (s == null) return "–";
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
};
const ago = (s) => (s == null ? "never" : s < 5 ? "just now" : `${dur(s)} ago`);
const KIND = { RPD: "requests per day", RPM: "requests per minute", TPD: "tokens per day", TPM: "tokens per minute" };

/** used / limit as a bar. `left` is what Groq says remains (so used = limit - left, counting every app on that organisation). */
function Gauge({ left, limit, label, note }) {
  if (limit == null || left == null) return <div className="gl-gauge"><div className="gl-gauge-top"><span>{label}</span><b className="dm-dim">not reported yet</b></div><div className="dm-bar" /></div>;
  const used = Math.max(0, limit - left), frac = limit ? used / limit : 0;
  return (
    <div className="gl-gauge">
      <div className="gl-gauge-top"><span>{label}</span><b>{n(left)} left of {n(limit)}</b></div>
      <div className={`dm-bar ${frac > 0.9 ? "gl-hot" : frac > 0.7 ? "gl-warm" : ""}`} title={`${n(used)} used`}><div style={{ width: `${Math.min(100, frac * 100)}%` }} /></div>
      <small className="dm-dim">{note}</small>
    </div>
  );
}

function Bars({ days, field, title }) {
  const max = Math.max(1, ...days.map((d) => d[field]));
  return (
    <div>
      <div className="dm-dim">{title}</div>
      <svg viewBox="0 0 280 54" className="gl-bars" role="img" aria-label={title}>
        {days.map((d, i) => {
          const h = (d[field] / max) * 44;
          return <g key={d.date}><title>{`${d.date}: ${n(d[field])}${d.limited ? ` · ${d.limited} rate-limited` : ""}`}</title><rect x={i * 20 + 2} y={48 - h} width="15" height={Math.max(1, h)} className={d.limited ? "gl-bar gl-bar--hit" : "gl-bar"} rx="2" /></g>;
        })}
      </svg>
    </div>
  );
}

function ModelRow({ m }) {
  const l = m.limits, hit = m.lastHit;
  const dayHit = hit && hit.kind === "TPD" && hit.ago < 86400;
  return (
    <div className="gl-model">
      <div className="gl-model-head">
        <code>{m.model}</code>
        <span className="dm-dim">{l ? `Groq reported ${ago(l.secondsAgo)}` : "Groq has not reported limits for this model yet"}</span>
      </div>
      <div className="gl-gauges">
        <Gauge label="Requests per day" left={l?.remainingRequests} limit={l?.limitRequests} note={l ? `daily reset in ${dur(l.requestsResetIn)} · this server today: ${n(m.today.requests)}` : `this server today: ${n(m.today.requests)}`} />
        <Gauge label="Tokens per minute" left={l?.remainingTokens} limit={l?.limitTokens} note={l ? `window refills in ${dur(l.tokensResetIn)}` : ""} />
        <div className="gl-gauge">
          <div className="gl-gauge-top"><span>Tokens per day</span>{dayHit ? <b>{n(hit.limit - hit.used)} left of {n(hit.limit)}</b> : <b className="dm-dim">not reported by Groq</b>}</div>
          <div className={`dm-bar ${dayHit ? "gl-hot" : ""}`}>{dayHit && <div style={{ width: `${Math.min(100, (hit.used / hit.limit) * 100)}%` }} />}</div>
          <small className="dm-dim">{dayHit ? `exact numbers from Groq's ${ago(hit.ago)} rate-limit answer` : "Groq only states it when the limit is reached"} · this server today: {n(m.today.promptTokens + m.today.completionTokens)} tokens</small>
        </div>
      </div>
      <div className="gl-model-foot">
        <span>today: <b>{n(m.today.requests)}</b> requests · <b>{n(m.today.ok)}</b> ok · <b className={m.today.limited ? "dm-bad" : ""}>{n(m.today.limited)}</b> limited · {n(m.today.failed)} failed</span>
        {hit && <span className="dm-bad">last limit hit {ago(hit.ago)}: {KIND[hit.kind] || "rate limit"}{hit.limit != null ? ` (limit ${n(hit.limit)}, used ${n(hit.used)}, asked ${n(hit.requested)})` : ""}{hit.retrySec ? ` · retry in ${dur(hit.retrySec)}` : ""}</span>}
      </div>
      <div className="gl-spark"><Bars days={m.days} field="tokens" title="Tokens used per day (this server), 14 days" /><Bars days={m.days} field="requests" title="Requests per day (this server), 14 days" /></div>
    </div>
  );
}

export default function GroqLimits() {
  const [o, setO] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setO(await getGroqLimits()); setErr(""); } catch (e) { setErr(e?.response?.data?.error || "Could not load the Groq limits."); }
  }, []);
  usePolling(load, 5000);
  React.useEffect(() => { void load(); }, [load]);

  const refresh = async () => {
    setBusy(true);
    try { await refreshGroqLimits(); toast.info("Asking Groq for the current limits…"); [1500, 4000, 8000].forEach((ms) => setTimeout(load, ms)); } catch (e) { toast.error(e?.response?.data?.error || "Could not refresh."); }
    setTimeout(() => setBusy(false), 8000);
  };

  if (!o) return <main className="dm-page"><p className="dm-dim">{err || "Loading…"}</p></main>;
  const t = o.totals;
  const cooling = o.keys.reduce((s, k) => s + k.cooling.length, 0);
  return (
    <main className="dm-page">
      <header className="dm-head">
        <div>
          <h1>Groq limits &amp; usage</h1>
          <p className="dm-dim">Used by the <Link to="/deal-model">deal model</Link> to label posts. Every number below is what Groq itself reported (response headers and rate-limit answers) or this server's own count.</p>
        </div>
        <div className="dm-chips">
          <span className={`dm-chip ${o.configured ? "is-ok" : "is-bad"}`}>{o.keys.length} key{o.keys.length === 1 ? "" : "s"}</span>
          <button className="dm-btn dm-btn--main" disabled={busy || !o.configured} onClick={refresh}>{busy || o.refreshing ? "Asking Groq…" : "Refresh limits now"}</button>
        </div>
      </header>
      {err && <p className="dm-err">{err}</p>}

      <section className="dm-kpis">
        <div><span>Requests today</span><b>{n(t.requests)}</b><small>{n(t.ok)} answered</small></div>
        <div><span>Tokens today</span><b>{n(t.promptTokens + t.completionTokens)}</b><small>{n(t.promptTokens)} in · {n(t.completionTokens)} out</small></div>
        <div><span>Rate-limit hits today</span><b className={t.limited ? "dm-bad" : ""}>{n(t.limited)}</b><small>{n(t.failed)} other failures</small></div>
        <div><span>Cooling down now</span><b>{cooling}</b><small>key/model pairs waiting for a reset</small></div>
      </section>

      <section className="dm-card gl-notes">
        <h2>How to read this</h2>
        <ul>
          <li><b>Requests per day</b> and <b>tokens per minute</b> come from the headers on every Groq answer. <b>Tokens per day</b> is not in any header: it appears with exact numbers only after Groq has refused a request because of it.</li>
          <li>Limits belong to the Groq <b>organisation and model</b>, not to a key. Keys from the <b>same Groq account share one limit</b>; keys from <b>different accounts add up</b>. {o.orgs.length ? o.orgs.map((g) => `${g.org} has ${g.keys.length} key${g.keys.length > 1 ? "s" : ""} (${g.keys.join(", ")})`).join("; ") + "." : "An organisation is shown once Groq has named it in a rate-limit answer."}</li>
          <li>“Refresh limits now” asks every key and model one 1-token question (one request each) to read the current numbers. Nothing is shown until Groq has sent it.</li>
          <li>Add keys on the server as <code>GROQ_API_KEY_2</code> … <code>_5</code> or <code>GROQ_API_KEYS=a,b,c</code>; the deal model then labels one batch per key in parallel (up to 4).</li>
        </ul>
      </section>

      {o.keys.length === 0 && <section className="dm-card"><p className="dm-dim">No Groq key is configured on this server.</p></section>}
      {o.keys.map((k) => (
        <section key={k.id} className="dm-card">
          <div className="dm-row dm-wrap">
            <h2>Key <code>{k.id}</code></h2>
            {k.org && <span className="dm-chip">{k.org}</span>}
            {k.cooling.map((c) => <span key={c.model} className="dm-chip is-bad">{c.model}: limited, back in {dur(c.seconds)}</span>)}
            <span className="dm-dim">since this server started: {n(k.calls)} calls · {n(k.ok)} ok · {n(k.limited)} limited · {n(k.failed)} failed{k.lastError ? ` · last error: ${k.lastError}` : ""}</span>
          </div>
          {k.models.map((m) => <ModelRow key={m.model} m={m} />)}
        </section>
      ))}
    </main>
  );
}
