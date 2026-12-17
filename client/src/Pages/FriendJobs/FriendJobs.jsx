import React, { useCallback, useEffect, useState } from "react";
import { publicApiBase } from "../../api/client";
import "./FriendJobs.css";

/* The friend's own jobs page (/jobs/apply) and the app's download page (/hub/friends/install). No Stashr vault login here. */
const KEY = "friend-jobs-token";

async function call(path, body) {
  const token = sessionStorage.getItem(KEY);
  const r = await fetch(`${publicApiBase}/friend/${path}`, {
    method: body ? "POST" : "GET",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: r.status });
  if (data.token) sessionStorage.setItem(KEY, data.token);
  return data;
}

export function FriendInstall() {
  return (
    <div className="fj">
      <h1>Stashr Hub</h1>
      <a className="fj-button" href={`${publicApiBase}/friend/apk`}>Download the Android app</a>
      <ol>
        <li>Install the downloaded file on your tablet (allow “unknown apps” when Android asks).</li>
        <li>Install LinkedIn and sign in.</li>
        <li>On <a href="/jobs/apply">/jobs/apply</a> make a tablet code and type it in the app.</li>
        <li>In the app, open accessibility settings and switch Stashr Hub on.</li>
        <li>Keep the tablet on, charging and online.</li>
      </ol>
    </div>
  );
}

/** The same questions as JSON: download or copy them, fill the "answer" fields (by hand or with any assistant), paste back. */
function JsonAnswers({ basics, onSave }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const json = () => JSON.stringify(basics.map((b) => ({ key: b.key, question: b.label, answer: b.value === true ? "yes" : b.value === false ? "no" : String(b.value ?? "") })), null, 2);
  const download = () => {
    const url = URL.createObjectURL(new Blob([json()], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "job-questions.json" }).click();
    URL.revokeObjectURL(url);
  };
  const apply = () => {
    try {
      const data = JSON.parse(text.replace(/^\s*```(json)?|```\s*$/g, ""));
      const pairs = Array.isArray(data) ? data.map((x) => [x.key, x.answer]) : Object.entries(data);
      const values = Object.fromEntries(pairs.filter(([k, v]) => basics.some((b) => b.key === k) && v !== "" && v !== null && v !== undefined).map(([k, v]) => [k, v === true ? "yes" : v === false ? "no" : String(v)]));
      if (!Object.keys(values).length) return setNote("No answers found in that JSON.");
      setNote(`${Object.keys(values).length} answers read.`);
      onSave(values);
    } catch { setNote("That is not valid JSON."); }
  };
  return (
    <div className="fj-json">
      <p>Fill everything at once:{" "}
        <button type="button" onClick={download}>Download JSON</button>{" "}
        <button type="button" onClick={() => navigator.clipboard.writeText(json()).then(() => setNote("Copied."), () => setNote("Could not copy: use Download."))}>Copy JSON</button></p>
      <textarea rows={6} placeholder="Paste the filled JSON here" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={apply}>Save pasted JSON</button> <span>{note}</span>
    </div>
  );
}

function Count({ title, c }) {
  return (
    <div className="fj-count">
      <span>{title}</span><strong>{c.total}</strong>
      <small>LinkedIn {c.easy} · Company sites {c.company}</small>
    </div>
  );
}

function Question({ q, onSave }) {
  const [v, setV] = useState(q.suggestion || "");
  return (
    <form className="fj-q" onSubmit={(e) => { e.preventDefault(); if (v) onSave(q.id, v); }}>
      <p>{q.text}</p>
      {q.jobs.map((j, i) => <small key={i}>{j.title} · {j.company}{j.location ? ` · ${j.location}` : ""} · {j.pay || "pay not mentioned in the job"}{j.url ? <> · <a href={j.url} target="_blank" rel="noreferrer">open job</a></> : null}</small>)}
      {q.kind === "multi" && q.options.length
        ? <div className="fj-multi">{q.options.map((o) => <label key={o}><input type="checkbox" checked={v.split("; ").includes(o)} onChange={(e) => setV(q.options.filter((x) => (x === o ? e.target.checked : v.split("; ").includes(x))).join("; "))} /> {o}</label>)}</div>
        : q.options.length
        ? <select value={v} onChange={(e) => setV(e.target.value)} required><option value="">Choose…</option>{q.options.map((o) => <option key={o}>{o}</option>)}</select>
        : <input value={v} onChange={(e) => setV(e.target.value)} required />}
      <button>Save</button>
    </form>
  );
}

export default function FriendJobs() {
  const [me, setMe] = useState(null);
  const [signedIn, setSignedIn] = useState(Boolean(sessionStorage.getItem(KEY)));
  const [msg, setMsg] = useState("");
  const [values, setValues] = useState({});
  const [role, setRole] = useState("");
  const [code, setCode] = useState("");
  const [testCount, setTestCount] = useState(1);

  const show = useCallback((d) => { setMe(d); if (d.basics) setValues(Object.fromEntries(d.basics.map((b) => [b.key, b.value === true ? "yes" : b.value === false ? "no" : b.value]))); }, []);
  const load = useCallback(() => call("me").then(show).catch((e) => { if (e.status === 401) { sessionStorage.removeItem(KEY); setSignedIn(false); } else setMsg(e.message); }), [show]);
  useEffect(() => { if (signedIn) load(); }, [signedIn, load]);
  // While the LinkedIn test runs the page follows it.
  const testing = Boolean(me && me.test && me.test.running);
  useEffect(() => { if (!testing) return undefined; const t = setInterval(load, 8000); return () => clearInterval(t); }, [testing, load]);
  const act = async (path, body, done) => {
    setMsg("Working…");
    try { const d = await call(path, body); if (d.counts) show(d); setMsg(done || "Saved."); return d; } catch (e) { setMsg(e.message); return null; }
  };
  const signOut = () => { sessionStorage.removeItem(KEY); setSignedIn(false); setMe(null); };
  const form = (e) => Object.fromEntries(new FormData(e.target));

  if (!signedIn) {
    return (
      <div className="fj">
        <h1>Jobs auto apply</h1>
        <form onSubmit={async (e) => { e.preventDefault(); if (await act("login", form(e), " ")) setSignedIn(true); }}>
          <input name="username" placeholder="Name" autoComplete="username" required />
          <input name="password" type="password" placeholder="Password" autoComplete="current-password" required />
          <button>Sign in</button>
        </form>
        <p>{msg}</p>
      </div>
    );
  }
  if (!me) return <div className="fj"><p>{msg || "Loading…"}</p></div>;
  if (me.role === "admin") {
    return (
      <div className="fj">
        <header><h1>Admin</h1><button onClick={signOut}>Sign out</button></header>
        {(me.applicants || []).map((a) => (
          <section key={a.username}>
            <h2>{a.username}</h2>
            <div className="fj-counts"><Count title="Today" c={a.counts.today} /><Count title="Lifetime" c={a.counts.lifetime} /></div>
            <form onSubmit={async (e) => { e.preventDefault(); await act("admin/reset", { ...form(e), username: a.username }, "New password set. They must change it at sign in."); }}>
              <input name="password" type="password" placeholder={`New first password for ${a.username}`} minLength={8} required />
              <button>Reset password</button>
            </form>
          </section>
        ))}
        <h2>Add a user</h2>
        <form onSubmit={async (e) => { e.preventDefault(); const el = e.currentTarget; if (await act("admin/users", form(e), "User added. They change the password at first sign in.")) el.reset(); }}>
          <input name="username" placeholder="User name (small letters, numbers)" pattern="[a-z0-9]{2,30}" required />
          <input name="password" type="password" placeholder="First password (8 or more)" minLength={8} required />
          <button>Add user</button>
        </form>
        <p>{msg}</p>
      </div>
    );
  }
  if (me.mustChange) {
    return (
      <div className="fj">
        <h1>Set your own password</h1>
        <form onSubmit={async (e) => { e.preventDefault(); if (await act("password", form(e), "Password changed.")) load(); }}>
          <input name="current" type="password" placeholder="Current password" required />
          <input name="password" type="password" placeholder="New password (8 characters or more)" minLength={8} required />
          <button>Change password</button>
        </form>
        <p>{msg}</p>
      </div>
    );
  }
  const s = me.settings;
  const upload = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => act("resume", { fileName: file.name, data: String(reader.result).split(",")[1] }, "Resume read.");
    reader.readAsDataURL(file);
  };
  const toggleRole = (r) => act("roles", { roles: me.roles.includes(r) ? me.roles.filter((x) => x !== r) : [...me.roles, r] });
  return (
    <div className="fj">
      <header><h1>Jobs auto apply</h1><button onClick={signOut}>Sign out</button></header>
      <p className="fj-msg">{msg}</p>
      {(me.waiting || []).length > 0 && (
        <section className="fj-wait">
          <h2>Company forms waiting for you</h2>
          {me.waiting.map((a) => (
            <p key={a.id}>
              <a href={a.url} target="_blank" rel="noreferrer">{a.title} at {a.company}</a> {a.location}{" "}
              <button onClick={() => act(`applications/${a.id}`, { action: "submit", hash: a.hash }, "It will be submitted by your tablet.")}>Submit</button>{" "}
              <button onClick={() => act(`applications/${a.id}`, { action: "skip" }, "Skipped.")}>Skip</button>
            </p>
          ))}
        </section>
      )}
      <label className="fj-switch">
        <input type="checkbox" role="switch" checked={me.settings.enabled} onChange={(e) => act("settings", { enabled: e.target.checked }, e.target.checked ? "Applying is on." : "Applying is off.")} />
        <span>Auto apply is {me.settings.enabled ? "ON" : "OFF"}</span>
      </label>
      <div className="fj-counts"><Count title="Today" c={me.counts.today} /><Count title="Lifetime" c={me.counts.lifetime} /></div>

      {me.questions.length ? <section><h2>Questions waiting for you ({me.questions.length})</h2>{me.questions.map((q) => <Question key={q.id} q={q} onSave={(id, answer) => act(`questions/${id}`, { answer })} />)}</section> : null}

      <section>
        <h2>1. Resume</h2>
        <p>{me.resume ? `${me.resume.fileName} · skills: ${me.resume.skills.join(", ") || "none read"}` : "Upload your resume (PDF or DOCX, up to 5 MB). It is read on the server and by the Groq and local AI models."}</p>
        <input type="file" accept=".pdf,.docx" onChange={(e) => upload(e.target.files[0])} />
      </section>

      <section>
        <h2>2. Job roles</h2>
        <div className="fj-chips">{[...new Set([...me.roles, ...me.suggestedRoles])].map((r) => <button key={r} className={me.roles.includes(r) ? "on" : ""} onClick={() => toggleRole(r)}>{r}</button>)}</div>
        <form onSubmit={(e) => { e.preventDefault(); if (role.trim()) toggleRole(role.trim()); setRole(""); }}>
          <input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Add a role of your own" />
          <button>Add</button>
        </form>
      </section>

      <section>
        <h2>3. Basic questions</h2>
        <form onSubmit={(e) => { e.preventDefault(); act("profile", { values }); }}>
          <JsonAnswers basics={me.basics} onSave={(values) => act("profile", { values }, "Answers saved.")} />
          {me.basics.map((b) => (
            <label key={b.key}>{b.label}
              {b.kind === "yesno"
                ? <select value={values[b.key] ?? ""} onChange={(e) => setValues({ ...values, [b.key]: e.target.value })}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select>
                : <input type={b.kind === "number" ? "number" : "text"} step="any" value={values[b.key] ?? ""} onChange={(e) => setValues({ ...values, [b.key]: e.target.value })} />}
            </label>
          ))}
          <button>Save answers</button>
        </form>
      </section>

      <section>
        <h2>4. Tablet</h2>
        <p>{me.tablet ? `${me.tablet.name}: ${me.tablet.online ? "online" : "offline"}` : "No tablet linked yet."} <a href="/hub/friends/install">Get the app</a></p>
        <button onClick={async () => { const d = await act("pair-code", {}, "Code made."); if (d) setCode(d.code); }}>Make a code</button>
        {code ? <p className="fj-code">{code}</p> : null}
      </section>

      <section>
        <h2>Test LinkedIn apply</h2>
        <p>The tablet opens LinkedIn, finds one opening for your first role and fills its form to the end. Nothing is sent.</p>
        <label>How many applications to fill{" "}
          <select value={testCount} onChange={(e) => setTestCount(Number(e.target.value))}>{[1, 3, 5, 10].map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>{" "}
        <button disabled={testing} onClick={async () => { const d = await act("test-linkedin", { count: testCount }, "The test started on your tablet."); if (d) load(); }}>{testing ? "Test running…" : "Test LinkedIn apply"}</button>
        {me.test ? (
          <div>
            <p><b>{me.test.running ? "Running" : me.test.finished ? (me.test.ok ? "Done" : "Finished: no form was filled") : "No answer from the tablet"}</b> · filled {me.test.filled} of {me.test.asked}, failed {me.test.failed} · {Math.floor(me.test.seconds / 60)} min {me.test.seconds % 60} s{me.test.perApp ? ` · about ${me.test.perApp} s each` : ""}</p>
            <pre className="fj-log">{(me.test.lines || []).map((l) => `${new Date(l.at).toLocaleTimeString()}  ${l.text}`).join("\n")}</pre>
          </div>
        ) : null}
      </section>

      <section>
        <h2>5. Applying</h2>
        <form key={`${s.from}${s.to}${s.dailyLimit}`} onSubmit={(e) => { e.preventDefault(); const f = form(e); act("settings", { from: f.from, to: f.to, dailyLimit: Number(f.dailyLimit) }); }}>
          <label>From<input name="from" type="time" defaultValue={s.from} /></label>
          <label>To<input name="to" type="time" defaultValue={s.to} /></label>
          <label>LinkedIn applications a day<input name="dailyLimit" type="number" min="5" max="50" defaultValue={s.dailyLimit} /></label>
          <button>Save times</button>
        </form>
        <p>{s.lastStatus}</p>
      </section>
    </div>
  );
}
