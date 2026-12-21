# GymSmart AI: production-readiness report

Branch: `production-readiness` (based on `b1384af Initial commit`). Date: 2026-12-21. Nothing has been pushed.

## 1. Test results

| Suite | Kind | Command | Result |
| --- | --- | --- | --- |
| Backend API/unit | Automated, mocked providers, in-memory MongoDB | `cd server && npm test` | **76 / 76 pass** (55 existing + 21 new) |
| Backend under UTC host timezone | Automated | `TZ=UTC npm test` | **66 / 66 pass** (run before the last 2 tests were added) |
| Local end-to-end | Local integration: real API process, MongoDB replica set, local n8n/WAHA stand-ins | `cd server && npm run e2e` | **27 / 27 checks pass** |
| Frontend components | Automated (Vitest + Testing Library) | `cd client && npm test` | **8 / 8 pass** |
| Frontend build | Build | `cd client && npm run build` | Pass, no chunk-size warning |
| Dependency audit | `npm audit` | server (prod deps) and client | **0 vulnerabilities** (were 2 critical in each) |
| Gemini | **Live provider** | one-off script | Valid key answers (`gemini-3-flash-preview`, ~1.4 s); invalid key → `503 GEMINI_AUTH` |
| Chatwoot | **Live provider** (self-hosted CE 4.21 in Docker) | manual | Contact sync, renewal private notes, and a signed `message_created` webhook accepted (2xx) |
| WAHA / n8n | **Live, both directions**, using GymSmart's signed dispatch path (n8n holds no WAHA key) and inbound reply → Chatwoot |
| Manual browser testing | **Not performed** | | No browser automation was available in this session |

Failed tests: none.

## 2. Features verified

Verified through automated API tests and the end-to-end run, not by clicking through the UI:

- **Owner:** register and log in; create plans; add a member with a partial payment and portal access; installment payments;
  overpayment rejection; concurrent payments can't exceed the fee (inside a real MongoDB transaction); idempotent payment
  retry; attendance (manual, QR, duplicate, check-out); dashboard figures; POS stock and receipts; staff creation and
  deactivation; renewal request approval; inquiries; AI fallback when Gemini is down.
- **Staff:** members, attendance and POS allowed; payments, finance figures, staff admin, settings and renewals blocked;
  the AI assistant refuses revenue and balance questions; a deactivated account is locked out immediately.
- **Member:** portal login (wrong password rejected); sees only their own records; cannot reach workspace APIs; renewal
  request, duplicate prevention, and owner approval.
- **Public visitor:** gym listing and storefront without private fields; inquiry submission; chatbot fails safely.
- **Tenant isolation:** a second gym cannot read or modify members, payments or POS products of the first.
- **WhatsApp chain:**
  - Approval queues exactly one outbox record.
  - Event to n8n is HMAC-signed.
  - Signed dispatch sends once through WAHA, using the per-gym session and the `923…@c.us` chat ID, and stores the provider message ID.
  - Replayed dispatch is treated as a duplicate and never re-sends; a forged signature is rejected.
  - The delivery ack is authenticated and idempotent and marks the message delivered.
  - Inbound messages are tenant-mapped and deduplicated, then queued for Chatwoot.
- **Frontend:** Back to Members link and error state on Member Detail; mobile nav on Landing and Storefront; storefront link
  in the Portal; route guards; finance suggestions hidden from restricted staff.

## 3. Bugs fixed

| # | Severity | Issue | Fix |
| --- | --- | --- | --- |
| 1 | Critical | `npm run seed` wiped **all** data in whatever `MONGODB_URI` pointed to (currently Atlas) | Refuses production and non-local DBs unless `--allow-remote-reset`; also clears orphaned Chatwoot records |
| 2 | Critical | MongoDB driver advisories (incl. SRV-record validation, relevant to `mongodb+srv`) | Mongoose 8 → 9.13.6; deprecated options updated |
| 3 | High | AI assistant leaked revenue/outstanding balances to staff without `payments`/`reports` | Finance tools now require the same permission as the dashboard; UI hides those suggestions |
| 4 | High | Chatwoot integration could never be configured: Chatwoot generates 24-char webhook secrets, GymSmart demanded ≥ 32 | Minimum 24; a test signs exactly as Chatwoot's `trigger.rb` |
| 5 | High | Tests loaded real `server/.env` credentials | `.env` is skipped under `NODE_ENV=test` |
| 6 | High | Backend tests blocked by an 819 MB MongoDB re-download | Test binary version and cache directory pinned in `package.json` |
| 7 | Medium | Chart labels off by one day/month on UTC servers (e.g. Monday shown as "Sun", December as "Nov") | All labels use `Asia/Karachi`; Insights months use gym-calendar boundaries |
| 8 | Medium | Gemini: no timeout; failures returned as 500; console noise | 20 s timeout; 503 with safe messages for quota, invalid key, timeout and outage; structured error log |
| 9 | Medium | Invalid IDs, dates and malformed JSON returned 500 | Mapped to 400 |
| 10 | Medium | `?status[$ne]=x` style operator injection via query strings | Flat query parser; list `limit` capped at 200 |
| 11 | Medium | Duplicate member codes possible under concurrent creation | Atomic `$inc` sequence |
| 12 | Low | Deleting a member left orphaned renewal requests and inbound sync jobs | Removed with the member |
| 13 | Low | Weak/missing production secrets weren't caught at startup | Production start fails fast |
| 14 | UX | Member Detail had no way back; a 404 showed "Loading profile…" forever | Back to Members link and error state |
| 15 | UX | Mobile hid storefront, portal, section and staff-login links | Mobile nav rows; portal storefront link visible |
| 16 | Perf | 883 kB main JS chunk | Route-level code splitting → 277 kB (92 kB gzip); charts and QR scanner load only on their own pages |
| 17 | Dev | Vitest/tinypool advisories | Vitest 5.1.2 |

## 4. Integration status

| Integration | Status | What is needed |
| --- | --- | --- |
| **Gemini** | ✅ Live-verified (valid key works; invalid-key, quota, timeout and outage handling tested) | Consider a stable model instead of `gemini-3-flash-preview` for production |
| **Chatwoot** | ✅ Live-verified against local Chatwoot CE 4.21 (port 3001): contacts synced, renewal private notes, signed webhooks, member WhatsApp replies delivered into the conversation, **staff replies typed in Chatwoot delivered to the member's WhatsApp** (sent once), and the optional **AI auto-reply** (Gemini) answering two member messages on WhatsApp and in Chatwoot without re-sending its own echoes (2026-12-21) | For local Docker, Chatwoot needs `SAFE_FETCH_ALLOW_PRIVATE_NETWORK=true` (see `docs/CHATWOOT.md`). The webhook must include `message_created` |
| **WAHA** | ✅ Live-verified both ways on 2026-12-21. **Outbound (final path):** approved reminder → GymSmart event → n8n signed-dispatch workflow (`docs/n8n/gymsmart-renewals-signed-dispatch.json`, verifies GymSmart's HMAC, holds no WAHA credentials) → GymSmart `/api/integrations/n8n/dispatch` → WAHA Core `default` session via single-gym mode (201) → `message.ack` webhook back to GymSmart; received on a separate test phone. **Inbound:** reply from the test phone → WAHA webhook → GymSmart (`@lid` sender resolved through WAHA) → Chatwoot conversation. Fixes found by live testing: `@lid` resolution, unique member phone numbers, Chatwoot phone-conflict fallback and failed-reply recovery, numeric dispatch timestamp in the workflow; n8n container needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto` | Production: HTTPS between services, pinned WAHA/n8n image versions |
| **n8n** | ⏸ Verified against a local protocol stand-in only | Running n8n with a workflow that verifies the GymSmart HMAC and calls the signed dispatch (the repo has no workflow export yet) |

## 5. Security review

Good, and kept as-is:
- Every query is scoped to the gym from the authenticated user, never from client input.
- bcrypt password hashing; JWT checked against an active user or member on every request.
- HMAC with constant-time comparison, timestamp windows and replay receipts for n8n, WAHA and Chatwoot.
- AES-256-GCM for stored Chatwoot credentials; secrets never returned to the browser.
- Helmet, CORS allow-list, rate limits on auth, inquiries and public chat; payment ledger in integer minor units with
  optimistic concurrency.

Remaining recommendations (not changed; each is a product or architecture decision):
- JWTs live in `localStorage` for 7 days and are not revoked when a password changes. Consider shorter expiry, or
  httpOnly cookies with a token version.
- Portal login returns 403 "not enabled" vs 401 "invalid", which reveals whether a member ID or phone exists.
- Owners can switch their own `subscriptionPlan` (there is no billing).
- `server/src/index.js` hard-codes Google DNS (`8.8.8.8`) for SRV lookups. This works for Atlas but overrides the host's
  resolver for `dns.resolve*`.

## 6. Performance review

- Initial JS: 277 kB (92 kB gzip), down from 883 kB. Recharts (392 kB) and html5-qrcode (376 kB) load only on demand.
- List endpoints are paginated and capped. Dashboard and insights run about 20 small indexed queries per load, which is
  fine at single-gym scale. If a gym grows past ~10k members, the `syncExpiredMemberships` call on every list request is
  the first thing to move to a background job.
- The Attendance page loads at most 200 members into its check-in picker. QR and search check-in work for any size.

## 7. Remaining issues

1. WhatsApp is live-verified in both directions on the intended signed-dispatch path. Before production: run WAHA, n8n and
   GymSmart over HTTPS or a private network, pin image versions, and pair WAHA with the gym's own business number.
2. Manual browser and responsive testing on real devices; no browser automation was available.
3. No n8n workflow export in the repo.
4. Security recommendations in §5.
5. A stale partial download (~164 MB) remains at `%USERPROFILE%\.cache\mongodb-binaries`. It's safe to delete; tests no
   longer use that folder.

## 8. Production deployment

See the README section "Production Deployment Checklist", which was updated with secrets generation, fail-fast startup,
health check, workers, SPA rewrites and a go-live checklist.

---

## 9. 2026-12-22 update: business rules, finance, and UI

Commits `e6edbb8`, `e9f1569`, `a8a4748` and `589f3a4` on `production-readiness` (not pushed).

### Test results (all actually run)

| Suite | Result |
|---|---|
| Backend (`npm test`, mongodb-memory-server) | 97/97 pass (21 new: `business-rules.test.js` 12, `features.test.js` 9) |
| Local end-to-end (`npm run e2e`) | 27/27 |
| Client (`vitest`) | 20/20 (8 new) |
| Production build (`vite build`) | OK |
| Browser (headless Edge + playwright-core, isolated in-memory stack, real API blocked) | 21/21 workflow steps |

### Business rules now enforced
- **Early renewal** is queued after the current period (status `scheduled`), so no days are lost. An explicit overlapping start date is refused (409).
- **Activation policy:**
  - Full payment activates the membership.
  - Partial payment activates it only when *Settings → Activate memberships on partial payment* is on (the default).
  - No payment leaves it `pending_payment` ("Awaiting payment").
  - Complimentary, discount and credit terms need the owner and a reason.
- **Future start dates** stay `scheduled` until the start date, then activate automatically.
- **Deleting a member with payments** is refused. Archive keeps their history.
- **Renewal approval** is claimed atomically. Concurrent approvals create exactly one membership and one payment. Only one pending request per member is allowed (unique index).
- **Check-in** is blocked for expired, unpaid, frozen, not-started and archived members. The owner (or staff, if the setting allows) can override with a reason. The override is stored on the attendance record.
- **Voids and refunds** are owner-only, need a reason, and keep the record. They are excluded from every revenue figure and recalculate the membership.
- **Freeze** extends the end date, blocks check-in, can be ended early with unused days returned, and is capped at 180 days.
- **Receipts** get unique per-gym numbers (`RCP-000001`).
- **Plan validation:** name, duration (1–3650), price, description.
- **Sessions:** changing a password (owner, staff reset or portal) signs out other sessions and keeps the current one.

### Features added
- **Daily job:** once per Pakistan day per gym, plus a manual "Run expiry check now". It:
  - syncs statuses;
  - drafts 3- and 7-day reminders, deduplicated, which still need approval (nothing is sent automatically);
  - creates in-app notifications that follow the notification preferences.
- **Notification bell** with per-user read state, scoped by permission.
- **Finance & Reports page:** membership vs POS revenue, cash/bank/digital, refunds, expenses by category, net, a daily chart, and outstanding balances.
- **CSV exports** for members, payments, attendance and finance. Each checks permissions, is isolated per gym and neutralises spreadsheet formulas.
- **Expenses:** add, and owner void with a reason.
- **Leads:** follow-up date, notes, an overdue banner, and a one-click convert to member (atomic; duplicate phone numbers refused).
- **Insights:**
  - calculated retention lists: inactive 7/14+ days, expiring, lapsed, unpaid;
  - rule-based next steps;
  - Gemini recommendations, clearly labelled and kept separate.
- **AI assistant tools:** member search (name, code or phone; needs members permission; finance fields hidden without finance permission), inactive members, expired members, finance summary.
- **Stuck reminders:** cancel a reminder that never reached WhatsApp (status `queued`/`failed`, with no send started), with a reason. The history is kept.

### Bugs found in browser testing and fixed
- Signing in to the member portal crashed React ("Rendered fewer hooks"). Cause: an early return before a hook in `PortalLogin.jsx`.
- All "today" defaults used the UTC date, so between 00:00 and 05:00 PKT:
  - today's check-ins were hidden;
  - memberships and payments were dated yesterday;
  - portal renewal requests were refused as "in the past".
- Dark mode made public pages unreadable.
- The member portal received staff-only notes (discount, credit and void reasons, who recorded each item).

### Data changes on the live database (approved)
- 3 open memberships that were active with no payment were marked "activated on credit" (reason: "Active before payment rules"), so they stay active and their balance still shows as outstanding.
- 2 reminders to GS-0005, stuck in the queue since 21 Dec and never sent, were cancelled.
- Backup: `C:/Users/msn/gymsmart-backups/backup-2026-12-22-legacy-and-outbox.json`.
- The dev API reloads automatically, so the daily job also ran on the live database on 22 Dec. It created 1 reminder draft (not sent) and 3 notifications.

### Still open
- ~~Public storefront email~~ resolved: new gyms start with a blank public contact email (commit after 5c392c5). Existing gyms keep whatever they have.
- Staff takeover in Chatwoot: LIVE-VERIFIED 2026-12-22 (AI answered while assigned; staff reply reassigned conversation 4 to the staff member; the next member message was skipped by the AI).
- **Gemini recommendations:** verified only in the "not configured" state during browser tests (no key in the isolated stack).
- **Run in a real browser against your own data:** freeze, void and refund all passed against seeded test data only.
