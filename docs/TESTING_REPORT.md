# Testing report

Date: 2026-12-22. Branch: `production-readiness`.

## Automated tests

All automated tests use temporary in-memory MongoDB databases and mocked or local stand-in services. They never use the
production database, never call Gemini, and never send WhatsApp messages or emails.

| Suite | Command | Result |
| --- | --- | --- |
| Backend API and unit tests (Node test runner + mongodb-memory-server 8.2.6) | `cd server && npm test` | **121 / 121 pass** |
| End-to-end: real API process, MongoDB replica set (transactions), local n8n/WAHA stand-ins | `cd server && npm run e2e` | **27 / 27 checks pass** |
| Frontend components (Vitest + Testing Library) | `cd client && npm test` | **36 / 36 pass** |
| Production build | `cd client && npm run build` | pass |
| Dependency audit | `npm audit` | 0 vulnerabilities |

### Deployment-specific tests added

- Worker switch: unset or `true` runs all four workers, `false` runs only the daily routine, an invalid value keeps
  messaging off and blocks a production start.
- DNS setting: unset keeps Google DNS; `system` leaves the host's resolver.
- Hosted mode: approving a renewal stores it without contacting n8n; when the local server then runs two delivery
  cycles at the same moment, the message is delivered **exactly once**.
- The daily routine run by two servers at the same moment creates no duplicate reminder drafts.
- Hosted mode skips WhatsApp inquiry alerts while the notification bell still rings; on serverless hosting the email
  alert completes before the visitor receives a reply.
- Chatwoot contact sync online returns a clear message instead of a connection error; the Renewals page shows the
  "online version" note only online.
- Payments: a part payment shows the membership's current status (Paid once the rest is paid); the Pending tab lists
  memberships with nothing paid yet and opens Record payment with that membership selected.

### Production-mode trial runs (before deploying)

The API was started with production settings against a throwaway in-memory database, both as a normal server and through
the Vercel entry point (`server/api/index.js`): health, registration and the main pages returned 200, the configured
website origin passed CORS and `localhost` was refused, a missing `JWT_SECRET` returned "The server is not configured
yet", and an unreachable database returned "Database is unavailable".

## Live deployment checks (2026-12-22)

| Check | Result |
| --- | --- |
| `GET https://gymsmart-ai-api.vercel.app/api/health` | 200, `messaging: handled-locally`; first request after idle ~4.5 s, then ~1 s |
| Public gym page via the API (real Atlas data) | 200, correct gym returned |
| Login with a non-existent account | 401 "Invalid email or password" (API ↔ Atlas ↔ auth working) |
| CORS | website origin allowed; other origins get no CORS header |
| Direct page links on the website (`/`, `/login`, `/app/members`, `/app/payments`) | 200 (SPA routing works) |
| Website build points at the live API | `https://gymsmart-ai-api.vercel.app/api` present; no `localhost:5000` |
| Browser test (Microsoft Edge, automated) of `/gym/pulseline-fitness` and `/login` | page renders with gallery; wrong login shows the error message |
| Staff login and workspace pages online | not automated (needs the owner's password); to be confirmed by the project owner |

## Local integrations (gym computer)

Verified earlier with live services: Gemini answers; Chatwoot contact sync, private notes and signed webhooks; WhatsApp
renewal delivery through GymSmart's signed n8n dispatch and WAHA, delivery acknowledgements, and member replies
reaching Chatwoot; AI auto-replies in Chatwoot. The deployment changes leave all of these running locally
(`BACKGROUND_WORKERS` unset); the end-to-end suite re-checks the chain against stand-ins.

## Limitations and unverified items

- WhatsApp, n8n, Chatwoot and the daily routine run only while the gym computer's API and Docker are running. Approved
  messages wait in the database until then.
- Email alerts from the online API depend on the SMTP provider accepting connections from Vercel; not yet confirmed
  with a live inquiry.
- Rate limits are counted per serverless instance, so the effective limit can be higher than 400 requests per 15 minutes.
- Atlas allows connections from any IP (`0.0.0.0/0`); see the security notes in [DEPLOYMENT.md](./DEPLOYMENT.md).
- Some demo trainer photos are loaded from randomuser.me; if that site is slow, those photos may not appear.
- Load and multi-user stress testing were not performed.
