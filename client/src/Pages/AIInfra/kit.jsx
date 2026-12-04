import React, { useState } from "react";

export const n = (v) => (v == null || Number.isNaN(Number(v)) ? "–" : Number(v).toLocaleString("en-IN"));
export const when = (v) => (v ? new Date(v).toLocaleString() : "never");
export const gb = (b) => (!Number(b) ? "–" : (Number(b) / 1024 ** 3).toFixed(2) + " GB");
export const lim = (v) => (v ? n(v) : "unlimited");
export const PERMS = ["chat", "models", "usage", "account"];

export function Tone({ v, children }) {
  const t = ["ok", "active", "online", "up", "loaded", "success"].includes(v) ? "good" : ["bad", "revoked", "expired", "offline", "down", "failed", "suspended"].includes(v) ? "bad" : "wait";
  return <span className={"aii-chip aii-chip--" + t}>{children || v}</span>;
}
export const Kpi = ({ label, value, note }) => <div className="aii-kpi"><span>{label}</span><b>{value}</b>{note ? <small>{note}</small> : null}</div>;
export const Card = ({ title, hint, actions, children }) => (
  <section className="aii-card">
    {(title || actions) && <div className="aii-row aii-between"><div><h2>{title}</h2>{hint ? <p className="aii-dim">{hint}</p> : null}</div>{actions}</div>}
    {children}
  </section>
);
export const Empty = ({ children }) => <p className="aii-dim aii-empty">{children}</p>;

/** Plain SVG bar chart for a day series: one value field, labelled axis ends, a title per bar. */
export function Bars({ series, field, label, height = 90 }) {
  const max = Math.max(1, ...series.map((d) => d[field] || 0));
  const w = 100 / Math.max(1, series.length);
  return (
    <figure className="aii-chart">
      <figcaption>{label}</figcaption>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" role="img" aria-label={label} style={{ height }}>
        {series.map((d, i) => { const h = ((d[field] || 0) / max) * (height - 4); return <rect key={d.day} x={i * w + w * 0.12} y={height - h} width={w * 0.76} height={Math.max(h, d[field] ? 1 : 0)} rx="0.6" className="aii-bar"><title>{`${d.day}: ${n(d[field] || 0)}`}</title></rect>; })}
      </svg>
      <div className="aii-axis"><span>{series[0] && series[0].day.slice(5)}</span><span>peak {n(max)}</span><span>{series.length && series[series.length - 1].day.slice(5)}</span></div>
    </figure>
  );
}

export function Meter({ value, max, warn = 0.8 }) {
  const f = max > 0 ? Math.min(1, value / max) : 0;
  return <div className={"aii-meter" + (f >= 1 ? " is-hot" : f >= warn ? " is-warm" : "")}><div style={{ width: f * 100 + "%" }} /></div>;
}

export function Table({ head, rows, empty = "Nothing yet." }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className="aii-scroll"><table className="aii-table"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.key ?? i}>{r.cells.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>;
}

/** Shown once after a key is created or rotated. The key lives only in this component's state: never in storage, never re-fetchable. */
export function SecretOnce({ secret, onDone }) {
  const [copied, setCopied] = useState(false);
  if (!secret) return null;
  const copy = async () => { try { await navigator.clipboard.writeText(secret.key); setCopied(true); } catch { setCopied(false); } };
  return (
    <div className="aii-secret" role="alert">
      <b>Copy your new API key now</b>
      <p className="aii-dim">{secret.notice} Name: {secret.record.name}.</p>
      <code>{secret.key}</code>
      <div className="aii-row"><button type="button" className="btn btn--primary btn--sm" onClick={copy}>{copied ? "Copied" : "Copy key"}</button><button type="button" className="btn btn--ghost btn--sm" onClick={onDone}>I saved it, hide this</button></div>
    </div>
  );
}

export function Field({ label, children, hint }) { return <label className="aii-field"><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>; }

export function PermPicker({ value, onChange }) {
  return <div className="aii-row aii-wrap">{PERMS.map((p) => <label key={p} className="aii-check"><input type="checkbox" checked={value.includes(p)} onChange={(e) => onChange(e.target.checked ? [...value, p] : value.filter((x) => x !== p))} />{p}</label>)}</div>;
}
export function ModelPicker({ models, value, onChange }) {
  return <div className="aii-row aii-wrap">{models.map((m) => <label key={m} className="aii-check"><input type="checkbox" checked={value.includes(m)} onChange={(e) => onChange(e.target.checked ? [...value, m] : value.filter((x) => x !== m))} />{m}</label>)}{!models.length && <span className="aii-dim">No models registered.</span>}</div>;
}
export function LimitFields({ value, onChange, names = [["rpm", "Requests / minute"], ["dailyRequests", "Requests / day"], ["monthlyRequests", "Requests / month"], ["dailyTokens", "Tokens / day"], ["monthlyTokens", "Tokens / month"]] }) {
  return <div className="aii-limits">{names.map(([k, l]) => <Field key={k} label={l} hint="0 = unlimited"><input type="number" min="0" value={value[k] ?? 0} onChange={(e) => onChange({ ...value, [k]: Number(e.target.value) })} /></Field>)}</div>;
}
