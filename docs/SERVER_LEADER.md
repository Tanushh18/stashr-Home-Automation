# Leader server

One Stashr server can be made the **leader** from the website (Server Manager, `/server-manager`, administrators only). Every other server becomes a **standby**.

## What a standby does
It answers app requests with `503` and the headers `X-Stashr-Standby: 1` and `X-Stashr-Leader: <leader url>`. The website, the browser extension and the Stashr, Hub, TV, Cast and Location apps already move on to the next server on a 502/503/504, so they end up on the leader whatever order their server list is in. No app update is needed.

Always answered by every server, so management never depends on which server is reached: `/health` and its aliases, `/api/server-manager/*`, `/leader`, `/registry*`, `/telegram/webhook/*` and `/render/ops/tick`.

## Where it is stored
`server_leader` collection (one document). All servers share the database and read it every 10 seconds; the server that handles the change updates itself at once.

## Choosing a leader
`PUT /api/server-manager/leader { "url": "<server>" }` (administrator). The address must be one of the known Stashr servers and must answer `/health` with its database connected. `{ "url": null }` switches leader mode off. `{ "failOpen": true|false }` sets the safety net below. Choosing a leader also re-points every connected Telegram bot's webhook at it.

## Safety net (fail-open, on by default)
A standby checks the leader's `/health` every 15 seconds. After 3 misses in a row the leader counts as down and the standbys serve the apps again until it answers. Switch it off on the page only if you want the apps to get errors rather than be served by a standby.

## Knowing which server it is
A request is for the leader when its `X-Forwarded-Host` / `Host` matches the leader's address, or when this process's `SELF_URL` / `RENDER_EXTERNAL_URL` does. Render sets `RENDER_EXTERNAL_URL` itself; on the Oracle VM set `SELF_URL=https://api.130-210-11-74.sslip.io` so it is recognised under any address.

## Reading it
`GET /leader` (public, any server): `{ leader, failOpen, setAt, setBy, leaderDown, role }`.
