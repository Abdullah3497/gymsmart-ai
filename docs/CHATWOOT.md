# Chatwoot integration

GymSmart uses Chatwoot for contact and conversation visibility. Each gym must have a dedicated Chatwoot account and inbox. Credentials are encrypted in MongoDB using a server-only encryption key; GymSmart staff interact with synchronized messages through permission-checked GymSmart APIs.

## Local Chatwoot setup

1. Install Docker Desktop and follow Chatwoot's current [self-hosted installation guide](https://www.chatwoot.com/docs/self-hosted/deployment/docker).
2. Start Chatwoot using the Docker Compose instructions from that guide, then create an account and an inbox.
3. Create a separate Chatwoot account and WhatsApp inbox for each gym. Do not assign one account to multiple gyms.
4. Create an account API token for a dedicated Chatwoot integration user with only the access needed to manage contacts and conversations.
5. Set `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY` in the GymSmart server environment to a privately generated 32-byte (64-character hex) key before saving any gym credentials. Losing this key makes the stored credentials undecryptable; changing it requires re-encrypting the stored values.
6. As the gym owner, open GymSmart **Settings → Chatwoot connection** and enter the Chatwoot URL, account ID, inbox ID, API token, and webhook signing secret. GymSmart never returns the token or webhook secret after saving. The account ID is unique across GymSmart gyms.
7. Add a Chatwoot webhook subscribed to `message_created`, targeting `https://<your-gymsmart-host>/api/integrations/chatwoot/webhook`. Configure it to send the timestamp, delivery ID, and HMAC-SHA256 signature headers expected by GymSmart, using the same per-gym webhook secret.

For local development, local HTTP is allowed only when `NODE_ENV` is not `production`; production requires HTTPS. The old global `CHATWOOT_BASE_URL`, `CHATWOOT_API_TOKEN`, `CHATWOOT_ACCOUNT_ID`, `CHATWOOT_INBOX_ID`, and `CHATWOOT_WEBHOOK_SECRET` variables are retained for migration reference but are no longer used for API calls. Do not put credentials in `client/.env`, browser requests, or n8n credentials.

## GymSmart behavior

- An owner or staff member with the existing `members` permission can call `POST /api/integrations/chatwoot/members/:memberId/sync` to create or update a contact.
- The Chatwoot contact identifier is generated from the GymSmart gym and member IDs. A tenant-scoped MongoDB mapping and a Chatwoot identifier search prevent duplicate contact creation after retries.
- When a renewal outbox message reaches `sent` or `delivered`, GymSmart creates a durable Chatwoot sync job. The worker retries transient timeouts, network failures, HTTP 408/429, and server errors with bounded backoff. Permanent errors are retained for review; a user with `renewals` permission can retry within the configured attempt limit.
- Renewal contents are added to Chatwoot as **private notes** with a stable source ID. This is only a conversation record; it does not send a second customer-facing message. WAHA remains the WhatsApp sender.
- Signed `message_created` webhooks are checked against the exact raw request body using `sha256=` plus HMAC-SHA256 of `timestamp.rawBody`. GymSmart resolves the signing secret from the dedicated account mapping, validates the timestamp, signature, delivery ID, account, and inbox, and records receipts per gym. Replayed deliveries are acknowledged without duplicate message storage.
- An incoming event is associated only through a previously synchronized local Chatwoot contact mapping. Gym/member IDs or custom attributes supplied in a webhook are never used to select the tenant. Unmapped contacts are acknowledged but ignored.
- Incoming WhatsApp text messages arrive first through the gym's unique WAHA session, are matched to a member only inside that gym, and are then retried from a durable queue into the dedicated Chatwoot inbox as `incoming` messages. Chatwoot messages do not trigger a WAHA send.
- `GET /api/integrations/chatwoot/members/:memberId/messages` returns only messages for the authenticated user's gym and requires the existing `members` permission.

The API token, contact phone numbers, and message content are not written to application logs. Phone numbers are sent to Chatwoot only as contact data when they normalize to a valid Pakistani WhatsApp number.

## Manual setup and limitations

The integration does not create Chatwoot accounts, WhatsApp inboxes, or WAHA sessions automatically. Provision one of each per gym and configure Chatwoot's webhook and WAHA's `message` webhook using [WAHA.md](./WAHA.md). The GymSmart application stores message content for conversation history and durable delivery; protect the database and backups accordingly.

All automated tests use mocked providers. A live Chatwoot/WAHA instance, real inbound WhatsApp message, delivery acknowledgements, and owner-approved outbound test using a separate number still require manual verification.
