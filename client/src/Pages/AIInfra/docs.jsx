import React, { useState } from "react";
import { Card } from "./kit";

const CODES = [
  ["400 invalid_request / invalid_json", "The body or a parameter is wrong. The message says which."],
  ["400 context_length_exceeded", "The conversation does not fit the model's context window."],
  ["401 invalid_api_key / api_key_revoked / api_key_expired / api_key_disabled", "Missing, wrong or no-longer-valid key."],
  ["403 ai_access_disabled / account_suspended / permission_denied / model_not_allowed", "The account or key may not do this."],
  ["404 model_not_found", "No such model, or it is not enabled."],
  ["413 request_too_large", "Body larger than the configured limit."],
  ["429 rate_limit_exceeded", "Too many requests per minute. Wait Retry-After seconds."],
  ["429 quota_exceeded", "Daily or monthly request/token limit reached."],
  ["429 queue_full / too_many_auth_failures", "The server is busy, or this address had too many bad keys. Retry later."],
  ["502 backend_unavailable / 503 model_unavailable / 504 timeout", "The local model is down, missing or too slow."],
];

export default function Docs({ baseUrl, models }) {
  const base = baseUrl || "https://ai.your-domain.com";
  const model = (models && models[0]) || "qwen3.5:9b";
  const [lang, setLang] = useState("curl");
  const code = {
    curl: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $STASHR_AI_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"temperature":0.3,"max_tokens":200}'

# streaming
curl -N ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $STASHR_AI_KEY" -H "Content-Type: application/json" \\
  -d '{"model":"${model}","stream":true,"messages":[{"role":"user","content":"Count to five"}]}'`,
    node: `// Node 18+ (no packages)
const r = await fetch("${base}/v1/chat/completions", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.STASHR_AI_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "${model}", messages: [{ role: "user", content: "Hello" }] }),
});
const data = await r.json();
console.log(data.choices[0].message.content, data.usage);

// streaming
const s = await fetch("${base}/v1/chat/completions", { method: "POST",
  headers: { Authorization: "Bearer " + process.env.STASHR_AI_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "${model}", stream: true, messages: [{ role: "user", content: "Count to five" }] }) });
const dec = new TextDecoder(); let buf = "";
for await (const chunk of s.body) {
  buf += dec.decode(chunk, { stream: true });
  for (const line of buf.split("\\n\\n").slice(0, -1)) {
    const d = line.replace(/^data: /, "");
    if (d !== "[DONE]") process.stdout.write(JSON.parse(d).choices[0]?.delta?.content ?? "");
  }
  buf = buf.slice(buf.lastIndexOf("\\n\\n") + 2);
}`,
    python: `# pip install requests   (or use the official openai package with base_url="${base}/v1")
import os, json, requests

H = {"Authorization": "Bearer " + os.environ["STASHR_AI_KEY"]}
r = requests.post("${base}/v1/chat/completions", headers=H, timeout=200,
                  json={"model": "${model}", "messages": [{"role": "user", "content": "Hello"}]})
r.raise_for_status()
print(r.json()["choices"][0]["message"]["content"])

# streaming
with requests.post("${base}/v1/chat/completions", headers=H, stream=True, timeout=200,
                   json={"model": "${model}", "stream": True, "messages": [{"role": "user", "content": "Count to five"}]}) as s:
    for line in s.iter_lines():
        if line.startswith(b"data: ") and line != b"data: [DONE]":
            print(json.loads(line[6:])["choices"][0]["delta"].get("content", ""), end="", flush=True)`,
  }[lang];
  return (
    <>
      <Card title="Base URL and authentication">
        <p>Base URL: <code>{base}</code> {baseUrl ? null : <span className="aii-dim">(ask an administrator to set the public address in Settings)</span>}</p>
        <p>Send your key on every request: <code>Authorization: Bearer sk-stashr_…</code>. Keys are created in <b>API keys</b> and shown once. Use one key per application, keep it in an environment variable or secret store, never in browser code, a repository or a chat. If one leaks, revoke it and create another: the old one stops working immediately.</p>
      </Card>
      <Card title="Endpoints">
        <ul className="aii-list">
          <li><code>POST /v1/chat/completions</code> OpenAI-compatible. Fields: <code>model</code>, <code>messages</code> (system, user, assistant), <code>temperature</code> 0-2, <code>top_p</code> 0-1, <code>max_tokens</code>, <code>stop</code> (up to 4), <code>stream</code>, <code>stream_options.include_usage</code>. Optional: <code>conversation_id</code> (only if conversation storage is on), <code>prompt_profile</code>.</li>
          <li><code>GET /v1/models</code> the models your key may use.</li>
          <li><code>GET /v1/usage</code> today and this month, your limits, what remains.</li>
          <li><code>GET /v1/account</code> your user id, key details, limits.</li>
          <li><code>GET /v1/health</code> public status (no key needed).</li>
          <li><code>POST /v1/chat/reset</code> <code>{`{"conversation_id":"…"}`}</code> forgets a stored conversation (only if enabled).</li>
        </ul>
        <p className="aii-dim">Administrative operations are not part of this API: they exist only inside Stashr, behind admin login.</p>
      </Card>
      <Card title="Examples" actions={<div className="aii-tabs aii-tabs--small">{["curl", "node", "python"].map((l) => <button key={l} type="button" className={lang === l ? "is-active" : ""} onClick={() => setLang(l)}>{l === "node" ? "Node.js" : l === "python" ? "Python" : "cURL"}</button>)}</div>}>
        <pre className="aii-pre">{code}</pre>
      </Card>
      <Card title="Responses">
        <pre className="aii-pre">{`{
  "id": "chatcmpl-…", "object": "chat.completion", "created": 1760000000, "model": "${model}",
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "Hello! How can I help?" }, "finish_reason": "stop" }],
  "usage": { "prompt_tokens": 21, "completion_tokens": 8, "total_tokens": 29 }
}

# streaming: text/event-stream
data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}
data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hel"}}]}
data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}
data: [DONE]

# errors
{ "error": { "message": "Your daily request limit has been reached.", "type": "quota_error", "code": "quota_exceeded" } }`}</pre>
        <p className="aii-dim">Token counts are the real values reported by the model. If a backend ever omits them the figure is an estimate and <code>usage.estimated</code> is <code>true</code>.</p>
      </Card>
      <Card title="Limits and quota behaviour">
        <ul className="aii-list">
          <li><b>Rate limit:</b> requests per minute per key and per user. Over it you get 429 with a <code>Retry-After</code> header (seconds).</li>
          <li><b>Quotas:</b> daily and monthly request and token limits per user (and optionally per key), counted in UTC. <code>GET /v1/usage</code> shows what is left; <code>max_tokens</code> is lowered automatically so one answer cannot run past your remaining tokens.</li>
          <li><b>Queue:</b> the model answers one request at a time on this server. Others wait briefly; if the line is full you get 429 <code>queue_full</code>: retry after a few seconds.</li>
          <li><b>Context:</b> the context window is small (see Models). A conversation that does not fit gets 400 <code>context_length_exceeded</code>.</li>
          <li><b>System prompts:</b> admin rules always apply first. A <code>system</code> message you send is added as lower-priority context and cannot cancel them.</li>
          <li><b>Privacy:</b> prompts and answers are not stored. Only counts, timing and status are logged.</li>
        </ul>
      </Card>
      <Card title="Error codes">
        <table className="aii-table"><tbody>{CODES.map(([c, d]) => <tr key={c}><td><code>{c}</code></td><td>{d}</td></tr>)}</tbody></table>
      </Card>
    </>
  );
}
