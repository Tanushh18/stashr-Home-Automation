import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import { aiAdmin, aiMine, errorMessage } from "../../api/client";
import { useVault } from "../../state/vault";
import { usePolling } from "../Render/renderHooks";
import { Bars, Card, Empty, Field, Kpi, LimitFields, Meter, ModelPicker, PermPicker, PERMS, SecretOnce, Table, Tone, gb, lim, n, when } from "./kit";
import Docs from "./docs";
import "./AIInfra.css";

const fail = (e) => toast.error(errorMessage(e, "That did not work."));
const useLoad = (fn, deps = []) => {
  const [data, setData] = useState(null);
  const load = useCallback(() => fn().then(setData).catch(fail), deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  return [data, load, setData];
};

/* ---------------- Overview ---------------- */
function Overview() {
  const [d, load] = useLoad(aiAdmin.overview);
  const [settings, loadSettings, setSettings] = useLoad(aiAdmin.settings);
  const [groqSaving, setGroqSaving] = useState(false);
  usePolling(load, 8000);
  usePolling(loadSettings, 30000);
  const groqEnabled = settings?.settings?.fallback?.enabled !== false;
  const toggleGroq = async (enabled) => {
    setGroqSaving(true);
    try {
      const saved = await aiAdmin.saveSettings({ fallback: { enabled } });
      setSettings(saved);
      toast.success(enabled ? "Groq API enabled" : "Groq API disabled");
      load();
    } catch (e) { fail(e); loadSettings(); }
    finally { setGroqSaving(false); }
  };
  if (!d) return <Empty>Loading real metrics…</Empty>;
  const s = d.service, h = d.host, t = d.totals;
  return (
    <>
      <Card title="Groq API" hint="Global switch for Groq use in Stashr Chat, Jarvis (talk, research, screen agent) and AI API fallback. When off, answers stay on local models; no Groq call is attempted.">
        <div className="aii-row aii-between aii-wrap">
          <div>
            <strong>{groqEnabled ? "Groq is enabled" : "Groq is disabled"}</strong>
            <div className="aii-dim">Current state is saved on the server and applies to all users.</div>
          </div>
          <label className="aii-check">
            <input type="checkbox" checked={groqEnabled} disabled={!settings || groqSaving} onChange={(e) => toggleGroq(e.target.checked)} />
            {groqSaving ? "Saving…" : "Enable Groq API"}
          </label>
        </div>
      </Card>
      <div className="aii-kpis">
        <Kpi label="AI gateway" value={<Tone v={s.gatewayOnline ? "online" : "offline"} />} note={s.gatewayOnline ? `v${s.gatewayVersion} · ${s.gatewayRssMb} MB` : "last seen " + when(s.gatewayLastSeen)} />
        <Kpi label="Ollama" value={<Tone v={s.ollamaOnline ? "online" : "offline"} />} note={s.ollamaOnline ? "v" + s.ollamaVersion : s.ollamaError} />
        <Kpi label="Loaded model" value={d.models.current || "none"} note={d.models.loadStatus} />
        <Kpi label="Queue" value={`${d.queue.active} running · ${d.queue.waiting} waiting`} note={d.queue.unknown ? "gateway offline" : "live"} />
        <Kpi label="VM CPU" value={h.cpuPercent + "%"} note={`${h.cpuCores} cores · load ${h.load[0]}`} />
        <Kpi label="VM RAM" value={h.ram.usedPercent + "%"} note={`${h.ram.usedGb} / ${h.ram.totalGb} GB`} />
        <Kpi label="AI memory" value={`${s.ollamaRssGb ?? "–"} GB`} note={`Ollama · gateway ${s.gatewayRssMb ?? "–"} MB`} />
        <Kpi label="Disk" value={(h.disk.usedPercent ?? "–") + "%"} note={`${h.disk.freeGb ?? "–"} GB free`} />
        <Kpi label="Requests" value={n(t.requests)} note={`${n(t.success)} ok · ${n(t.failed)} failed`} />
        <Kpi label="Tokens" value={n(t.tokens)} note="input + output" />
        <Kpi label="Avg latency" value={n(t.avgLatencyMs) + " ms"} note={`last 24 h: ${n(t.avgLatencyMs24h)} ms`} />
        <Kpi label="Active users today" value={n(d.activeUsersToday)} note={`${d.enabledUsers} enabled · ${d.activeKeys} live keys`} />
        <Kpi label="Groq fallback" value={n(d.fallback.requests)} note={"mode: " + d.fallback.mode} />
        <Kpi label="Total chat answers" value={n(d.chatAnswers?.total)} note="All completed chat answers" />
        <Kpi label="Chat answers · Stashr models" value={n(d.chatAnswers?.model)} note="Answered by your own Ollama models" />
        <Kpi label="Chat answers · Groq" value={n(d.chatAnswers?.groq)} note="Answered by the backup" />
      </div>
      <Card title="Installed models" hint={`Default for API users: ${d.models.defaultModel}`}>
        <Table head={["Model", "Size", "State"]} rows={d.models.installed.map((m) => ({ key: m.name, cells: [m.name, gb(m.size), d.models.loaded.some((l) => l.name === m.name) ? <Tone v="loaded" /> : "on disk"] }))} empty="No models reported (is Ollama running?)." />
      </Card>
      <Card title="Requests per user" hint="Today, and this month. From recorded usage.">
        <Table head={["User", "Today", "Tokens today"]} rows={d.requestsPerUserToday.map((r) => ({ key: r.userId, cells: [r.label, n(r.requests), n(r.tokens)] }))} empty="No requests today." />
        <Table head={["User", "Month", "Tokens month"]} rows={d.requestsPerUserMonth.map((r) => ({ key: r.userId, cells: [r.label, n(r.requests), n(r.tokens)] }))} empty="" />
      </Card>
    </>
  );
}

/* ---------------- Users & access ---------------- */
function Users({ models }) {
  const [d, load] = useLoad(aiAdmin.users);
  const [q, setQ] = useState(""), [found, setFound] = useState([]), [edit, setEdit] = useState(null);
  const search = () => aiAdmin.stashrUsers(q).then((r) => setFound(r.users)).catch(fail);
  const save = async () => { try { await aiAdmin.saveUser(edit.userId, edit); toast.success("Saved"); setEdit(null); load(); } catch (e) { fail(e); } };
  const grant = async (u) => { try { await aiAdmin.saveUser(u.userId, { enabled: true }); toast.success("AI access enabled for " + (u.email || u.name)); setFound([]); load(); } catch (e) { fail(e); } };
  const suspend = async (u) => { try { await aiAdmin.suspendUser(u.userId, { suspended: !u.suspended, reason: u.suspended ? "" : "Suspended by admin" }); load(); } catch (e) { fail(e); } };
  return (
    <>
      <Card title="Grant AI access" hint="Nobody has AI access by default. Search a Stashr user and enable them explicitly.">
        <div className="aii-row"><input placeholder="Name or email" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} /><button className="btn btn--secondary btn--sm" type="button" onClick={search}>Search</button></div>
        {found.map((u) => <div key={u.userId} className="aii-row aii-between aii-line"><span>{u.name} · {u.email}</span>{u.aiEnabled ? <Tone v="active">has access</Tone> : <button className="btn btn--primary btn--sm" type="button" onClick={() => grant(u)}>Enable AI</button>}</div>)}
      </Card>
      <Card title="Users with AI access">
        <Table head={["User", "State", "Keys", "Today", "Month", ""]} rows={(d ? d.users : []).map((u) => ({ key: u.userId, cells: [<span>{u.name}{u.external ? " (API-only)" : ""}<br /><small className="aii-dim">{u.email}</small></span>, u.suspended ? <Tone v="suspended" /> : u.enabled ? <Tone v="active" /> : "disabled", u.keys, `${n(u.today.requests)} req`, `${n(u.month.requests)} req · ${n(u.month.tokens)} tok`, <span className="aii-row"><button className="btn btn--ghost btn--sm" type="button" onClick={() => setEdit(JSON.parse(JSON.stringify(u)))}>Edit</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => suspend(u)}>{u.suspended ? "Restore" : "Suspend"}</button></span>] }))} empty="No users yet." />
      </Card>
      {edit && (
        <Card title={"Limits and access: " + (edit.email || edit.name)} actions={<button className="btn btn--ghost btn--sm" type="button" onClick={() => setEdit(null)}>Close</button>}>
          <LimitFields value={edit.limits} onChange={(limits) => setEdit({ ...edit, limits })} />
          <Field label="Allowed models" hint="None selected = the default model only"><ModelPicker models={models} value={edit.allowedModels} onChange={(allowedModels) => setEdit({ ...edit, allowedModels })} /></Field>
          <div className="aii-row aii-wrap">
            <label className="aii-check"><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} />AI access enabled</label>
            <label className="aii-check"><input type="checkbox" checked={edit.canSelfServe} onChange={(e) => setEdit({ ...edit, canSelfServe: e.target.checked })} />May create own keys</label>
            <label className="aii-check"><input type="checkbox" checked={edit.allowFallback} onChange={(e) => setEdit({ ...edit, allowFallback: e.target.checked })} />May use Groq fallback</label>
            <Field label="Max keys"><input type="number" min="1" max="50" value={edit.maxKeys} onChange={(e) => setEdit({ ...edit, maxKeys: Number(e.target.value) })} /></Field>
          </div>
          <Field label="User-specific policy (admin-set, applies before any prompt profile)"><textarea rows="3" maxLength="4000" value={edit.policyPrompt} onChange={(e) => setEdit({ ...edit, policyPrompt: e.target.value })} /></Field>
          <button className="btn btn--primary btn--sm" type="button" onClick={save}>Save</button>
        </Card>
      )}
    </>
  );
}

/* ---------------- API manager ---------------- */
function ApiManager({ models }) {
  const [keys, load] = useLoad(() => aiAdmin.keys());
  const [users] = useLoad(aiAdmin.users);
  const [secret, setSecret] = useState(null), [detail, setDetail] = useState(null);
  const blank = { userId: "", name: "", application: "", permissions: PERMS, allowedModels: [], limits: {}, expiresAt: "" };
  const [form, setForm] = useState(blank);
  const label = (id) => { const u = users && users.users.find((x) => x.userId === id); return u ? u.email || u.name : id; };
  const create = async () => { try { const { person, ...rest } = form; const r = await aiAdmin.createKey({ ...rest, ...(form.userId === "__new" ? { userId: undefined, newUser: { name: person } } : {}), expiresAt: form.expiresAt || undefined }); setSecret(r); setForm(blank); load(); } catch (e) { fail(e); } };
  const act = async (fn, msg) => { if (msg && !window.confirm(msg)) return; try { const r = await fn(); if (r && r.key && typeof r.key === "string") setSecret(r); load(); } catch (e) { fail(e); } };
  const stats = async (k) => { try { setDetail({ key: k, ...(await aiAdmin.keyStats(k.keyId)) }); } catch (e) { fail(e); } };
  return (
    <>
      <SecretOnce secret={secret} onDone={() => setSecret(null)} />
      <Card title="Create an API key" hint="Multiple keys per user are fine: use one per application.">
        <div className="aii-grid">
          <Field label="User"><select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}><option value="">Choose…</option><option value="__new">+ New person (no Stashr account)</option>{(users ? users.users : []).map((u) => <option key={u.userId} value={u.userId}>{u.email || u.name}</option>)}</select></Field>
          {form.userId === "__new" && <Field label="Person name" hint="API-only user with their own quota and usage"><input value={form.person || ""} maxLength="80" onChange={(e) => setForm({ ...form, person: e.target.value })} /></Field>}
          <Field label="Key name"><input value={form.name} maxLength="80" onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Application label"><input value={form.application} maxLength="60" placeholder="jarvis, deal-radar…" onChange={(e) => setForm({ ...form, application: e.target.value })} /></Field>
          <Field label="Expires"><input type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></Field>
        </div>
        <Field label="Permissions"><PermPicker value={form.permissions} onChange={(permissions) => setForm({ ...form, permissions })} /></Field>
        <Field label={form.userId === "__new" ? "Models (none ticked = every enabled model)" : "Models (none ticked = the user's allowed models; an existing user with none gets only the default)"}><ModelPicker models={models} value={form.allowedModels} onChange={(allowedModels) => setForm({ ...form, allowedModels })} /></Field>
        <Field label="Key limits (0 = follow the user's limits; the smaller always wins)"><LimitFields value={form.limits} onChange={(limits) => setForm({ ...form, limits })} /></Field>
        <button className="btn btn--primary btn--sm" type="button" disabled={!form.userId || !form.name || (form.userId === "__new" && !(form.person || "").trim())} onClick={create}>Generate key</button>
      </Card>
      <Card title="Keys">
        <Table head={["Name / app", "User", "Key", "Status", "Created", "Last used", "Expires", "Month", ""]} rows={(keys ? keys.keys : []).map((k) => ({ key: k.keyId, cells: [<span>{k.name}<br /><small className="aii-dim">{k.application || "no app"}</small></span>, label(k.userId), <code>{k.prefix}</code>, <Tone v={k.status} />, when(k.createdAt), when(k.lastUsedAt), k.expiresAt ? when(k.expiresAt) : "never", `${n(k.month.requests)} req`,
          <span className="aii-row aii-wrap"><button className="btn btn--ghost btn--sm" type="button" onClick={() => stats(k)}>History</button>
            {k.status === "active" && <button className="btn btn--ghost btn--sm" type="button" onClick={() => act(() => aiAdmin.saveKey(k.keyId, { enabled: false }))}>Disable</button>}
            {k.status === "disabled" && <button className="btn btn--ghost btn--sm" type="button" onClick={() => act(() => aiAdmin.saveKey(k.keyId, { enabled: true }))}>Enable</button>}
            {k.status !== "revoked" && <><button className="btn btn--ghost btn--sm" type="button" onClick={() => act(() => aiAdmin.rotateKey(k.keyId), "Regenerate? The current key stops working immediately.")}>Regenerate</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => act(() => aiAdmin.revokeKey(k.keyId), "Revoke this key now? This cannot be undone.")}>Revoke</button></>}</span>] }))} empty="No keys yet." />
      </Card>
      {detail && (
        <Card title={"Usage: " + detail.key.name} actions={<button className="btn btn--ghost btn--sm" type="button" onClick={() => setDetail(null)}>Close</button>}>
          <Bars series={detail.series} field="requests" label="Requests per day" />
          <Table head={["When", "Model", "Tokens", "Latency", "Status", "Error"]} rows={detail.recent.map((r) => ({ key: r.requestId + r.createdAt, cells: [when(r.createdAt), r.model, `${r.inputTokens}+${r.outputTokens}${r.tokensEstimated ? " (est.)" : ""}`, r.latencyMs + " ms", r.status, r.errorCategory || "–"] }))} empty="No requests yet." />
        </Card>
      )}
    </>
  );
}

/* ---------------- Models ---------------- */
function Models() {
  const [d, load] = useLoad(aiAdmin.models);
  const [name, setName] = useState(""), [busy, setBusy] = useState("");
  const run = async (key, fn, ok) => { setBusy(key); try { await fn(); toast.success(ok); load(); } catch (e) { fail(e); } finally { setBusy(""); } };
  return (
    <>
      <Card title="Models" hint={d && d.note}>
        <Table head={["Model", "Installed", "Served", "Default", "Last test", ""]} rows={(d ? d.models : []).map((m) => ({ key: m.name, cells: [<span>{m.label || m.name}<br /><small className="aii-dim">{m.name} · ctx {m.contextLength}{m.aliases && m.aliases.length ? " · aliases: " + m.aliases.join(", ") : ""}</small></span>, m.installed ? <Tone v={m.loaded ? "loaded" : "ok"}>{m.loaded ? "loaded" : gb(m.sizeBytes)}</Tone> : <Tone v="bad">not installed</Tone>, m.enabled ? <Tone v="active">enabled</Tone> : "off", m.isDefault ? "yes" : "",
          m.benchmark ? (m.benchmark.ok ? `${m.benchmark.tokensPerSec ?? "–"} tok/s · load ${m.benchmark.loadMs} ms · RAM ${m.benchmark.ollamaRssGbAfter ?? "–"} GB · ${m.benchmark.arch}` : "failed: " + m.benchmark.error) : "never tested",
          <span className="aii-row aii-wrap"><button className="btn btn--ghost btn--sm" disabled={busy === "t" + m.name} type="button" onClick={() => run("t" + m.name, () => aiAdmin.testModel(m.name), "Test finished")}>{busy === "t" + m.name ? "Testing…" : "Run test"}</button>
            <button className="btn btn--ghost btn--sm" type="button" onClick={() => { const a = window.prompt("Aliases for " + m.name + " (comma separated, e.g. fast, code, quality). Requests may use these names; 'auto' picks by task.", (m.aliases || []).join(", ")); if (a !== null) run("a" + m.name, () => aiAdmin.saveModel(m.name, { aliases: a.split(",").map((x) => x.trim()).filter(Boolean) }), "Aliases saved"); }}>Aliases</button>
            <button className="btn btn--ghost btn--sm" type="button" onClick={() => run("e" + m.name, () => aiAdmin.saveModel(m.name, { enabled: !m.enabled }), "Updated")}>{m.enabled ? "Disable" : "Enable"}</button>
            {m.enabled && !m.isDefault && <button className="btn btn--ghost btn--sm" type="button" onClick={() => window.confirm(`Send ALL default traffic to ${m.name}?`) && run("d" + m.name, () => aiAdmin.saveModel(m.name, { isDefault: true, confirm: m.name }), "Default changed")}>Make default</button>}</span>] }))} empty="No models." />
      </Card>
      {d && d.unregistered.length > 0 && <Card title="Installed in Ollama but not registered" hint="Existing models (Jarvis, Stashr Qwen…) are untouched and never served until you register and enable them.">
        <Table head={["Model", "Size", ""]} rows={d.unregistered.map((m) => ({ key: m.name, cells: [m.name, gb(m.sizeBytes), m.protected ? <Tone v="bad">locked: Stashr app model</Tone> : <button className="btn btn--ghost btn--sm" type="button" onClick={() => run("r" + m.name, () => aiAdmin.addModel({ name: m.name }), "Registered (disabled)")}>Register</button>] }))} />
      </Card>}
      <Card title="Register another model" hint="Install it first with `ollama pull <name>` on the VM (the AI Manager on the Server Manager page can pull approved models). Registering never routes traffic.">
        <div className="aii-row"><input placeholder="e.g. qwen3.5:9b" value={name} onChange={(e) => setName(e.target.value)} /><button className="btn btn--secondary btn--sm" type="button" disabled={!name} onClick={() => run("add", () => aiAdmin.addModel({ name }), "Registered").then(() => setName(""))}>Register</button></div>
      </Card>
    </>
  );
}

/* ---------------- Usage & analytics ---------------- */
function Analytics() {
  const [days, setDays] = useState(30);
  const [d] = useLoad(() => aiAdmin.analytics({ days }), [days]);
  const [users] = useLoad(aiAdmin.users);
  if (!d) return <Empty>Loading…</Empty>;
  const name = (id) => { const u = users && users.users.find((x) => x.userId === id); return u ? u.email || u.name : id || "(none)"; };
  const grp = (title, rows, label = (x) => x) => <Card title={title}><Table head={["", "Requests", "Failed", "Tokens", "Avg latency", "Groq"]} rows={rows.map((r) => ({ key: r.id, cells: [label(r.id), n(r.requests), n(r.failed), n(r.tokens), r.avgLatencyMs + " ms", n(r.fallback)] }))} /></Card>;
  return (
    <>
      <div className="aii-row"><Field label="Period"><select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90].map((x) => <option key={x} value={x}>{x} days</option>)}</select></Field></div>
      <div className="aii-kpis"><Kpi label="Requests" value={n(d.totals.requests)} /><Kpi label="Tokens" value={n(d.totals.tokens)} /><Kpi label="Error rate" value={d.errorRate + "%"} /><Kpi label="Avg latency" value={d.avgLatencyMs + " ms"} /></div>
      <Card title="Charts"><div className="aii-charts"><Bars series={d.series} field="requests" label="Requests per day" /><Bars series={d.series} field="tokens" label="Tokens per day" /><Bars series={d.series} field="failed" label="Failed requests per day" /><Bars series={d.series} field="avgLatencyMs" label="Average latency (ms)" /></div><p className="aii-dim">{d.tokenCountNote}</p></Card>
      {grp("Per user", d.byUser, name)}{grp("Per key", d.byKey)}{grp("Per model", d.byModel)}{grp("Per application", d.byApp, (x) => x || "(no label)")}
    </>
  );
}

/* ---------------- System prompts ---------------- */
function Prompts() {
  const [d, load] = useLoad(aiAdmin.prompts);
  const [sel, setSel] = useState(null), [versions, setVersions] = useState([]), [preview, setPreview] = useState(null), [pv, setPv] = useState({ application: "", profile: "" });
  const open = (p) => { setSel({ ...p }); setPreview(null); if (p.id) aiAdmin.promptVersions(p.id).then((r) => setVersions(r.versions)).catch(fail); else setVersions([]); };
  const save = async () => { try { const body = { name: sel.name, content: sel.content, description: sel.description, enabled: sel.enabled, enforced: sel.enforced, isDefault: sel.isDefault, assignedApps: sel.assignedApps, assignedUsers: sel.assignedUsers };
    const r = sel.id ? await aiAdmin.savePrompt(sel.id, body) : await aiAdmin.addPrompt({ slug: sel.slug, ...body }); toast.success("Saved"); load(); open(r.prompt); } catch (e) { fail(e); } };
  const csv = (v) => v.split(",").map((x) => x.trim()).filter(Boolean);
  return (
    <>
      <Card title="Priority order" hint={d && d.priority.map((p, i) => `${i + 1}. ${p}`).join("  →  ") + ". Request system messages are demoted below all of these."} />
      <Card title="Prompt profiles" actions={<button className="btn btn--secondary btn--sm" type="button" onClick={() => open({ slug: "", name: "", content: "", description: "", enabled: true, enforced: false, isDefault: false, assignedApps: [], assignedUsers: [] })}>New prompt</button>}>
        <Table head={["Name", "Version", "Flags", "Apps", ""]} rows={(d ? d.prompts : []).map((p) => ({ key: p.id, cells: [<span>{p.name}<br /><small className="aii-dim">{p.slug}</small></span>, "v" + p.version, [p.isDefault && "default", p.enforced && "enforced", !p.enabled && "off"].filter(Boolean).join(", ") || "on", p.assignedApps.join(", "), <button className="btn btn--ghost btn--sm" type="button" onClick={() => open(p)}>Edit</button>] }))} />
      </Card>
      {sel && (
        <Card title={sel.id ? "Edit " + sel.name : "New prompt"} actions={<button className="btn btn--ghost btn--sm" type="button" onClick={() => setSel(null)}>Close</button>}>
          {!sel.id && <Field label="Slug (lowercase, dashes)"><input value={sel.slug} onChange={(e) => setSel({ ...sel, slug: e.target.value })} /></Field>}
          <Field label="Name"><input value={sel.name} onChange={(e) => setSel({ ...sel, name: e.target.value })} /></Field>
          <Field label="Prompt text"><textarea rows="7" maxLength="8000" value={sel.content} onChange={(e) => setSel({ ...sel, content: e.target.value })} /></Field>
          <div className="aii-grid"><Field label="Assigned applications (comma separated)"><input value={sel.assignedApps.join(", ")} onChange={(e) => setSel({ ...sel, assignedApps: csv(e.target.value) })} /></Field><Field label="Assigned user ids (comma separated)"><input value={sel.assignedUsers.join(", ")} onChange={(e) => setSel({ ...sel, assignedUsers: csv(e.target.value) })} /></Field></div>
          <div className="aii-row aii-wrap">{[["enabled", "Enabled"], ["isDefault", "Default prompt"], ["enforced", "Admin-enforced rule (always applied first)"]].map(([k, l]) => <label key={k} className="aii-check"><input type="checkbox" checked={Boolean(sel[k])} onChange={(e) => setSel({ ...sel, [k]: e.target.checked })} />{l}</label>)}</div>
          <div className="aii-row"><button className="btn btn--primary btn--sm" type="button" onClick={save}>Save{sel.id ? " as new version" : ""}</button></div>
          {versions.length > 0 && <Table head={["Version", "When", "By", "Note", ""]} rows={versions.map((v) => ({ key: v.version, cells: ["v" + v.version, when(v.createdAt), v.createdBy, v.note, <button className="btn btn--ghost btn--sm" type="button" onClick={() => aiAdmin.rollbackPrompt(sel.id, v.version).then((r) => { toast.success("Rolled back"); load(); open(r.prompt); }).catch(fail)}>Roll back</button>] }))} />}
        </Card>
      )}
      <Card title="Preview what a request would be sent" hint="Combines the rules above for an application and profile.">
        <div className="aii-row aii-wrap"><input placeholder="application label" value={pv.application} onChange={(e) => setPv({ ...pv, application: e.target.value })} /><input placeholder="profile slug" value={pv.profile} onChange={(e) => setPv({ ...pv, profile: e.target.value })} /><button className="btn btn--secondary btn--sm" type="button" onClick={() => aiAdmin.previewPrompt(pv).then(setPreview).catch(fail)}>Preview</button></div>
        {preview && <><p className="aii-dim">Chosen: {preview.chosen} ({preview.level})</p><pre className="aii-pre">{preview.system}</pre></>}
      </Card>
    </>
  );
}

/* ---------------- Settings ---------------- */
function Settings() {
  const [d, load] = useLoad(aiAdmin.settings);
  const [s, setS] = useState(null);
  useEffect(() => { if (d) setS(d.settings); }, [d]);
  if (!s) return <Empty>Loading…</Empty>;
  const num = (k, label, hint) => <Field label={label} hint={hint}><input type="number" value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} /></Field>;
  const save = async () => { try { await aiAdmin.saveSettings(s); toast.success("Settings saved"); load(); } catch (e) { fail(e); } };
  const f = s.fallback;
  return (
    <>
      <Card title="Inference">
        <div className="aii-grid">{num("numCtx", "Context window (tokens)", "4096-8192 to start")}{num("maxOutputTokens", "Max answer tokens")}{num("concurrency", "Parallel inferences", "keep at 1 on this VM")}{num("maxQueue", "Queue length", "then 429")}{num("queueTimeoutMs", "Queue wait (ms)")}{num("requestTimeoutMs", "Request timeout (ms)")}{num("maxBodyKb", "Max request size (KB)")}{num("authFailLimit", "Bad keys per IP / 15 min")}
          <Field label="Keep model loaded after use" hint="e.g. 3m, 0 = unload at once"><input value={s.keepAlive} onChange={(e) => setS({ ...s, keepAlive: e.target.value })} /></Field>
          <Field label="Public API address" hint="Shown in the docs, e.g. https://ai.your-domain.com"><input value={s.publicBaseUrl} onChange={(e) => setS({ ...s, publicBaseUrl: e.target.value })} /></Field></div>
        <label className="aii-check"><input type="checkbox" checked={s.think} onChange={(e) => setS({ ...s, think: e.target.checked })} />Let the model "think" before answering (slower)</label>
      </Card>
      <Card title="Auto routing by type of work" hint='A request with "model": "auto" is classified (code, infra, hindi, extract, quick, longform, general) and sent to the alias below. A request may also force one with "task". Stashr app models are locked and can never be a target.'>
        <div className="aii-grid">{Object.keys(s.routing).map((t) => <Field key={t} label={t}><input value={s.routing[t]} onChange={(e) => setS({ ...s, routing: { ...s.routing, [t]: e.target.value.trim() } })} /></Field>)}</div>
      </Card>
      <Card title="Data and retention" hint="Prompts and answers are never logged. Request metadata is deleted automatically after the retention period.">
        {num("retentionDays", "Request log retention (days)")}
        <label className="aii-check"><input type="checkbox" checked={s.storeConversations} onChange={(e) => setS({ ...s, storeConversations: e.target.checked })} />Store conversation history (per user, enables conversation_id and /v1/chat/reset)</label>
      </Card>
      <Card title="Groq fallback" hint="Off by default: everything stays on this VM. When on, only requests of allowed users AND listed applications are sent, never ones that look like they hold secrets or personal data.">
        <div className="aii-grid">
          <Field label="Mode"><select value={f.mode} onChange={(e) => setS({ ...s, fallback: { ...f, mode: e.target.value } })}><option value="local">Local only</option><option value="groq-fallback">Local, Groq when it is down</option></select></Field>
          <Field label="Applications allowed (comma separated)"><input value={f.apps.join(", ")} onChange={(e) => setS({ ...s, fallback: { ...f, apps: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) } })} /></Field>
          <Field label="Timeout (ms)"><input type="number" value={f.timeoutMs} onChange={(e) => setS({ ...s, fallback: { ...f, timeoutMs: Number(e.target.value) } })} /></Field>
          <Field label="Retries"><input type="number" value={f.retries} onChange={(e) => setS({ ...s, fallback: { ...f, retries: Number(e.target.value) } })} /></Field>
          <Field label="Groq model"><input value={f.model} onChange={(e) => setS({ ...s, fallback: { ...f, model: e.target.value } })} /></Field>
        </div>
      </Card>
      <Card title="Enforced safety policy" hint="Always the first text every model sees. Users and requests cannot override it."><textarea rows="4" maxLength="4000" value={s.enforcedPolicy} onChange={(e) => setS({ ...s, enforcedPolicy: e.target.value })} /></Card>
      <button className="btn btn--primary" type="button" onClick={save}>Save settings</button>
    </>
  );
}

/* ---------------- Logs ---------------- */
function Logs({ users }) {
  const [status, setStatus] = useState("all"), [user, setUser] = useState("");
  const [reqs] = useLoad(() => aiAdmin.requests({ status, userId: user || undefined, limit: 100 }), [status, user]);
  const [fails] = useLoad(aiAdmin.authFailures), [audit] = useLoad(aiAdmin.audit);
  return (
    <>
      <Card title="Request history" hint="Metadata only: no prompts, answers or keys.">
        <div className="aii-row aii-wrap"><Field label="Outcome"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All</option><option value="ok">Succeeded</option><option value="failed">Failed</option></select></Field>
          <Field label="User"><select value={user} onChange={(e) => setUser(e.target.value)}><option value="">All</option>{users.map((u) => <option key={u.userId} value={u.userId}>{u.email || u.name}</option>)}</select></Field></div>
        <Table head={["When", "User", "Key", "App", "Model", "Tokens", "Latency", "Status", "Provider", "Error"]} rows={(reqs ? reqs.requests : []).map((r, i) => ({ key: i, cells: [when(r.createdAt), (users.find((u) => u.userId === r.userId) || {}).email || r.userId || "–", r.keyId || "–", r.application || "–", r.model || "–", `${r.inputTokens}+${r.outputTokens}${r.tokensEstimated ? "*" : ""}`, r.latencyMs + " ms", r.status, r.provider + (r.fallback ? " (fallback)" : ""), r.errorCategory || ""] }))} />
      </Card>
      <Card title="Failed authentication attempts" hint="Attempts are identified by a short digest, never by the key that was tried.">
        <Table head={["When", "IP", "Status", "Key", "Attempt digest", "Endpoint"]} rows={(fails ? fails.failures : []).map((r, i) => ({ key: i, cells: [when(r.at), r.ip, r.status, r.keyId || "unknown", r.attempt || "–", r.endpoint] }))} empty="No failed attempts." />
      </Card>
      <Card title="Admin audit log">
        <Table head={["When", "Admin", "Action", "Target", "Details"]} rows={(audit ? audit.entries : []).map((r, i) => ({ key: i, cells: [when(r.createdAt), r.actor, r.action, r.target, JSON.stringify(r.meta)] }))} empty="Nothing audited yet." />
      </Card>
    </>
  );
}

/* ---------------- My API (any enabled user) ---------------- */
function MyApi() {
  const [me, loadMe] = useLoad(aiMine.me);
  const [keys, loadKeys] = useLoad(aiMine.keys), [usage] = useLoad(() => aiMine.usage(30)), [reqs] = useLoad(() => aiMine.requests({ limit: 50 }));
  const [secret, setSecret] = useState(null), [form, setForm] = useState({ name: "", application: "" }), [test, setTest] = useState(null);
  if (!me) return <Empty>Loading…</Empty>;
  if (!me.enabled) return <Card title="AI API"><p>AI access is not enabled for your account. Ask an administrator to turn it on.</p></Card>;
  const create = async () => { try { setSecret(await aiMine.createKey(form)); setForm({ name: "", application: "" }); loadKeys(); loadMe(); } catch (e) { fail(e); } };
  const revoke = async (k) => { if (!window.confirm("Revoke this key now?")) return; try { await aiMine.revokeKey(k.keyId); loadKeys(); } catch (e) { fail(e); } };
  const run = async (inference) => { try { setTest(await aiMine.test(inference)); } catch (e) { fail(e); } };
  const L = me.limits, U = me.usage;
  return (
    <>
      {me.suspended && <p className="aii-bad">Your AI access is suspended.</p>}
      <div className="aii-kpis">
        <Kpi label="Requests today" value={`${n(U.today.requests)} / ${lim(L.dailyRequests)}`} note={me.remaining.requestsToday != null ? n(me.remaining.requestsToday) + " left" : ""} />
        <Kpi label="Tokens this month" value={`${n(U.month.tokens)} / ${lim(L.monthlyTokens)}`} note={me.remaining.tokensMonth != null ? n(me.remaining.tokensMonth) + " left" : ""} />
        <Kpi label="Rate limit" value={L.rpm ? L.rpm + " / min" : "unlimited"} /><Kpi label="Models" value={me.models.join(", ")} />
      </div>
      {L.monthlyTokens > 0 && <Meter value={U.month.tokens} max={L.monthlyTokens} />}
      <SecretOnce secret={secret} onDone={() => setSecret(null)} />
      <Card title="My API keys">
        {me.canSelfServe ? <div className="aii-row aii-wrap"><input placeholder="Key name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /><input placeholder="Application (optional)" value={form.application} onChange={(e) => setForm({ ...form, application: e.target.value })} /><button className="btn btn--primary btn--sm" type="button" disabled={!form.name} onClick={create}>Create key</button></div> : <p className="aii-dim">An administrator creates keys for your account.</p>}
        <Table head={["Name", "Key", "Status", "Last used", "Expires", ""]} rows={(keys ? keys.keys : []).map((k) => ({ key: k.keyId, cells: [<span>{k.name}<br /><small className="aii-dim">{k.application}</small></span>, <code>{k.prefix}</code>, <Tone v={k.status} />, when(k.lastUsedAt), k.expiresAt ? when(k.expiresAt) : "never", k.status === "active" ? <button className="btn btn--ghost btn--sm" type="button" onClick={() => revoke(k)}>Revoke</button> : ""] }))} empty="No keys." />
      </Card>
      <Card title="Test my connection" hint="Checks the service and your account. The real request counts as one request of yours.">
        <div className="aii-row"><button className="btn btn--secondary btn--sm" type="button" onClick={() => run(false)}>Check status</button><button className="btn btn--secondary btn--sm" type="button" onClick={() => run(true)}>Run a real test request</button></div>
        {test && <pre className="aii-pre">{JSON.stringify(test, null, 2)}</pre>}
      </Card>
      {usage && <Card title="My usage (30 days)"><div className="aii-charts"><Bars series={usage.series} field="requests" label="Requests per day" /><Bars series={usage.series} field="tokens" label="Tokens per day" /></div></Card>}
      <Card title="My recent requests"><Table head={["When", "Model", "Tokens", "Latency", "Status", "Error"]} rows={(reqs ? reqs.requests : []).map((r, i) => ({ key: i, cells: [when(r.createdAt), r.model, `${r.inputTokens}+${r.outputTokens}`, r.latencyMs + " ms", r.status, r.errorCategory || ""] }))} /></Card>
      <Docs baseUrl={me.baseUrl} models={me.models} />
    </>
  );
}

/* ---------------- shell ---------------- */
const ADMIN_TABS = [["overview", "Overview"], ["keys", "API Manager"], ["users", "Users & Access"], ["models", "Models"], ["analytics", "Usage & Analytics"], ["prompts", "System Prompts"], ["settings", "Settings"], ["logs", "Logs"], ["mine", "My API"], ["docs", "Docs"]];

export default function AIInfra() {
  const { profile } = useVault();
  const admin = Boolean(profile && profile.isAdmin);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const [tab, setTab] = useState(() => ADMIN_TABS.some(([key]) => key === requestedTab) ? requestedTab : "overview");
  const [models, setModels] = useState([]), [users, setUsers] = useState([]), [base, setBase] = useState("");
  useEffect(() => {
    if (!admin) return;
    if (ADMIN_TABS.some(([key]) => key === requestedTab)) setTab(requestedTab);
  }, [admin, requestedTab]);
  const pickTab = (next) => {
    setTab(next);
    setSearchParams((current) => { const updated = new URLSearchParams(current); updated.set("tab", next); return updated; });
  };
  useEffect(() => { if (!admin) return; aiAdmin.models().then((r) => setModels(r.models.map((m) => m.name))).catch(() => {}); aiAdmin.users().then((r) => setUsers(r.users)).catch(() => {}); aiAdmin.settings().then((r) => setBase(r.settings.publicBaseUrl)).catch(() => {}); }, [admin, tab]);
  if (!admin) return <main className="aii-page"><header><h1>AI API</h1><p className="aii-dim">Your own keys, limits and usage for the Stashr AI API.</p></header><div id="ai-tab-mine"><MyApi /></div></main>;
  return (
    <main className="aii-page">
      <header><h1>AI Infrastructure</h1><p className="aii-dim">Qwen 3.5 9B on this VM through Ollama (loopback only), served by the authenticated Stashr AI gateway.</p></header>
      <nav className="aii-tabs" role="tablist">{ADMIN_TABS.map(([id, l]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-active" : ""} onClick={() => pickTab(id)}>{l}</button>)}</nav>
      {tab === "overview" && <div id="ai-tab-overview"><Overview /></div>}{tab === "keys" && <div id="ai-tab-keys"><ApiManager models={models} /></div>}{tab === "users" && <div id="ai-tab-users"><Users models={models} /></div>}{tab === "models" && <div id="ai-tab-models"><Models /></div>}
      {tab === "analytics" && <div id="ai-tab-analytics"><Analytics /></div>}{tab === "prompts" && <div id="ai-tab-prompts"><Prompts /></div>}{tab === "settings" && <div id="ai-tab-settings"><Settings /></div>}{tab === "logs" && <div id="ai-tab-logs"><Logs users={users} /></div>}
      {tab === "mine" && <div id="ai-tab-mine"><MyApi /></div>}{tab === "docs" && <div id="ai-tab-docs"><Docs baseUrl={base} models={models} /></div>}
    </main>
  );
}
