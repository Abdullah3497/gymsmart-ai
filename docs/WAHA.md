# WAHA WhatsApp setup

GymSmart keeps WAHA credentials on the server. n8n only orchestrates the signed event and dispatch request; it never receives the WAHA API key or calls WAHA directly.

## Local WAHA with Docker

Install Docker Desktop, then run these PowerShell commands from a directory outside the project:

```powershell
docker pull devlikeapro/waha
New-Item -ItemType Directory -Force C:\gymsmart-waha | Out-Null
Set-Location C:\gymsmart-waha
docker run --rm -v "${PWD}:/app/env" devlikeapro/waha init-waha /app/env
docker volume create gymsmart-waha-sessions
docker run -d --name gymsmart-waha --env-file .env --mount type=volume,source=gymsmart-waha-sessions,target=/app/.sessions -p 127.0.0.1:3000:3000 devlikeapro/waha
```

The initialization command creates WAHA's private `.env` outside this repository. Do not commit or share it. The API key and dashboard credentials are generated locally; do not paste them into source files, n8n, browser code, or support logs.

1. Open `http://localhost:3000/dashboard` and use the generated dashboard credentials.
2. For each GymSmart gym, create/start a separate WAHA session named `gymsmart-<gym ObjectId>` and scan that gym's WhatsApp account QR code.
3. Confirm each session shows `WORKING`. Do not reuse a session between gyms.
4. Configure GymSmart's **server environment** from the variable names in `server/.env.example`:
   - `WAHA_API_URL=http://127.0.0.1:3000` when the GymSmart server runs on the same host.
   - `WAHA_API_KEY` from the generated WAHA API key.
   - `WAHA_WEBHOOK_SECRET` as a high-entropy secret.
   - `WAHA_SESSION` and `WAHA_SESSION_GYM_ID`: leave `WAHA_SESSION_GYM_ID` empty for multi-gym mode (WAHA Plus). Set both for single-gym mode (WAHA Core); see below.
5. Restart the GymSmart backend after changing deployment environment variables.

If GymSmart runs in a container, `127.0.0.1` points to that container, not the WAHA container. Put both services on a private Docker network and configure `WAHA_API_URL` with WAHA's private service name. Do not expose WAHA's API port publicly. Production deployments should use HTTPS or a protected private network and a pinned, supported WAHA image version.

Creating a session does not send a message. The automated test suite uses only local mocked WAHA responses. Do not test sending to a real contact during development. Any later live test must use a separate test number and explicit owner approval.

## Single-gym mode (WAHA Core)

WAHA Core (the free tier) supports only one session, named `default`, so it cannot run a `gymsmart-<gym ObjectId>` session per gym. To use WAHA Core with one gym, set:

```text
WAHA_SESSION=default
WAHA_SESSION_GYM_ID=<that gym's ObjectId>
```

Then:
- Only that gym sends through the `default` session. Sends from every other gym fail with `503 WhatsApp (WAHA) is not configured for this gym`.
- Inbound webhooks must come from the `default` session and are mapped to that gym.
- An invalid `WAHA_SESSION_GYM_ID` (not a 24-character hex ID) is rejected with 503 instead of guessing a gym.

Leave `WAHA_SESSION_GYM_ID` empty to use the per-gym multi-session mode, which needs WAHA Plus.

The WhatsApp account paired with WAHA is the **sender**. A member whose phone number is that same account sees GymSmart's messages only in their own "Message yourself" chat, with no notification. For a real delivery test, pair WAHA with the gym's number and send to a different test number.

## n8n workflow (signed dispatch)

Import [`docs/n8n/gymsmart-renewals-signed-dispatch.json`](./n8n/gymsmart-renewals-signed-dispatch.json) into n8n. It has three steps:

1. **GymSmart renewal event**: a webhook on `POST /webhook/gym-renewals`, the URL GymSmart's `N8N_WEBHOOK_URL` points to. It answers 200 on receipt.
2. **Verify and sign dispatch**: checks GymSmart's `x-gymsmart-signature` (HMAC-SHA256 over `timestamp.eventId.` + body, 5-minute window). Forged, expired or tampered events stop here. It then signs a dispatch request containing only `eventId`, `gymId`, `outboxId` and a numeric `timestamp`.
3. **Dispatch to GymSmart**: `POST /api/integrations/n8n/dispatch`. GymSmart re-checks the signature, confirms the message was approved, sends it through WAHA and records the result. The node retries up to 4 times, 5 seconds apart, because GymSmart answers 409 until it has recorded n8n's acknowledgement. Repeated dispatches are safe: GymSmart replies "duplicate" and never sends twice.

Setup:
- Set `SECRET` in the Code node to GymSmart's `N8N_WEBHOOK_SECRET`.
- Change the dispatch URL if GymSmart is not reachable at `host.docker.internal:5000` from the n8n container.
- Deactivate any other workflow on the `gym-renewals` path.
- The n8n container needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto`.

n8n stores no WAHA URL or API key, and needs no callback step. Delivery ticks arrive from WAHA's `message.ack` webhook. Do not use n8n's "Retry execution" to resend a message. GymSmart's own outbox retries are the supported path.

## Inbound webhook setup

For every gym session, add a WAHA webhook pointing to `https://<gymsmart-host>/api/integrations/waha/webhook` and subscribe to the `message` event. Add this custom HTTP header to the webhook:

```text
X-WAHA-Webhook-Secret: <the WAHA_WEBHOOK_SECRET value>
```

WAHA's `session` value must be exactly `gymsmart-<gym ObjectId>` (or, in single-gym mode, exactly `WAHA_SESSION`). GymSmart rejects unknown sessions, verifies the secret using a constant-time comparison, ignores messages sent by the gym itself and unsupported/group messages, then resolves the sender only among members of that session's gym. Senders that WhatsApp identifies by a privacy linked ID (`<digits>@lid`) are resolved to their phone number with WAHA's `GET /api/<session>/lids/<lid>`; if WAHA has no mapping the message is ignored, and if the lookup fails GymSmart answers 503 so WAHA retries. Ambiguous or unmatched phone numbers are ignored. Text messages are durably queued for the matching gym's dedicated Chatwoot account; the webhook does not send a WhatsApp reply. Media without text captions is not synchronized.

Keep the WAHA API on a private network. The webhook secret is shared by the GymSmart WAHA webhook receiver; anyone who can read the WAHA webhook configuration can forge inbound events, so restrict WAHA dashboard and host access.

## n8n orchestration and signing

The existing GymSmart-to-n8n event is delivered only for an approved outbox record. It contains `eventId`, `gymId`, `outboxId`, `memberRef`, `approvedMessage`, and an event timestamp. n8n should:

1. Verify the incoming GymSmart HMAC using the shared `N8N_WEBHOOK_SECRET` in n8n's server-side secret storage. Do not copy any WAHA value into n8n.
2. Call `POST https://<gymsmart-host>/api/integrations/n8n/dispatch` with this JSON body:

   ```json
   {
     "eventId": "<eventId from the signed event>",
     "gymId": "<gymId from the signed event>",
     "outboxId": "<outboxId from the signed event>",
     "timestamp": 1796150000
   }
   ```

   `timestamp` must be the current Unix time in seconds. Sign the exact UTF-8 bytes sent as the JSON body with HMAC-SHA256:

   ```text
   HMAC_SHA256(N8N_WEBHOOK_SECRET, timestamp + "." + eventId + "." + rawBody)
   ```

   Include `X-GymSmart-Timestamp`, `X-GymSmart-Event-Id` (the same `eventId`), and `X-GymSmart-Signature` (`sha256=` followed by the lowercase hex digest). Keep the request body byte-for-byte identical to what was signed. GymSmart checks the signature, timestamp, event/outbox/gym match, approval record, and member tenant before contacting WAHA.

3. Use the dispatch response's `status` and `providerMessageId`. A repeated request for a sending/sent/delivered event is idempotent and will not issue another WAHA send. When a response reports `retryable: true`, retry the same event only after `retryAt`, with a fresh timestamp and signature. Do not retry unknown timeouts/network outcomes; the provider may already have accepted the send and GymSmart requires manual review to avoid duplicates.
4. Configure WAHA's session webhook to post `message.ack` events to an n8n webhook. In n8n, correlate WAHA's message ID with the `providerMessageId` returned by dispatch and retain the associated GymSmart event/gym/outbox identifiers. Then call GymSmart's signed `POST /api/integrations/n8n/callback` with the original `eventId`, `gymId`, `outboxId`, a unique callback event ID in the signature header, and the provider message ID:

   ```json
   {
     "eventId": "<original GymSmart eventId>",
     "gymId": "<original gymId>",
     "outboxId": "<original outboxId>",
     "providerMessageId": "<WAHA message ID>",
     "status": "delivered"
   }
   ```

   Use `sent` only after a provider send acceptance and `delivered` only when the selected WAHA engine's acknowledgement confirms recipient delivery. WAHA's accepted HTTP response means `sent`, not `delivered`. A callback may use `failed` when the provider reports delivery failure. Every callback needs a new, unique `X-GymSmart-Event-Id`, a current `X-GymSmart-Timestamp`, and a signature computed over its exact raw JSON body using the same HMAC formula. Replays and cross-gym/outbox updates are rejected.

GymSmart's `WAHA_API_KEY` is sent only from the backend to WAHA in its `X-Api-Key` header. The API URL, key, member phone, and approved message are not returned by the dispatch endpoint or written to application logs. The approved text and phone are necessarily sent to WAHA to deliver the approved message.

## Delivery and retry behavior

- GymSmart sends only when the linked follow-up has approval metadata and the immutable approved message matches the outbox content.
- Pakistani mobile numbers are normalized to the WAHA `92...@c.us` form; malformed/non-Pakistani numbers are rejected before contacting WAHA.
- A successful WAHA response stores its provider message ID and changes status to `sent`. Only a signed callback can record `delivered`.
- A WAHA `429` can be retried with exponential backoff, capped by `WAHA_MAX_SEND_ATTEMPTS`. Other provider errors and network/timeouts are not retried automatically because delivery may have happened despite an ambiguous response.
- `WAHA_STALE_SEND_MS` defaults to five minutes and is never less than twice the configured WAHA request timeout. A send still in `sending` after this threshold is moved to `manual_review`; it is never automatically resent.
- The recovery worker runs at the interval configured by `RENEWAL_RECOVERY_INTERVAL_MS` (default 30 seconds) and repairs interrupted approval/outbox state and missing Chatwoot sync jobs.
- Authorized staff with the `renewals` permission and owners can inspect ambiguous sends in the Renewals page. Confirm a send only after checking WAHA/provider records; enter the provider message ID when available. Confirming a failure records that it was not sent, while leaving it for review keeps the item blocked. Every operator action is persisted in the GymSmart outbox history.
- A confirmed failure does not automatically requeue a WhatsApp send. Unknown outcomes require manual provider review; do not retry an ambiguous send based only on a timeout.
- Set `N8N_MAX_ATTEMPTS` and `N8N_MAX_MANUAL_RETRIES` to bound automatic and operator n8n retries. Permanent authentication/configuration/validation failures and exhausted transient retries become `dead_letter`. Authorized operators can inspect them in Renewals and retry a still-queued event with its original event ID. The n8n workflow must deduplicate that ID before triggering downstream work.
- The outbox remains associated with `gymId`, `outboxId`, member, and provider message ID. Callback updates must match the gym, outbox, and original event.

These controls provide durable recovery and duplicate resistance, not exactly-once WhatsApp delivery. WAHA does not receive a provider-supported idempotency key in this integration; a process failure after provider acceptance can leave an ambiguous result for operator reconciliation.

## WAHA references

- [Official WAHA quick start](https://waha.devlike.pro/docs/overview/quick-start/)
- [Official WAHA send messages API](https://waha.devlike.pro/docs/how-to/send-messages/)
- [Official WAHA events and webhooks](https://waha.devlike.pro/docs/how-to/events/)
