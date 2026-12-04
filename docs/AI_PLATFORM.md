# Stashr AI platform

Self-hosted, multi-user AI API: Qwen 3.5 9B on Ollama (loopback only) behind an authenticated gateway, managed from Stashr > AI Infrastructure.

```
apps / users -> Caddy (HTTPS, ai.<domain>) -> stashr-ai-gateway :8788 (127.0.0.1) -> Ollama :11434 (127.0.0.1)
Stashr UI -> Stashr API /api/ai-infra/* (Stashr login + admin) -> MongoDB (aiUsers, aiApiKeys, aiUsage, aiRequests, aiSystemPrompts, aiPromptVersions, aiModels, aiSettings, aiAuditLogs, aiConversations)
```

- Gateway code: `server/aiGateway/` (own process, `standalone.js`; only shares MongoDB). Control plane: `server/router/aiInfra.js`. UI: `client/src/Pages/AIInfra/`.
- Keys: `sk-stashr_` + 256-bit random. Only an HMAC-SHA256 digest is stored; shown once. The key pepper defaults to `SECRET_KEY`, shared by API and gateway.
- Nobody has AI access until an admin enables the user. Limits: per user and per key (the smaller wins), 0 = unlimited.
- Prompts and answers are never stored (conversation history only if enabled in Settings). Groq fallback is off by default.
- New models are never served or made default without a test and explicit confirmation.

## Deploy (Oracle VM)
```bash
bash deploy/ai-gateway/install.sh                                              # read-only preflight
sudo bash deploy/ai-gateway/install.sh --apply --pull-model --domain ai.your-domain.com
```
The script does not touch existing services, never overwrites the Caddyfile (it backs up and appends), and refuses a domain that does not resolve to the VM. Then in Stashr: Models > Run test > (already enabled) ; Users > enable; API Manager > create key; and verify with real inference:
```bash
AI_BASE_URL=https://ai.your-domain.com STASHR_AI_KEY=sk-stashr_... node server/aiGateway/tools/live-check.js
```
Restart the Stashr API once so it mounts `/api/ai-infra`. Ollama limits come from the existing `docs/ORACLE_AI_OPTIMIZATION.md` profile.
