# GymSmart AI API

Base URL: `http://localhost:5000/api`

Authenticate with `Authorization: Bearer <JWT>` except for register, login, and health.

Gym identity is taken from the JWT (`user.gym`). Clients must never send a gym ID for authorization.

## Auth

| Method | Path | Access | Body |
| --- | --- | --- | --- |
| POST | `/auth/register` | Public | `gymName`, `ownerName`, `email`, `password`, optional `phone`, `city`, `address` |
| POST | `/auth/login` | Public | `email`, `password` |
| GET | `/auth/me` | Auth | — |

## Dashboard

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/dashboard` | Live aggregates. Revenue hidden without payments/reports (unless owner). `trainerStats` is `null` without the trainers permission. |

## Members

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/members` | Query: `q`, `status`, `planId`, `page`, `limit` |
| POST | `/members` | Creates member + optional first membership/payment; optional `portalPassword` (8+ chars) enables portal login |
| GET | `/members/:id` | Profile + histories |
| PATCH | `/members/:id` | Profile fields |
| POST | `/members/:id/archive` | Soft hide |
| DELETE | `/members/:id` | Deletes the member and related records; refused when the member has payments (void or archive instead) |
| POST | `/members/:id/renew` | New membership; previous kept. A renewal before expiry is queued (`scheduled`) so no days are lost |
| POST | `/members/:id/freeze` | `{ startDate, endDate, reason }` — freezes the active membership and extends its end date (`renewals` permission) |
| POST | `/members/:id/memberships/:membershipId/freezes/:freezeId/end` | Ends a freeze early |
| POST | `/members/:id/memberships/:membershipId/cancel` | `{ reason }` — cancels a membership; the record is kept |

Membership statuses: `pending_payment`, `scheduled`, `active`, `expired`, `cancelled`. A membership activates once paid
(or complimentary, on credit, zero-priced, or partly paid when the gym allows partial activation). Discounts,
complimentary and on-credit memberships require the owner and a reason.

## Plans

GET `/plans`, POST `/plans`, PATCH `/plans/:id`

## Attendance

POST `/attendance/check-in` `{ memberId }` or `{ qrCode: "GYMSMART:<memberCode>" }` — rejects duplicate `dateKey` and members without an active membership; `{ override: true, overrideReason }` lets permitted staff check in anyway  
POST `/attendance/:id/check-out`  
GET `/attendance?date=YYYY-MM-DD&q=`  
GET `/attendance/stats`

## Payments

GET `/payments?status=&q=&page=`  
POST `/payments`  
GET `/payments/outstanding`  
GET `/payments/monthly-report`  
POST `/payments/:id/void` `{ reason }` (owner) — keeps the record, excluded from totals  
POST `/payments/:id/refund` `{ reason, refundMethod? }` (owner) — keeps the record, excluded from totals

Each payment gets a receipt number (`RCP-000001`). Amounts are stored in integer minor units.

## Renewals

GET `/renewals` — deterministic expiry buckets + pending member portal renewal requests  
POST `/renewals/generate` `{ memberId, language: "en" | "roman_urdu", type: "renewal" | "payment" }`  
POST `/renewals/follow-ups/:id/approve` `{ editedMessage? }`  
POST `/renewals/follow-ups/:id/reject`  
PATCH `/renewals/follow-ups/:id` `{ editedMessage, status, outcome }`  
POST `/renewals/requests/:id/approve` `{ amountPaid?, method?, startDate?, reviewNotes? }`  
POST `/renewals/requests/:id/reject` `{ reviewNotes? }`  
POST `/renewals/outbox/:id/cancel` `{ reason }` — only messages that were never handed to a provider  
POST `/renewals/run-expiry-check` — runs the daily expiry check now (drafts and notifications only; nothing is sent)

Renewal dashboard expiry candidates and new draft generation exclude archived members. Archiving a member cancels unsent draft/queued follow-ups.

## Public Storefront (no auth)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/public/gyms` | List published gym storefronts |
| GET | `/public/gyms/:slug` | Public gym details, facilities, services, active plans and approved trainers (name, photo, specialization, qualifications, experience, bio; never phone or email) |
| POST | `/public/gyms/:slug/inquiries` | Submit a visitor inquiry (rate-limited): `name`, `email` and `message` required, `phone` and `interestedPlan` optional |
| GET | `/public/gallery/:id` | Gallery photo bytes (only while the gym's public page is enabled); `gallery[].url` in the gym response points here |

Workspace inquiry management (`members` permission): `GET /inquiries`, `PATCH /inquiries/:id`.

The visitor gets an automatic answer as soon as the inquiry is saved: written by Gemini from the gym's
public facts (a fixed template when AI is unavailable), sent by email straight away and on WhatsApp by
the gym computer. `GET /inquiries/:id/messages` returns the conversation (automatic answer, staff
replies, and a WhatsApp lead's chat); `POST /inquiries/:id/reply` with `message` and optional
`channels` (`["email","whatsapp"]`) sends a staff reply and marks a new inquiry as contacted.

WhatsApp leads: a non-member who messages the gym's WhatsApp is saved as an inquiry with
`source: "whatsapp"`, alerts the owner, reaches Chatwoot as its own conversation and gets the AI
auto-reply. Converting the inquiry (or adding a member with the same phone) moves the chat to the member.

Member notifications: adding a member (`POST /members`, `POST /inquiries/:id/convert`) sends a welcome
message; `POST /payments` sends a receipt; `POST /members/:id/renew` sends a renewal confirmation;
approving or rejecting a portal renewal request tells the member. Send `notifyMember: false` (or
`sendWelcome: false`) to skip. `GET /members/:id/messages` lists what was sent and its status.

## Member Portal (`role === "member"` JWT)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/portal/login` | Member sign-in (`gymSlug`, `identifier`, `password`) |
| GET | `/portal/me` | Profile, current membership, expiry alert, balances, attendance, payments, renewal requests, and `training` (trainer public profile, upcoming and recent sessions; no staff notes) |
| PATCH | `/portal/profile` | Update permitted personal fields (`phone`, `email`, `emergencyContact`, `photoUrl`) |
| POST | `/portal/password` | Change portal password |
| GET | `/portal/plans` | Active plans for member's gym |
| GET | `/portal/attendance` | Member's own attendance history |
| GET | `/portal/payments` | Member's own payment receipts & balances (read-only) |
| GET | `/portal/renewals` | Member's renewal requests & membership history |
| POST | `/portal/renewals` | Submit a renewal request |
| DELETE | `/portal/renewals/:id` | Cancel a pending renewal request |

Owner/staff portal provisioning (`members` permission): `POST /members/:id/portal-access`.

## POS & Inventory (`pos` permission)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/pos/products` | List products (`category`, `q`, `includeInactive`) |
| POST | `/pos/products` | Create product |
| PATCH | `/pos/products/:id` | Update product or adjust stock (`stockDelta` / `stockQty`) |
| DELETE | `/pos/products/:id` | Delete product (or soft-deactivate if used in sales) |
| GET | `/pos/sales` | List sales + daily/monthly totals |
| POST | `/pos/sales` | Record idempotent POS sale with atomic stock decrement |
| GET | `/pos/sales/:id` | Get printable sale receipt |

## n8n and WhatsApp delivery

These server-to-server endpoints use `N8N_WEBHOOK_SECRET` HMAC authentication instead of a browser JWT:

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/integrations/n8n/dispatch` | Verify an acknowledged, approved outbox event; GymSmart resolves the tenant-scoped member number and sends through WAHA |
| POST | `/integrations/n8n/callback` | Apply a signed, replay-protected provider status callback |
| POST | `/integrations/waha/webhook` | WAHA `X-WAHA-Webhook-Secret` | Process inbound WhatsApp messages and `message.ack` delivery updates idempotently |
| GET | `/integrations/messages` | `renewals` permission | Paginated outbound WhatsApp statuses & inbound messages for this gym |
| GET | `/integrations/renewal-outbox/attention?page=1&limit=20` | `renewals` permission | inspect stale/ambiguous WAHA sends and n8n dead-letter events |
| POST | `/integrations/renewal-outbox/:outboxId/reconcile` | `renewals` permission; body: `{ "action": "confirmed_sent" \| "confirmed_failed" \| "manual_review", "providerMessageId": "optional", "note": "optional" }` |
| POST | `/integrations/n8n/outbox/:outboxId/retry` | `renewals` permission; retry a queued dead-letter event using its original event ID |

Both require `X-GymSmart-Timestamp` (current Unix seconds), `X-GymSmart-Event-Id`, and `X-GymSmart-Signature`. The signature is `sha256=` plus lowercase hex HMAC-SHA256 of `timestamp.eventId.rawBody`, using the exact UTF-8 request body and server-side shared secret. See [WAHA setup](./WAHA.md) for payloads, local Docker setup, retries, and callback correlation.

WAHA sends that remain `sending` beyond `WAHA_STALE_SEND_MS` are moved to `manual_review`; the threshold is never less than twice `WAHA_HTTP_TIMEOUT_MS`. They are not resent automatically. Operators can review and reconcile them from the Renewals page; each action is stored in the outbox audit history. Confirmed failures have no automatic retry schedule.

`N8N_MAX_ATTEMPTS` bounds automatic event-delivery attempts; `N8N_MAX_MANUAL_RETRIES` bounds operator retries. Permanent HTTP/configuration failures and exhausted transient retries enter `dead_letter`; an authorized operator can inspect and retry only while the renewal outbox remains queued. Manual retry preserves the event ID and records the operator action. n8n must deduplicate event IDs. These controls reduce duplicates but do not provide exactly-once delivery from WAHA.

The recovery worker runs every `RENEWAL_RECOVERY_INTERVAL_MS` (default 30 seconds). It idempotently repairs approved follow-ups missing their outbox, FollowUp/outbox status mismatches, and sent/delivered outboxes missing Chatwoot sync jobs. These operations are deliberately recoverable rather than wrapped in multi-document transactions, because external provider sends cannot participate in MongoDB transactions.

## Chatwoot

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| POST | `/integrations/chatwoot/members/:memberId/sync` | `members` permission | Create or update the tenant-scoped Chatwoot contact |
| GET | `/integrations/chatwoot/members/:memberId/messages?page=1&limit=20` | `members` permission | Read locally synchronized messages for that gym member |
| POST | `/integrations/chatwoot/outbox/:outboxId/retry` | `renewals` permission | Retry a failed Chatwoot sync for an already sent, approved renewal |
| POST | `/integrations/chatwoot/webhook` | Chatwoot HMAC | Process signed `message_created` events for mapped contacts |

Chatwoot API credentials stay on the backend. Successfully sent renewal messages are synchronized through a durable retry queue as private Chatwoot notes, so Chatwoot does not send the WhatsApp message a second time. Webhook tenant association comes only from the local contact mapping; external gym identifiers are ignored. See [Chatwoot setup](./CHATWOOT.md) for configuration and payload/security details.

## Finance, reports and exports

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/reports/finance` | `reports` | Query `from`, `to` (`YYYY-MM-DD`, Pakistan dates; default: this month). Membership income, POS sales, refunds, expenses, outstanding balances and profit |
| GET | `/exports/members.csv` | `members` | CSV download |
| GET | `/exports/payments.csv` | `payments` | Query `from`, `to` |
| GET | `/exports/attendance.csv` | `attendance` | Query `from`, `to` |
| GET | `/exports/finance.csv` | `reports` | Query `from`, `to` |
| GET | `/expenses` | `payments` | Query `from`, `to` |
| POST | `/expenses` | `payments` | `{ category, amountPkr, spentAt?, description?, method? }` |
| POST | `/expenses/:id/void` | owner | `{ reason }` |

CSV cells that start with `=`, `+`, `-` or `@` are escaped so spreadsheets do not run them as formulas.

## Notifications

GET `/notifications`  
POST `/notifications/read-all`  
POST `/notifications/:id/read`

## Leads

POST `/inquiries/:id/convert` (`members` permission) — creates a member from a public-page inquiry; body fields
override the inquiry's name, phone and email, and `planId` adds a first membership.

## AI

POST `/ai/chat` `{ message, conversationId? }` — tool-constrained  
GET `/ai/conversations`  
GET `/ai/conversations/:id`  
DELETE `/ai/conversations/:id` — deletes one of your chats  
DELETE `/ai/conversations` — deletes all of your chats  
GET `/ai/insights`  
GET `/ai/tools`

## Trainers (`trainers` permission)

Trainers belong to one gym and have no login. Every ID is checked against the caller's gym (another gym's records
return 404). Dates are `YYYY-MM-DD` and times `HH:MM`, both in Pakistan time.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/trainers?q&status=current\|active\|inactive\|archived\|all&specialization` | List with assigned-member count, today's sessions and today's attendance |
| POST | `/trainers` | Create: `name`, `phone` required; `email`, `photoUrl` (http/https), `specialization`, `qualifications`, `experienceYears`, `joiningDate`, `status`, `showOnPublicPage`, `bio`, `availability: [{ day 0-6, start, end }]` |
| GET | `/trainers/:id` | Profile, assigned members, assignment history, session counts, upcoming and past sessions, today's attendance |
| PATCH | `/trainers/:id` | Partial update (not for archived trainers) |
| POST | `/trainers/:id/archive` | Refused (409) while upcoming sessions exist; ends active assignments and hides from the public page |
| POST | `/trainers/:id/restore` | Restores as inactive |
| POST | `/trainers/:id/check-in`, `/trainers/:id/check-out` | Today's trainer attendance (one record per day; active trainers only) |
| GET | `/trainers/:id/attendance?month=YYYY-MM` | Records and summary for a month |
| GET | `/trainer-attendance?date=` | Every trainer's record for a day |
| GET | `/trainer-attendance/monthly?month=` | Monthly summary per trainer |
| GET | `/trainers/report?from&to` | Per-trainer sessions by status, training minutes, completion rate, attendance, assigned members |
| GET | `/trainers/member-options?q` | Member picker: name, code and status only |
| GET | `/members/:id/trainer` | Current trainer, history and sessions (`members` **or** `trainers` permission) |
| POST | `/members/:id/trainer` | Assign or reassign `{ trainerId, notes }`; one current trainer per member |
| DELETE | `/members/:id/trainer` | Remove the current trainer (kept in history) |
| GET | `/training-sessions?from&to&trainerId&memberId&status` | Range of up to 62 days, or the latest 100 for a trainer or member |
| POST | `/training-sessions` | Book `{ trainerId, memberId, date, time, durationMinutes 15-240, notes }`: future only, inside working hours if set, no overlap for the trainer or the member (409) |
| POST | `/training-sessions/:id/reschedule` | `{ date, time, durationMinutes }` with the same checks; the old time is kept |
| POST | `/training-sessions/:id/complete`, `/missed` | Only scheduled sessions that have started; records who and when; optional `notes` |
| POST | `/training-sessions/:id/cancel` | `{ reason }` required; records who and when |
| PATCH | `/training-sessions/:id/notes` | Edit notes on any session |

Archiving a member ends their trainer assignment and cancels their future sessions; deleting a member removes their
training records. The AI assistant answers trainer and session questions only for users with the trainers permission.

## Gallery (owner)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/settings/gallery` | Photos in display order, with `max` (12) |
| POST | `/settings/gallery` | `{ image: "data:image/jpeg;base64,…", caption }`; JPEG, PNG or WebP checked from the bytes, at most 1 MB |
| GET | `/settings/gallery/:id/image` | The owner's copy for previews, also while the public page is off |
| PATCH | `/settings/gallery/:id` | `{ caption }` (120 characters) |
| POST | `/settings/gallery/reorder` | `{ ids }` listing every photo in the new order; the first is the page's header photo |
| DELETE | `/settings/gallery/:id` | Remove a photo |

## Staff (owner)

GET/POST `/staff`, PATCH `/staff/:id`, GET `/staff/activity`

## Settings

PATCH `/settings/gym` (owner). Also takes `inquiryAlertWhatsapp` (a Pakistani mobile number, or `''` to turn WhatsApp
inquiry alerts off) `inquiryAlertEmail` (`''` = off), and `notificationPrefs.inquiryAlerts` (bell entry for each new inquiry).  
GET `/settings/inquiry-alerts` (owner): `{ emailConfigured }`, whether the server has SMTP settings.  
PATCH `/settings/profile`  
POST `/settings/password`
