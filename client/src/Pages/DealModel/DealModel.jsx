import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { getDealModel, dealModelControl } from "../../api/client";
import { usePolling } from "../Render/renderHooks";
import { timeAgo } from "../Render/renderUtils";
import "./DealModel.css";

const pct = (x) => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const pts = (a, b) => (a == null || b == null ? null : (a - b) * 100);
const fmtMs = (ms) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)} min` : `${Math.round((ms || 0) / 1000)} s`);
const when = (d) => (d ? new Date(d).toLocaleString() : "–");
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "–");
const same = (a, b) => String(a ?? "").toLowerCase().replace(/[^a-z0-9₹]+/g, " ").trim() === String(b ?? "").toLowerCase().replace(/[^a-z0-9₹]+/g, " ").trim();
const money = (v) => (v == null ? "–" : `₹${Number(v).toLocaleString("en-IN")}`);

function Delta({ v, unit = " pts" }) {
  if (v == null || Math.abs(v) < 0.05) return <span className="dm-delta">±0{unit}</span>;
  return <span className={`dm-delta ${v > 0 ? "is-up" : "is-down"}`}>{v > 0 ? "▲ +" : "▼ "}{v.toFixed(1)}{unit}</span>;
}

function Bar({ value, label }) {
  const w = Math.max(0, Math.min(1, value || 0)) * 100;
  return (
    <div className="dm-bar" title={label}>
      <div style={{ width: `${w}%` }} />
    </div>
  );
}

/** Accuracy of each training run on the fixed hold-out: the model's lines and the naive reader's dashed line. */
function Chart({ runs }) {
  const W = 640, H = 200, L = 36, B = 22, T = 10, R = 8;
  if (runs.length < 1) return <p className="dm-dim">The first training run draws this chart.</p>;
  const x = (i) => (runs.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (runs.length - 1));
  const y = (v) => T + (1 - (v ?? 0)) * (H - T - B);
  const line = (f) => runs.map((r, i) => `${x(i)},${y(f(r))}`).join(" ");
  const series = [
    ["all", "All fields right", (r) => r.metrics?.model?.all],
    ["title", "Title", (r) => r.metrics?.model?.titleExact],
    ["price", "Price", (r) => r.metrics?.model?.price],
    ["mrp", "MRP", (r) => r.metrics?.model?.mrp],
    ["base", "Naive reader (all)", (r) => r.metrics?.baseline?.all],
  ];
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="dm-chart" role="img" aria-label="Accuracy over training runs">
        {[0, 0.25, 0.5, 0.75, 1].map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} className="dm-grid" />
            <text x={L - 5} y={y(g) + 3} textAnchor="end" className="dm-tick">{Math.round(g * 100)}</text>
          </g>
        ))}
        {series.map(([k, , f]) => (
          <g key={k}>
            <polyline points={line(f)} className={`dm-line dm-line--${k}`} />
            {runs.map((r, i) => <circle key={i} cx={x(i)} cy={y(f(r))} r="2.6" className={`dm-dot dm-dot--${k}`} />)}
          </g>
        ))}
        <text x={L} y={H - 5} className="dm-tick">{day(runs[0].at)}</text>
        <text x={W - R} y={H - 5} textAnchor="end" className="dm-tick">{day(runs[runs.length - 1].at)}</text>
      </svg>
      <div className="dm-legend">{series.map(([k, name]) => <span key={k}><i className={`dm-sw dm-sw--${k}`} />{name}</span>)}</div>
    </div>
  );
}

function Mark({ ok }) { return <span className={ok ? "dm-ok" : "dm-bad"}>{ok ? "✓" : "✕"}</span>; }

/** What Groq did on the live deals of the last 24 h: who answered, how many it corrected, how long it took. */
function LiveGroq({ live, labelOn }) {
  const src = live.bySource || {}, g = live.groqPath || {}, c = live.corrected || { n: 0 };
  const groq = (src.groq?.n || 0) + (src.cache?.n || 0), model = src.model?.n || 0, total = groq + model;
  if (!total) return <p className="dm-dim">Live answers appear here once Deal Radar runs with <code>DEAL_ML_MODE=groq</code>: every post goes to Groq and the corrected title, price and MRP go back.</p>;
  return (
    <div className="dm-livegroq">
      <div className="dm-kpis dm-kpis--small">
        <div><span>Answered by Groq</span><b>{groq.toLocaleString()}</b><small>{src.cache?.n || 0} from the cache · avg {src.groq?.avgMs ? `${(src.groq.avgMs / 1000).toFixed(1)} s` : "–"}</small></div>
        <div><span>Fell back to the model</span><b className={model && labelOn ? "dm-bad" : ""}>{model.toLocaleString()}</b><small>{labelOn ? "Groq slow, limited or busy" : "Groq labelling is off"} · last 24 h</small></div>
        <div><span>Groq corrected</span><b>{c.n ? `${c.any}/${c.n}` : "–"}</b><small>{c.n ? `title ${c.title} · price ${c.price} · MRP ${c.mrp}` : "waiting for checked posts"}</small></div>
        <div><span>Since restart</span><b>{(g.groq || 0) + (g.cache || 0)}</b><small>{g.timeouts || 0} timed out ({((g.timeoutMs || 0) / 1000).toFixed(0)} s limit) · {g.busy || 0} busy</small></div>
      </div>
    </div>
  );
}

function Compare({ c }) {
  if (!c || !c.n) return <p className="dm-dim">Waiting for Groq to check posts that Deal Radar sent. Set <code>DEAL_ML_URL</code> on Deal Radar.</p>;
  const row = (name, rules, model) => (
    <tr key={name}>
      <td>{name}</td><td>{pct(rules / c.n)}</td><td>{pct(model / c.n)}</td><td><Delta v={pts(model / c.n, rules / c.n)} /></td>
    </tr>
  );
  return (
    <table className="dm-table dm-compact">
      <thead><tr><th>Checked by Groq ({c.n} posts)</th><th>Deal Radar rules</th><th>Model</th><th>Model vs rules</th></tr></thead>
      <tbody>{row("Title", c.titleRules, c.titleModel)}{row("Price", c.priceRules, c.priceModel)}{row("MRP", c.mrpRules, c.mrpModel)}</tbody>
    </table>
  );
}

export default function DealModel() {
  const [o, setO] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [fetchedAt, setFetchedAt] = useState(0);
  const [, setSecond] = useState(0);
  const [budget, setBudget] = useState("");
  const [chans, setChans] = useState("");
  const [gateToken, setGateToken] = useState("");

  const load = useCallback(async () => {
    try { setO(await getDealModel()); setFetchedAt(Date.now()); setErr(""); } catch (e) { setErr(e?.response?.data?.error || "Could not load the deal model status."); }
  }, []);
  usePolling(load, 3000);                                   // the page follows the server: new posts, labels and training appear by themselves
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = setInterval(() => setSecond((x) => x + 1), 1000); return () => clearInterval(t); }, []);

  const act = async (body, ok) => {
    setBusy(body.action + (body.what || ""));
    try { await dealModelControl(body); toast.success(ok); await load(); } catch (e) { toast.error(e?.response?.data?.error || "Could not do that."); }
    setBusy("");
  };

  const labelOn = o ? !o.paused?.label : true;
  const last = o?.runs?.[o.runs.length - 1];
  const prev = o?.runs?.[o.runs.length - 2];
  // like for like: the same hold-out posts, scored before and after the last run (the hold-out grows as labels arrive)
  const gain = useMemo(() => (last ? pts(last.metrics?.model?.all, last.metrics?.previous?.all ?? prev?.metrics?.model?.all) : null), [last, prev]);

  if (!o) return <main className="dm-page"><p className="dm-dim">{err || "Loading…"}</p></main>;
  const rt = o.runtime || {};
  const g = o.labels?.groq || {};

  return (
    <main className="dm-page">
      <header className="dm-head">
        <div>
          <h1>Deal model</h1>
          <p className="dm-dim">Reads Telegram deal posts and returns the product title, price and MRP for Deal Radar. It learns from posts this year, labelled by Groq, and retrains as new labels arrive.</p>
        </div>
        <div className="dm-chips">
          <span className={`dm-chip ${rt.running ? "is-live" : ""}`}>{rt.running ? `● working: ${rt.step || "…"}` : "idle"}</span>
          <span className={`dm-chip ${rt.groq?.configured ? "is-ok" : "is-bad"}`}>Groq {rt.groq?.configured ? `${rt.groq.keys} key${rt.groq.keys > 1 ? "s" : ""}` : "not configured"}</span>
          <span className="dm-chip">model v{o.model.version}</span>
          <span className={`dm-chip ${Date.now() - fetchedAt < 15000 ? "is-live" : "is-bad"}`}>{Date.now() - fetchedAt < 15000 ? `● live · updated ${Math.max(0, Math.round((Date.now() - fetchedAt) / 1000))} s ago` : "connection lost, retrying…"}</span>
        </div>
      </header>
      {err && <p className="dm-err">{err}</p>}

      <section id="deal-labeling-control" className={`dm-switch-card ${labelOn ? "is-on" : "is-off"}`}>
        <label className="dm-switch">
          <input type="checkbox" role="switch" checked={labelOn} disabled={Boolean(busy)} aria-label="Groq labelling"
            onChange={() => act({ action: labelOn ? "pause" : "resume", what: "label" }, labelOn ? "Groq labelling turned off" : "Groq labelling turned on")} />
          <span className="dm-switch-track"><i /></span>
          <b>Groq labelling is {labelOn ? "ON" : "OFF"}</b>
        </label>
        <p className="dm-dim">
          {labelOn
            ? "New deals are checked by Groq and the model learns from the answers. Turn it off to stop every Groq call: crawling goes on, and training only uses the labels already collected."
            : "Nothing is sent to Groq. The model keeps answering Deal Radar with what it has learned; it learns again once you turn this on."}
        </p>
      </section>

      <section id="deal-pipeline" className="dm-pipe" aria-label="Pipeline">
        <div className={`dm-stage ${rt.step === "crawl" ? "is-active" : ""}`}>
          <span>1 · New deals</span>
          <b>{(o.rate?.newPosts24h ?? 0).toLocaleString()}</b>
          <small>posts in the last 24 h · {o.paused.crawl ? "paused" : rt.step === "crawl" ? "reading Telegram now…" : "checked every 20 s"}</small>
        </div>
        <i className="dm-arrow">→</i>
        <div className={`dm-stage ${rt.step === "label" ? "is-active" : ""}`}>
          <span>2 · Groq checks them</span>
          <b>{(o.rate?.labelsLastHour ?? 0).toLocaleString()}<em>/h</em></b>
          <small>{!labelOn ? "turned off: nothing is sent to Groq · " : ""}{o.labels.pending.toLocaleString()} waiting · {rt.groq?.parallel || 1} request{(rt.groq?.parallel || 1) > 1 ? "s" : ""} at a time ({rt.groq?.keys || 0} key{rt.groq?.keys === 1 ? "" : "s"}) · <Link to="/groq">Groq pool</Link></small>
        </div>
        <i className="dm-arrow">→</i>
        <div className={`dm-stage ${rt.training || rt.step === "train" ? "is-active" : ""}`}>
          <span>3 · Model trains</span>
          <b>v{o.model.version}</b>
          <small>{rt.training ? `training… pass ${rt.training.epoch}/${rt.training.epochs} on ${rt.training.labels.toLocaleString()} labels` : o.paused.train ? "paused" : `${Math.min(o.train?.labelsSince ?? 0, o.train?.threshold ?? 0)}/${o.train?.threshold} new labels until the next training`}</small>
          {!rt.training && <Bar value={(o.train?.labelsSince ?? 0) / Math.max(1, o.train?.threshold ?? 1)} />}
        </div>
      </section>

      <section id="deal-activity" className="dm-card">
        <h2>Activity</h2>
        <div className="dm-feed">
          {(o.events || []).length === 0 && <p className="dm-dim">Nothing yet. New posts, Groq labels and training rounds show up here as they happen.</p>}
          {(o.events || []).map((e, i) => (
            <div key={`${e.at}${i}`} className={`dm-ev dm-ev--${e.type}`}><span className="dm-ev-ico">{({ crawl: "📥", label: "🏷️", train: "🧠", limit: "⏳", info: "ℹ️" })[e.type] || "•"}</span><span className="dm-ev-text">{e.text}</span><span className="dm-dim">{timeAgo(e.at)}</span></div>
          ))}
        </div>
      </section>

      <section className="dm-kpis">
        <div><span>Posts crawled</span><b>{o.crawl.channels.reduce((s, c) => s + c.crawled, 0).toLocaleString()}</b><small>{o.crawl.kept.toLocaleString()} kept · {o.crawl.templates} layouts</small></div>
        <div><span>Labelled by Groq</span><b>{o.labels.labeled.toLocaleString()}</b><small>{o.labels.deals} deals · {o.labels.notDeals} not deals · {o.labels.pending.toLocaleString()} waiting</small></div>
        <div><span>All fields right</span><b>{pct(last?.metrics?.model?.all)}</b><small>naive reader {pct(last?.metrics?.baseline?.all)} · <Delta v={gain} /> since last run</small></div>
        <div><span>Today's labels</span><b>{o.labels.today}/{o.labels.budget}</b><small><Bar value={o.labels.today / Math.max(1, o.labels.budget)} /></small></div>
      </section>

      <section id="deal-model-quality" className="dm-card">
        <h2>Is it improving?</h2>
        <p className="dm-dim">Scored on Groq-labelled posts held out from training for good (chosen by post id), so it is never tested on what it learned. The hold-out grows as more posts are labelled, so the table below compares each run with the previous model on the same posts. A run that scores worse is not deployed.</p>
        <Chart runs={o.runs} />
        {last && (
          <table className="dm-table dm-compact">
            <thead><tr><th>Latest run ({when(last.at)})</th><th>Naive reader</th><th>Before this run</th><th>Model now</th><th>Change</th></tr></thead>
            <tbody>
              {[["Title (exact)", "titleExact"], ["Price", "price"], ["MRP", "mrp"], ["Single-deal check", "deal"], ["All fields", "all"]].map(([name, k]) => (
                <tr key={k}><td>{name}</td><td>{pct(last.metrics?.baseline?.[k])}</td><td>{pct(last.metrics?.previous?.[k])}</td><td><b>{pct(last.metrics?.model?.[k])}</b></td><td><Delta v={pts(last.metrics?.model?.[k], last.metrics?.previous?.[k])} /></td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section id="deal-crawl" className="dm-card">
        <h2>Crawl</h2>
        <p className="dm-dim">Public channels through their Telegram web preview, from {day(o.since)} to today. Keeps up to {o.crawl.cap.perTemplate} posts per layout so the data stays varied.</p>
        {o.crawl.channels.length === 0 && <p className="dm-dim">The first crawl starts within a couple of minutes of the server starting.</p>}
        {o.crawl.channels.map((c) => (
          <div key={c.name} className="dm-chan">
            <div className="dm-row"><b>@{c.name}</b>
              <span className={`dm-chip ${c.preview === "ok" ? "is-ok" : c.preview ? "is-bad" : ""}`}>{c.preview === "no_preview" ? "no web preview: cannot be read this way" : c.done ? "year covered" : "going back…"}</span>
              <span className="dm-dim">{c.crawled.toLocaleString()} read · {c.kept.toLocaleString()} kept · {day(c.oldest)} → {day(c.newest)}</span></div>
            <Bar value={c.progress} label={`${Math.round(c.progress * 100)}%`} />
          </div>
        ))}
      </section>

      <section id="deal-groq-labelling" className="dm-card">
        <h2>Groq labelling</h2>
        <div className="dm-grid2">
          <div>
            <p>Calls: <b>{g.ok || 0}</b> ok · <b>{g.rateLimited || 0}</b> rate-limited · <b>{g.failed || 0}</b> failed</p>
            <p>Tokens: {(g.promptTokens || 0).toLocaleString()} in · {(g.completionTokens || 0).toLocaleString()} out</p>
            <p>Last model: <code>{g.lastModel || "–"}</code>{g.lastError ? <span className="dm-bad"> · {g.lastError}</span> : null}</p>
          </div>
          <div>
            <p>Models, in order: {(rt.groq?.models || []).map((m) => <code key={m} className="dm-mod">{m}</code>)}</p>
            <p>Posts Groq answered but the answer was not in the post (rejected): <b>{o.labels.untrusted}</b></p>
          </div>
        </div>
        <table className="dm-table dm-compact">
          <thead><tr><th>Key</th><th>Answered</th><th>Rate-limited</th><th>Failed</th><th>State</th></tr></thead>
          <tbody>
            {(rt.groq?.keyList || []).map((k) => (
              <tr key={k.id}><td><code>{k.id}</code></td><td>{k.ok}</td><td>{k.limited}</td><td>{k.failed}</td><td>{k.cooling.length ? <span className="dm-bad">{k.cooling.map((c) => `${c.model} back in ${c.seconds}s`).join(", ")}</span> : <span className="dm-ok">ready</span>}</td></tr>
            ))}
            {!(rt.groq?.keyList || []).length && <tr><td colSpan="5" className="dm-dim">No Groq key on this server.</td></tr>}
          </tbody>
        </table>
        <p className="dm-dim">Add more keys as <code>GROQ_API_KEY_2</code> … <code>_5</code> or <code>GROQ_API_KEYS=a,b,c</code>: each key labels its own batch at the same time, so labelling gets faster. <Link to="/groq">Groq pool: who uses which key, limits and usage →</Link></p>
      </section>

      <section id="deal-live-comparisons" className="dm-card">
        <h2>Live from Deal Radar</h2>
        <p className="dm-dim">{o.live.total.toLocaleString()} posts received · {o.live.verified.toLocaleString()} checked by Groq. Deal Radar sends its own answer with each post; once Groq checks it, this shows which was right.</p>
        <LiveGroq live={o.live} labelOn={labelOn} />
        <Compare c={o.live.compare} />
        <div className="dm-scroll">
          {o.live.rows.map((r, i) => (
            <div key={i} className="dm-live">
              <div className="dm-live-text">{r.text}</div>
              <div className="dm-live-cols">
                <div><i>Deal Radar rules</i>{r.rules.title}<br />{money(r.rules.price)} / {money(r.rules.mrp)}</div>
                <div><i>Model {r.applied?.length ? `(used: ${r.applied.join(", ")})` : r.mode ? `(${r.mode})` : ""}</i>{r.model.title}<br />{money(r.model.price)} / {money(r.model.mrp)}</div>
                <div><i>Groq{r.source ? ` · answered by ${r.source}${r.ms ? ` in ${(r.ms / 1000).toFixed(1)} s` : ""}` : ""}</i>{r.groq ? <>{r.groq.title || "(not a single deal)"}<br />{money(r.groq.price)} / {money(r.groq.mrp)}</> : <span className="dm-dim">waiting</span>}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section id="deal-model-examples" className="dm-card">
        <h2>Before and after, on posts it never trained on</h2>
        <p className="dm-dim">{o.examples.modelBeatsBaseline} of the last {o.examples.items.length}: the model got the title right where the naive reader did not.</p>
        <div className="dm-scroll">
          {o.examples.items.slice(0, 20).map((e, i) => (
            <div key={i} className="dm-live">
              <div className="dm-live-text">{e.text}</div>
              <div className="dm-live-cols">
                <div><i>Naive reader <Mark ok={same(e.baseline.title, e.groq.title) && e.baseline.price === e.groq.price} /></i>{e.baseline.title}<br />{money(e.baseline.price)} / {money(e.baseline.mrp)}</div>
                <div><i>Model <Mark ok={same(e.model.title, e.groq.title) && e.model.price === e.groq.price} /></i>{e.model.title}<br />{money(e.model.price)} / {money(e.model.mrp)}</div>
                <div><i>Groq</i>{e.groq.title}<br />{money(e.groq.price)} / {money(e.groq.mrp)}</div>
              </div>
            </div>
          ))}
          {o.examples.items.length === 0 && <p className="dm-dim">Examples appear after the first labels and training run.</p>}
        </div>
      </section>

      <section id="deal-training-runs" className="dm-card">
        <h2>Training runs</h2>
        <div className="dm-scroll">
          <table className="dm-table">
            <thead><tr><th>When</th><th>Why</th><th>Result</th><th>v</th><th>Labels</th><th>Hold-out</th><th>Title</th><th>Price</th><th>MRP</th><th>All</th><th>Took</th></tr></thead>
            <tbody>
              {[...o.runs].reverse().map((r, i) => (
                <tr key={i} className={r.accepted === false ? "dm-skip" : ""}><td>{when(r.at)}</td><td>{r.trigger}</td><td>{r.accepted === false ? <span className="dm-hold" title={r.note}>kept old model</span> : <span className="dm-ok">deployed</span>}</td><td>{r.version}</td><td>{r.labels?.total?.toLocaleString()}</td><td>{r.labels?.test}</td>
                  <td>{pct(r.metrics?.model?.titleExact)}</td><td>{pct(r.metrics?.model?.price)}</td><td>{pct(r.metrics?.model?.mrp)}</td><td><b>{pct(r.metrics?.model?.all)}</b></td><td>{fmtMs(r.durationMs)}</td></tr>
              ))}
              {o.runs.length === 0 && <tr><td colSpan="11" className="dm-dim">No run yet. Training starts once Groq has labelled the first 20 posts. Until then the API answers from the seed model: {o.model.source || "seed"}.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section id="deal-controls" className="dm-card">
        <h2>Controls</h2>
        <div className="dm-row dm-wrap">
          {["crawl", "label", "train"].map((w) => (
            <button key={w} className="dm-btn" disabled={Boolean(busy)} onClick={() => act({ action: o.paused[w] ? "resume" : "pause", what: w }, `${w} ${o.paused[w] ? "resumed" : "paused"}`)}>
              {o.paused[w] ? "▶ Resume" : "⏸ Pause"} {w}
            </button>
          ))}
          <button className="dm-btn dm-btn--main" disabled={Boolean(busy)} onClick={() => act({ action: "train" }, "Training started")}>Train now</button>
          <button className="dm-btn" disabled={Boolean(busy)} onClick={() => act({ action: "tick" }, "Running a round")}>Run a round now</button>
        </div>
        <div className="dm-gate">
          <div className="dm-row dm-wrap">
            <b>Deal Radar connection</b>
            <span className={`dm-chip ${o.gate?.on ? "is-ok" : ""}`}>{o.gate?.on ? `protected · token saved ${when(o.gate.setAt)}` : "open · no token needed"}</span>
          </div>
          <div className="dm-row dm-wrap">
            <label>Deal Radar admin token
              <input type="password" autoComplete="off" value={gateToken} onChange={(e) => setGateToken(e.target.value)} placeholder={o.gate?.on ? "saved: type a new one to replace it" : "paste Deal Radar's ADMIN_TOKEN"} />
            </label>
            <button className="dm-btn dm-btn--main" disabled={Boolean(busy) || gateToken.trim().length < 4} onClick={() => act({ action: "gate", token: gateToken }, "Token saved: the connection now needs it").then(() => setGateToken(""))}>Use as gate</button>
            {o.gate?.on && <button className="dm-btn" disabled={Boolean(busy)} onClick={() => act({ action: "gate-clear" }, "Token removed: the connection is open")}>Remove (open again)</button>}
          </div>
          <p className="dm-dim">Without a token anyone who knows this server's address can call the parse API. With one saved, every call must carry it: Deal Radar sends its own <code>ADMIN_TOKEN</code> in <code>X-Admin-Token</code> by itself, nothing to set there. Stashr keeps only a hash of it, never the token.</p>
        </div>
        <div className="dm-row dm-wrap">
          <label>Groq labels per day <input type="number" min="0" max="20000" value={budget} placeholder={String(o.settings.labelPerDay)} onChange={(e) => setBudget(e.target.value)} /></label>
          <label>Channels (comma separated) <input value={chans} placeholder={(o.settings.channels || []).join(", ")} onChange={(e) => setChans(e.target.value)} /></label>
          <button className="dm-btn" disabled={Boolean(busy) || (!budget && !chans)} onClick={() => act({ action: "settings", ...(budget ? { labelPerDay: Number(budget) } : {}), ...(chans ? { channels: chans.split(",").map((x) => x.trim()).filter(Boolean) } : {}) }, "Saved").then(() => { setBudget(""); setChans(""); })}>Save</button>
        </div>
        <p className="dm-dim">Deal Radar calls <code>POST /deal-ml/parse</code>. Set <code>DEAL_ML_URL</code> (this server's address) and <code>DEAL_ML_MODE</code> there: <b>groq</b> sends every post through Groq and publishes its corrected title, price and MRP (the in-house model answers when Groq is slow, limited or off); <b>shadow → title → full</b> use only the in-house model. This page shows when the model has earned the next step.</p>
      </section>
    </main>
  );
}
