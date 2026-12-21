# Chatwoot integration

GymSmart mirrors member WhatsApp conversations into Chatwoot so staff can see the full history in one place.
Each gym connects its **own** Chatwoot account. Credentials are encrypted at rest (AES-256-GCM) and are never
returned to the browser after saving.

## What the integration does

| Flow | Direction | How |
| --- | --- | --- |
| Member contact sync | GymSmart → Chatwoot | `POST /api/integrations/chatwoot/members/:memberId/sync` (owner, or staff with `members` permission). Creates or updates one Chatwoot contact per member, identified as `gymsmart:<gymId>:<memberId>`. Safe to retry: no duplicates. |
| Approved renewal messages | GymSmart → Chatwoot | When a renewal message is `sent`/`delivered` by WAHA, a durable job adds it to the member's conversation as a **private note**. It is a record only, so nothing is sent to the customer twice. |
| Inbound WhatsApp messages | WAHA → GymSmart → Chatwoot | Messages received on the gym's WAHA session are matched to a member (within that gym only) and posted to Chatwoot as `incoming` messages. |
| Chatwoot message events | Chatwoot → GymSmart | Signed `message_created` webhooks are stored as conversation history and shown on the member profile. |

**Replies to WhatsApp:** when staff post a normal (non-private) reply in a member's conversation, GymSmart sends it to the member on WhatsApp through WAHA, exactly once even if Chatwoot repeats the webhook. Private notes stay internal. Bot messages and GymSmart's own posts (tagged `source_id` `gymsmart-…` / `content_attributes.gymsmart_ai`) are never re-sent. A failed send is not retried automatically, because a timeout may still have delivered it; instead GymSmart adds a private note saying the member did not receive the reply.

**AI auto-reply (optional, off by default):** an owner can enable it under Settings → WhatsApp replies. When a member's WhatsApp message reaches Chatwoot, Gemini drafts a short reply. It sees only the gym's public details, active plans, that member's own membership, and the recent conversation. It waits until the member has been quiet for 20 seconds and answers quick back-to-back messages in one reply. GymSmart sends the reply to WhatsApp and posts it in the conversation. Payments, refunds, freezes, complaints, injuries, and anything it cannot answer are handed to staff with a private note. It is only for gym questions; it politely declines unrelated topics.

**Separate AI agent (optional):** create a Chatwoot agent named e.g. "GymSmart AI", add it to the WhatsApp inbox, and paste its access token (Profile settings → Access token) into Settings → Chatwoot connection → **AI agent API token**. AI replies and AI handoff notes then appear under that agent's name, while everything else uses the main token.

**Who answers (Chatwoot assignee):**
- **Assigned to the AI agent:** the AI replies, even if staff replied earlier.
- **Assigned to a person:** the AI stays silent.
- **Unassigned:** the AI replies, unless staff already replied manually in that conversation.

If a person replies while the conversation is assigned to the AI agent, GymSmart reassigns it to that person. To hand a conversation back, assign it to the AI agent, or click **Resolve**: the member's next message opens a new conversation.

It also never answers:
- messages older than 10 minutes (for example, ones replayed after an outage)
- more than 30 times per member in an hour (staff get a private note)
- archived members
- when Gemini is unavailable (nothing is sent)

The Chatwoot webhook must include the **Message created** event for both features.

## Requirements

- A Chatwoot instance (Chatwoot Cloud or self-hosted) recent enough to **sign webhooks**. It must send
  `X-Chatwoot-Signature` and `X-Chatwoot-Timestamp` headers. Older versions that send unsigned webhooks are rejected with `401`.
- The GymSmart API must be reachable from Chatwoot over HTTPS in production (for example
  `https://api.your-domain.com/api/integrations/chatwoot/webhook`).
- One dedicated Chatwoot **account** per gym. An account can be linked to only one GymSmart gym.

## Step 1: Server encryption key (once per deployment)

Generate a 32-byte key and set it in the **server** environment only (never in `client/.env`):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

```env
CHATWOOT_CREDENTIAL_ENCRYPTION_KEY=<64 hex characters>
```

Back this key up securely. If it is lost or changed, the stored Chatwoot credentials can no longer be decrypted, and each
gym owner must re-enter their API token and webhook secret.

## Step 2: Collect the four values in Chatwoot

| GymSmart field | Where to find it in Chatwoot |
| --- | --- |
| **Chatwoot URL** | The base URL you sign in at, for example `https://app.chatwoot.com` or `https://chat.your-domain.com`. Origin only: no path, query or credentials. |
| **Account ID** | The number in the dashboard URL: `/app/accounts/<ACCOUNT_ID>/...` |
| **Inbox ID** | Create an inbox of type **API** (Settings → Inboxes → Add Inbox → API). Leave its webhook URL empty. The ID is the number in the inbox settings URL: `/settings/inboxes/<INBOX_ID>`. An API inbox is required because GymSmart posts inbound WhatsApp messages as `incoming` messages, which Chatwoot only allows on API inboxes. |
| **API token** | Profile → Profile Settings → **Access Token**. Use a dedicated agent or administrator user for the integration so the token can be rotated independently. |

## Step 3: Create the Chatwoot webhook

1. In Chatwoot: **Settings → Integrations → Webhooks → Add new webhook**.
2. URL: `https://<your-gymsmart-api-host>/api/integrations/chatwoot/webhook`
3. Subscribe to **Message created** only.
4. Save, then open the webhook again and **copy its secret**. Chatwoot generates this secret (usually 24 characters).
   You cannot choose it. GymSmart accepts secrets of 24 to 4096 characters.

Chatwoot then signs every delivery as `X-Chatwoot-Signature: sha256=HMAC_SHA256(secret, "<timestamp>.<raw body>")`,
with `X-Chatwoot-Timestamp` and `X-Chatwoot-Delivery`. GymSmart verifies all of the following:

- The signature, compared in constant time against the exact raw request body.
- The timestamp, within ±300 s (`CHATWOOT_WEBHOOK_MAX_SKEW_SECONDS`).
- That the account and inbox IDs match the gym that owns the secret.
- The delivery ID: duplicate deliveries are acknowledged without being stored twice.
- The tenant: an event is linked to a member only through a contact GymSmart itself synchronized.
  Gym or member IDs supplied inside the webhook are never trusted.

## Step 4: Save the connection in GymSmart

Sign in as the gym **owner** → **Settings → Chatwoot connection**, then enter the URL, account ID, inbox ID, API token and
webhook secret. After saving, only `configured: true` flags are returned. The token and secret are never shown again.
Leave the token or secret blank on later edits to keep the stored value.

## Step 5: Verify

1. Open a member with a valid Pakistani mobile number → **Sync contact to Chatwoot**. A contact appears in Chatwoot.
2. Approve a renewal message and let it send via WAHA (see [WAHA.md](./WAHA.md)). A private note appears in that
   member's Chatwoot conversation within about 15 seconds.
3. From the dedicated **test** phone, send a WhatsApp message to the gym's WAHA number. It appears in Chatwoot as an
   incoming message and in the member's conversation history in GymSmart.

## Reliability

- Outbound and inbound sync run through durable MongoDB jobs processed every 15 seconds.
- Timeouts, network errors, HTTP 408/429 and 5xx responses are retried with exponential backoff
  (`CHATWOOT_RETRY_BASE_DELAY_MS`, capped at `CHATWOOT_RETRY_MAX_DELAY_MS`, at most `CHATWOOT_MAX_ATTEMPTS`).
- Permanent errors (for example 401 for a bad token, or 404 for a wrong inbox) are kept for review. A user with `renewals`
  permission can retry via `POST /api/integrations/chatwoot/outbox/:outboxId/retry`.
- API tokens, phone numbers and message bodies are never written to logs.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY` | *(required)* | 64 hex characters; encrypts per-gym credentials |
| `CHATWOOT_HTTP_TIMEOUT_MS` | 8000 | Per-request timeout to the Chatwoot API |
| `CHATWOOT_MAX_ATTEMPTS` | 5 | Automatic retry limit per job |
| `CHATWOOT_RETRY_BASE_DELAY_MS` | 30000 | First retry delay (doubles each attempt) |
| `CHATWOOT_RETRY_MAX_DELAY_MS` | 3600000 | Maximum retry delay |
| `CHATWOOT_WEBHOOK_MAX_SKEW_SECONDS` | 300 | Allowed webhook timestamp drift |

The older shared variables (`CHATWOOT_BASE_URL`, `CHATWOOT_API_TOKEN`, `CHATWOOT_ACCOUNT_ID`, `CHATWOOT_INBOX_ID`,
`CHATWOOT_WEBHOOK_SECRET`) are no longer used.

Local development: plain `http://localhost` Chatwoot URLs are allowed only when `NODE_ENV` is not `production`. If
Chatwoot runs in Docker and GymSmart runs on the host, set the webhook URL to
`http://host.docker.internal:5000/api/integrations/chatwoot/webhook` **and** add
`SAFE_FETCH_ALLOW_PRIVATE_NETWORK=true` to Chatwoot's own `.env`, then recreate its `rails` and `sidekiq` containers.
Chatwoot blocks webhooks to private addresses by default (sidekiq logs
`Invalid webhook URL ... has no public ip addresses`). Use this setting only on a local, non-public Chatwoot.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Saving settings returns "Chatwoot credential encryption key is not configured" | `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY` missing or not 64 hex characters; restart the server after setting it |
| Webhook deliveries get `401 Invalid Chatwoot webhook authentication headers` | Chatwoot version does not sign webhooks, or the webhook has no secret |
| `401 Invalid Chatwoot webhook signature` | Secret in GymSmart does not match the webhook's secret. Copy it again; if you reset the secret in Chatwoot, re-enter it |
| `401 Chatwoot webhook timestamp expired` | Server clocks differ by more than 5 minutes; enable NTP |
| Chatwoot sidekiq log: `Invalid webhook URL ... has no public ip addresses` | Webhook targets a private host; for local Docker set `SAFE_FETCH_ALLOW_PRIVATE_NETWORK=true` in Chatwoot (see above) |
| `400 Invalid Chatwoot message event` | Webhook is for a different inbox than the one configured in GymSmart |
| Contact sync fails with `chatwoot_http_401` | API token invalid or revoked |
| Incoming messages never appear | Inbox is not an **API** inbox, member phone does not match the WhatsApp number, or the WAHA webhook is not configured |

## Verification status

- Automated (mocked Chatwoot API): contact create/update idempotency, credential encryption and owner-only access, private
  notes, retries and backoff, webhook signature, timestamp and duplicate protection, and tenant isolation.
- The webhook signature format was checked against Chatwoot's source (`lib/webhooks/trigger.rb`, `WebhookSecretable`).
  A test signs a payload exactly as Chatwoot does, using a 24-character generated secret.
- **Not yet verified against a live Chatwoot instance.** This needs real account credentials.
