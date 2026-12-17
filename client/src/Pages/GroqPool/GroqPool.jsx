import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import { getGroqLimits, getGroqPool, refreshGroqLimits, saveGroqPool } from "../../api/client";
import { usePolling } from "../Render/renderHooks";
import "./GroqPool.css";

const n = (v) => (v == null ? "–" : Number(v).toLocaleString("en-IN"));
const short = (v) => (v == null ? "–" : v >= 1e6 ? `${(v / 1e6).toFixed(v % 1e6 ? 1 : 0)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(v % 1e3 ? 1 : 0)}K` : String(v));
const dur = (s) => (s == null ? "–" : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const ago = (s) => (s == null ? "never" : s < 5 ? "just now" : `${dur(s)} ago`);
const TABS = [["services", "Services & keys"], ["limits", "Groq limits"], ["usage", "Usage"]];
const KIND = { RPD: "requests per day", RPM: "requests per minute", TPD: "tokens per day", TPM: "tokens per minute" };

/** May this key be used by this service, for an assignment value (the same rule as the server's groqPool.allowedFor). */
const allowed = (assign, service, group) => !assign || assign === "shared" || assign === service || (assign === "stashr" && group === "stashr");
const fromServer = (pool) => ({
  friendPercent: pool.friendPercent ?? 30,
  assign: Object.fromEntries(pool.keys.map((k) => [k.id, k.assign])),
  limits: Object.fromEntries(pool.services.map((s) => [s.id, { enabled: s.limits.enabled !== false, requestsPerDay: s.limits.requestsPerDay || 0, tokensPerDay: s.limits.tokensPerDay || 0 }])),
});

function Meter({ value, limit, tone }) {
  const frac = limit > 0 ? Math.min(1, value / limit) : 0;
  return <div className={`gp-meter ${tone || (frac > 0.9 ? "is-hot" : frac > 0.7 ? "is-warm" : "")}`}><div style={{ width: `${limit > 0 ? frac * 100 : 0}%` }} /></div>;
}

function Status({ s }) {
  const tone = s === "ok" ? "is-ok" : s === "off" ? "is-muted" : s === "no keys" ? "is-warn" : "is-bad";
  return <span className={`gp-chip ${tone}`}>{s === "ok" ? "ready" : s}</span>;
}


/** Split by percent: Deal Radar / Stashr / shared keys, and the friend's share of what Stashr tasks may use (mirrors the server's groqPool.shareOf). */
function RatioCard({ pool, draft, setDraft, keyIds }) {
  const count = keyIds.length;
  const [dr, setDr] = useState(() => Math.round((keyIds.filter((id) => draft.assign[id] === "dealradar").length / Math.max(1, count)) * 100));
  const [st, setSt] = useState(() => Math.round((keyIds.filter((id) => draft.assign[id] === "stashr").length / Math.max(1, count)) * 100));
  const fp = draft.friendPercent ?? 30;
  const drN = Math.min(count, Math.round((count * dr) / 100)), stN = Math.min(count - drN, Math.round((count * st) / 100)), shN = count - drN - stN;
  const stashrPool = stN + shN;
  const friendN = stashrPool < 6 ? 0 : Math.min(stashrPool - 1, Math.max(1, Math.round((stashrPool * fp) / 100)));
  const apply = () => setDraft((d) => ({ ...d, assign: Object.fromEntries(keyIds.map((id, i) => [id, i < drN ? "dealradar" : i < drN + stN ? "stashr" : "shared"])) }));
  const group = (g) => pool.services.filter((s) => s.group === g);
  const sum = (list, f) => list.reduce((t, s) => t + (s.today[f] || 0), 0);
  const total = Math.max(1, sum(pool.services, "requests"));
  const drReq = sum(group("dealradar"), "requests"), stReq = sum(group("stashr"), "requests"), friendReq = sum(group("stashr"), "friendRequests");
  const pct = (v) => `${Math.round((v / total) * 100)}%`;
  return (
    <section className="gp-card">
      <h2>Ratio</h2>
      <div className="gp-row gp-wrap">
        <label>Deal Radar <input type="number" min="0" max="100" value={dr} onChange={(e) => setDr(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} /> %</label>
        <label>Stashr tasks <input type="number" min="0" max="100" value={st} onChange={(e) => setSt(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} /> %</label>
        <span className="gp-dim">shared (anyone): {shN} key{shN === 1 ? "" : "s"}</span>
        <label>Friend gets <input type="number" min="5" max="90" value={fp} onChange={(e) => setDraft((d) => ({ ...d, friendPercent: Math.max(5, Math.min(90, Number(e.target.value) || 30)) }))} /> % of what Stashr tasks may use</label>
        <button type="button" className="gp-btn" onClick={apply} disabled={!count || dr + st > 100}>Apply ratio</button>
      </div>
      <p className="gp-dim">
        Of {count} keys: Deal Radar {drN}, Stashr tasks {stN}, shared {shN}. Stashr tasks may use {stashrPool}: {friendN ? `you ${stashrPool - friendN}, friend ${friendN}` : "you and the friend share them all (fewer than 6)"}.
        {dr + st > 100 && " Deal Radar and Stashr add up to more than 100 %."}
      </p>
      <p className="gp-dim">
        Today's requests: Deal Radar {count ? pct(drReq) : "–"} ({n(drReq)}), Stashr tasks {pct(stReq)} ({n(stReq)}) of which the friend {n(friendReq)}. Applying only fills the tables below; nothing changes until you press Save.
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ tab 1: who uses which key, and the limits per service
function ServicesTab({ pool, lim, draft, setDraft, dirty, onSave, saving, onReset }) {
  const keyIds = pool.keys.map((k) => k.id);
  const orgOf = Object.fromEntries((lim?.keys || []).map((k) => [k.id, k.org]));
  const coolOf = Object.fromEntries((lim?.keys || []).map((k) => [k.id, k.cooling || []]));
  const [dealRadarKeys, setDealRadarKeys] = useState(Math.min(keyIds.length, Math.max(1, Math.ceil(keyIds.length / 2))));
  const setAssign = (id, v) => setDraft((d) => ({ ...d, assign: { ...d.assign, [id]: v } }));
  const setLimit = (sid, patch) => setDraft((d) => ({ ...d, limits: { ...d.limits, [sid]: { ...d.limits[sid], ...patch } } }));
  const split = () => setDraft((d) => ({ ...d, assign: Object.fromEntries(keyIds.map((id, i) => [id, i < dealRadarKeys ? "dealradar" : "stashr"])) }));
  const shareAll = () => setDraft((d) => ({ ...d, assign: Object.fromEntries(keyIds.map((id) => [id, "shared"])) }));
  const totals = pool.services.reduce((t, s) => ({ r: t.r + s.today.requests, k: t.k + s.today.tokens, problems: t.problems + (s.status !== "ok" && s.status !== "off" ? 1 : 0) }), { r: 0, k: 0, problems: 0 });
  const stashrKeys = keyIds.length - dealRadarKeys;

  return (
    <>
      <section className="gp-kpis">
        <div><span>Groq keys in the environment</span><b>{pool.envKeyCount}</b><small>counted from the server's env; a new key appears here after a restart</small></div>
        <div><span>Requests today</span><b>{n(totals.r)}</b><small>all services together</small></div>
        <div><span>Tokens today</span><b>{n(totals.k)}</b><small>as Groq counted them</small></div>
        <div><span>Services needing a look</span><b className={totals.problems ? "gp-bad" : ""}>{totals.problems}</b><small>over their limit or without a key</small></div>
      </section>

      <RatioCard pool={pool} draft={draft} setDraft={setDraft} keyIds={keyIds} />

      <section className="gp-card">
        <h2>Quick split</h2>
        <div className="gp-row gp-wrap">
          <label>Deal Radar gets <input type="number" min="0" max={keyIds.length} value={dealRadarKeys} onChange={(e) => setDealRadarKeys(Math.max(0, Math.min(keyIds.length, Number(e.target.value) || 0)))} /> of {keyIds.length} keys</label>
          <span className="gp-dim">Stashr's own tasks (LinkedIn, Jarvis, Assistant, AI diagnosis) get the other {stashrKeys}.</span>
          <button type="button" className="gp-btn" onClick={split} disabled={!keyIds.length}>Apply split</button>
          <button type="button" className="gp-btn" onClick={shareAll} disabled={!keyIds.length}>Share all keys</button>
        </div>
        <p className="gp-dim">Applying only fills the table below; nothing changes until you press Save. Groq's limits belong to the Groq account behind a key: keys of one account share them, keys of different accounts add up.</p>
      </section>

      <section className="gp-card">
        <h2>Services</h2>
        <div className="gp-scroll">
          <table className="gp-table">
            <thead><tr><th>Service</th><th>Keys it may use</th><th>Status</th><th>Today</th><th>Daily limit · requests</th><th>Daily limit · tokens</th><th>On</th></tr></thead>
            <tbody>
              {pool.services.map((s) => {
                const d = draft.limits[s.id] || {};
                const mine = keyIds.filter((id) => allowed(draft.assign[id], s.id, s.group));
                return (
                  <tr key={s.id} className={d.enabled === false ? "is-off" : ""}>
                    <td><b>{s.label}</b><div className="gp-dim">{s.hint}</div></td>
                    <td>{mine.length ? mine.map((id) => <code key={id} className="gp-key">{id}</code>) : <span className="gp-dim">none</span>}<div className="gp-dim">{mine.length} key{mine.length === 1 ? "" : "s"}</div></td>
                    <td><Status s={s.status} /></td>
                    <td className="gp-today"><div>{n(s.today.requests)} req · {short(s.today.tokens)} tok</div>
                      {d.requestsPerDay > 0 && <Meter value={s.today.requests} limit={d.requestsPerDay} />}
                      {d.tokensPerDay > 0 && <Meter value={s.today.tokens} limit={d.tokensPerDay} />}
                      {s.today.blocked > 0 && <div className="gp-dim">{s.today.blocked} blocked</div>}
                    </td>
                    <td><input type="number" min="0" value={d.requestsPerDay || ""} placeholder="no cap" onChange={(e) => setLimit(s.id, { requestsPerDay: Number(e.target.value) || 0 })} aria-label={`${s.label} requests per day`} /></td>
                    <td><input type="number" min="0" value={d.tokensPerDay || ""} placeholder="no cap" onChange={(e) => setLimit(s.id, { tokensPerDay: Number(e.target.value) || 0 })} aria-label={`${s.label} tokens per day`} /></td>
                    <td><label className="gp-switch"><input type="checkbox" checked={d.enabled !== false} onChange={(e) => setLimit(s.id, { enabled: e.target.checked })} aria-label={`${s.label} on`} /><span /></label></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="gp-dim">A service that is off, over its limit or without a key simply does not call Groq: Deal Radar uses the in-house model, Jarvis its local model, the Assistant another provider. Counted by this server, per UTC day.</p>
      </section>

      <section className="gp-card">
        <h2>Keys</h2>
        <div className="gp-scroll">
          <table className="gp-table">
            <thead><tr><th>Key</th><th>Assigned to</th><th>Services that may use it</th><th>State</th></tr></thead>
            <tbody>
              {pool.keys.map((k) => {
                const cool = coolOf[k.id] || [];
                return (
                  <tr key={k.id}>
                    <td><code className="gp-key">{k.id}</code>{orgOf[k.id] && <div className="gp-dim">{orgOf[k.id]}</div>}</td>
                    <td>
                      <select value={draft.assign[k.id] || "shared"} onChange={(e) => setAssign(k.id, e.target.value)} aria-label={`Who may use ${k.id}`}>
                        {pool.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </td>
                    <td>{pool.services.filter((s) => allowed(draft.assign[k.id], s.id, s.group)).map((s) => <span key={s.id} className="gp-chip">{s.label}</span>)}</td>
                    <td>{cool.length ? <span className="gp-chip is-bad" title={cool.map((c) => `${c.model} back in ${dur(c.seconds)}`).join(", ")}>limited on {cool.length} model{cool.length > 1 ? "s" : ""}</span> : <span className="gp-chip is-ok">ready</span>}</td>
                  </tr>
                );
              })}
              {!pool.keys.length && <tr><td colSpan="4" className="gp-dim">No Groq key found in the server's environment. Add <code>GROQ_API_KEY</code>, <code>GROQ_API_KEY_2</code> … or <code>GROQ_API_KEYS=a,b,c</code>.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="gp-dim">Add as many keys as you like in the environment (<code>GROQ_API_KEY</code>, <code>GROQ_API_KEY_2</code>, <code>GROQ_API_KEY_3</code> … or <code>GROQ_API_KEYS=a,b,c</code>): a new key shows up here after the restart and is shared by every service until you assign it.</p>
      </section>

      {dirty && (
        <div className="gp-savebar" role="region" aria-label="Unsaved changes">
          <span>You have unsaved changes.</span>
          <button type="button" className="gp-btn" onClick={onReset} disabled={saving}>Discard</button>
          <button type="button" className="gp-btn gp-btn--main" onClick={onSave} disabled={saving}>{saving ? "Saving…" : "Save changes"}</button>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ tab 2: what Groq itself reports, one compact matrix
function Cell({ m }) {
  const l = m.limits, hit = m.lastHit && m.lastHit.ago < 86400 ? m.lastHit : null;
  if (!l) return <td className="gp-cell is-none"><span className="gp-dim">not reported yet</span>{hit && <div className="gp-bad">limit hit</div>}</td>;
  const day = l.limitRequests ? l.limitRequests - (l.remainingRequests ?? 0) : 0, min = l.limitTokens ? l.limitTokens - (l.remainingTokens ?? 0) : 0;
  const title = [`Reported ${ago(l.secondsAgo)}`, `daily reset in ${dur(l.requestsResetIn)}`, `minute window refills in ${dur(l.tokensResetIn)}`, hit ? `last limit hit ${ago(hit.ago)}: ${KIND[hit.kind] || "rate limit"}${hit.limit != null ? ` (limit ${n(hit.limit)}, used ${n(hit.used)})` : ""}` : ""].filter(Boolean).join(" · ");
  return (
    <td className="gp-cell" title={title}>
      <div className="gp-cell-line"><span>Day</span><b>{short(l.remainingRequests)}<i>/{short(l.limitRequests)}</i></b></div><Meter value={day} limit={l.limitRequests} />
      <div className="gp-cell-line"><span>Min</span><b>{short(l.remainingTokens)}<i>/{short(l.limitTokens)}</i></b></div><Meter value={min} limit={l.limitTokens} />
      {hit && <div className="gp-bad gp-small">{KIND[hit.kind] || "limit"} hit {ago(hit.ago)}</div>}
    </td>
  );
}

function LimitsTab({ lim, onRefresh, refreshing }) {
  if (!lim) return <p className="gp-dim">Loading…</p>;
  return (
    <section className="gp-card">
      <div className="gp-row gp-wrap">
        <h2>What Groq reports</h2>
        <button type="button" className="gp-btn gp-btn--main" onClick={onRefresh} disabled={refreshing || !lim.configured}>{refreshing ? "Asking Groq…" : "Refresh now"}</button>
      </div>
      <p className="gp-dim">Left / limit, per key and model. <b>Day</b> = requests per day, <b>Min</b> = tokens per minute, both as Groq reported them with its latest answer (hover a cell for reset times). Tokens per day are not in Groq's headers: they show up in the hover text only after Groq refused a request because of them.</p>
      <div className="gp-scroll">
        <table className="gp-table gp-matrix">
          <thead><tr><th>Key</th>{lim.models.map((m) => <th key={m}><code>{m.replace("openai/", "").replace("qwen/", "")}</code></th>)}</tr></thead>
          <tbody>
            {lim.keys.map((k) => (
              <tr key={k.id}>
                <td><code className="gp-key">{k.id}</code>{k.org && <div className="gp-dim">{k.org}</div>}{k.cooling.length > 0 && <div className="gp-bad gp-small">{k.cooling.map((c) => `${c.model.split("/").pop()} back in ${dur(c.seconds)}`).join(", ")}</div>}</td>
                {k.models.map((m) => <Cell key={m.model} m={m} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="gp-details"><summary>How to read this</summary>
        <ul>
          <li>Limits belong to the Groq <b>account (organisation) and model</b>, not to a key: keys of one account show the same numbers and share them; keys of different accounts add up.{lim.orgs.length ? ` Accounts seen so far: ${lim.orgs.map((g) => `${g.org} (${g.keys.join(", ")})`).join("; ")}.` : " An account is named once Groq mentions it in a rate-limit answer."}</li>
          <li>"Refresh now" asks every key and model one tiny question (one request each) to read the current numbers. Nothing is shown until Groq has sent it.</li>
        </ul>
      </details>
    </section>
  );
}

// ------------------------------------------------------------------ tab 3: usage
function Bars({ days }) {
  const max = Math.max(1, ...days.map((d) => d.tokens));
  return (
    <svg viewBox="0 0 140 36" className="gp-bars" role="img" aria-label="Tokens per day, last 7 days">
      {days.map((d, i) => { const h = (d.tokens / max) * 30; return <g key={d.date}><title>{`${d.date}: ${n(d.requests)} requests, ${n(d.tokens)} tokens`}</title><rect x={i * 20 + 2} y={33 - h} width="15" height={Math.max(1.5, h)} rx="2" className="gp-bar" /></g>; })}
    </svg>
  );
}

function UsageTab({ pool, lim }) {
  const rows = (lim?.keys || []).flatMap((k) => k.models.filter((m) => m.today.requests > 0).map((m) => ({ key: k.id, ...m })));
  return (
    <>
      <section className="gp-card">
        <h2>By service</h2>
        <p className="gp-dim">Counted by this server, per UTC day. Bars: tokens per day, last 7 days.</p>
        <div className="gp-usage">
          {pool.services.map((s) => (
            <div key={s.id} className="gp-ucard">
              <div className="gp-row"><b>{s.label}</b><Status s={s.status} /></div>
              <div className="gp-ubig">{n(s.today.requests)}<small> requests</small></div>
              <div className="gp-dim">{n(s.today.tokens)} tokens today{s.today.blocked ? ` · ${s.today.blocked} blocked` : ""}</div>
              <Bars days={pool.history[s.id] || []} />
            </div>
          ))}
        </div>
      </section>
      <section className="gp-card">
        <details open={rows.length <= 8}>
          <summary className="gp-summary"><h2>Today by key and model <span className="gp-dim">({rows.length} row{rows.length === 1 ? "" : "s"})</span></h2></summary>
        <div className="gp-scroll">
          <table className="gp-table">
            <thead><tr><th>Key</th><th>Model</th><th>Requests</th><th>Answered</th><th>Rate-limited</th><th>Tokens in / out</th></tr></thead>
            <tbody>
              {rows.map((r) => <tr key={`${r.key}|${r.model}`}><td><code className="gp-key">{r.key}</code></td><td><code>{r.model}</code></td><td>{n(r.today.requests)}</td><td>{n(r.today.ok)}</td><td className={r.today.limited ? "gp-bad" : ""}>{n(r.today.limited)}</td><td>{short(r.today.promptTokens)} / {short(r.today.completionTokens)}</td></tr>)}
              {!rows.length && <tr><td colSpan="6" className="gp-dim">Nothing yet today.</td></tr>}
            </tbody>
          </table>
        </div>
        </details>
      </section>
    </>
  );
}

// ------------------------------------------------------------------ the page
export default function GroqPool() {
  const [pool, setPool] = useState(null);
  const [lim, setLim] = useState(null);
  const [err, setErr] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const [tab, setTab] = useState(() => {
    if (TABS.some(([key]) => key === requestedTab)) return requestedTab;
    try { return sessionStorage.getItem("gp_tab") || "services"; } catch { return "services"; }
  });
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const base = useRef("");

  useEffect(() => {
    if (TABS.some(([key]) => key === requestedTab)) setTab(requestedTab);
  }, [requestedTab]);
  const load = useCallback(async () => {
    try {
      const [p, l] = await Promise.all([getGroqPool(), getGroqLimits().catch(() => null)]);
      setPool(p); if (l) setLim(l); setErr("");
      const next = fromServer(p), sig = JSON.stringify(next);
      setDraft((d) => (d === null || JSON.stringify(d) === base.current ? next : d));     // an edit in progress is never overwritten by the poll
      base.current = sig;
    } catch (e) { setErr(e?.response?.data?.error || "Could not load the Groq pool."); }
  }, []);
  usePolling(load, 5000);
  React.useEffect(() => { void load(); }, [load]);
  const pick = (t) => {
    setTab(t);
    try { sessionStorage.setItem("gp_tab", t); } catch { /* ignore */ }
    setSearchParams((current) => { const updated = new URLSearchParams(current); updated.set("tab", t); return updated; });
  };

  const dirty = Boolean(draft) && JSON.stringify(draft) !== base.current;
  const save = async () => {
    const cur = JSON.parse(base.current);
    const assign = Object.fromEntries(Object.entries(draft.assign).filter(([id, v]) => cur.assign[id] !== v));
    const limits = Object.fromEntries(Object.entries(draft.limits).filter(([s, v]) => JSON.stringify(v) !== JSON.stringify(cur.limits[s])));
    setSaving(true);
    const body = { assign, limits };
    if (draft.friendPercent !== cur.friendPercent) body.friendPercent = draft.friendPercent;
    try { const p = await saveGroqPool(body); setPool(p); const next = fromServer(p); base.current = JSON.stringify(next); setDraft(next); toast.success("Saved: the new split is in use now"); }
    catch (e) { toast.error(e?.response?.data?.error || "Could not save."); }
    setSaving(false);
  };
  const refresh = async () => {
    setRefreshing(true);
    try { await refreshGroqLimits(); toast.info("Asking Groq for the current limits…"); [1500, 4000, 8000].forEach((ms) => setTimeout(load, ms)); } catch (e) { toast.error(e?.response?.data?.error || "Could not refresh."); }
    setTimeout(() => setRefreshing(false), 8000);
  };

  if (!pool || !draft) return <main className="gp-page"><p className="gp-dim">{err || "Loading…"}</p></main>;
  return (
    <main className="gp-page">
      <header className="gp-head">
        <div>
          <h1>Groq pool</h1>
          <p className="gp-dim">Every Groq key of this server in one place: which service may use which key, how much each may use, what Groq reports, and the usage. Used by <Link to="/deal-model">Deal Radar</Link>, LinkedIn, Jarvis, the Assistant and AI diagnosis.</p>
        </div>
      </header>
      {err && <p className="gp-bad">{err}</p>}
      <nav className="gp-tabs" role="tablist" aria-label="Groq pool sections">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-active" : ""} onClick={() => pick(id)}>{label}</button>)}
      </nav>
      {tab === "services" && <div id="groq-tab-services"><ServicesTab pool={pool} lim={lim} draft={draft} setDraft={setDraft} dirty={dirty} saving={saving} onSave={save} onReset={() => setDraft(JSON.parse(base.current))} /></div>}
      {tab === "limits" && <div id="groq-tab-limits"><LimitsTab lim={lim} onRefresh={refresh} refreshing={refreshing || Boolean(lim?.refreshing)} /></div>}
      {tab === "usage" && <div id="groq-tab-usage"><UsageTab pool={pool} lim={lim} /></div>}
    </main>
  );
}
