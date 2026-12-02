# SMS service

Every SMS goes through Stashr. The websites hand their messages to Stashr, and the phones running the **SMS Service** app
(`sms-gateway-app/` in the ggnHome repo) fetch them from Stashr and send them from their SIM. Nothing else talks to the phones.

```
ggnHome / Shine One ──POST /api/sms-relay/send──▶ Stashr ◀──GET /api/sms-gateway/next?wait=25── SMS Service phone
We Three leads ◀── Stashr asks We Three for the next lead on the phone's behalf ──┘
```

Code: `server/router/smsGateway.js` (the two doors), `server/utils/smsGateway.js` (the queue and rules),
`server/models/smsMessage.js`, `server/models/smsPhone.js`, tests in `server/tests/smsGateway.test.js`.
The management console (`server/router/sms.js`: limits, sending times, sheets) is unchanged.

## Environment (Stashr server)

| Name | What |
|---|---|
| `SMS_KEY` | The one key the phones carry (it is built into the APK from the `SMS_KEY` GitHub secret). Same value as before. |
| `SMS_RELAY_KEYS` | `ggnhome=<random>,shine=<random>`: one key per website. Each website keeps only its own. Unset = the relay refuses everyone. |
| `WETHREE_SMS_URL` | Optional. The We Three server for the lead campaign. Default: the "wethree" list in Server URLs. `off` = website messages only. |

Make a key with `openssl rand -hex 32`. No commas or spaces in a key.

## For a website: sending an SMS

All requests carry `Authorization: Bearer <that website's key>`.

### `POST /api/sms-relay/send`

```json
{ "phoneNumber": "9876543210", "message": "Your code is 4321", "mode": "sms", "ttlSec": 240, "ref": "otp-123" }
```

| field | |
|---|---|
| `phoneNumber` | required, an Indian mobile (10 digits; `+91`, `91`, `0` prefixes are fine) |
| `message` | required, up to 600 characters |
| `mode` | `"sms"` (default): the phone sends it. `"display"`: the phone only shows it as a notification (OTP preview) |
| `ttlSec` | 30 to 900, default 240: if no phone sends it in this time it is dropped |
| `ref` | optional text of yours (up to 64 characters) |

Answers `202 { "id", "status": "queued", "expiresAt" }`. `400` bad input, `401` bad key, `429` over 120 a minute.

### `GET /api/sms-relay/:id`

`{ id, status, delivery, error, sentAt, createdAt }`. `status`: `pending`, `sending`, `sent`, `failed`, `expired`. `delivery`: `delivered` or
`undelivered` once the carrier reports. A website can read only its own messages.

### `GET /api/sms-relay/health`

`{ phones, pending }`: how many phones for this website were seen in the last 15 minutes, and how many of its messages wait.

```js
await fetch(`${process.env.STASHR_SMS_URL}/api/sms-relay/send`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.STASHR_SMS_KEY}` },
  body: JSON.stringify({ phoneNumber, message, ttlSec: 240 }),
});
```

## For a phone

`Authorization: Bearer <SMS_KEY>` and `X-Device-Id`.

* `GET /api/sms-gateway/next?wait=25`: the next message, held open up to 25 seconds until one arrives (204 when none). Website messages
  first, then the next We Three lead.
* `GET /api/sms-gateway/status`: `{ work, relayPending, window, pending, ... }`. `work` says whether the phone should stay awake.
* `POST /api/sms-gateway/:id/result` `{ status: "sent" | "failed", error? }` and `POST /api/sms-gateway/:id/delivery`
  `{ status: "delivered" | "undelivered" }`. Ids starting with `w3:` are We Three leads: Stashr passes the report on to We Three.

## Behaviour

* Website messages are urgent: they go out at any hour and ignore sending windows, limits, Pause and the random gap (those belong
  to the We Three lead campaign, which keeps its own queue and rules on We Three because the leads live there).
* A message that fails on one phone is offered again (up to 3 tries in all) while it is within `ttlSec`. The text is erased as soon as
  it is sent or given up.
* A phone's `role` (`ggnhome`, `shine`, `both`; default `both`) decides which website's messages it may send.
* When no phone has been seen for a while, `GET /api/sms-relay/health` shows `phones: 0`.
