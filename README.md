# GymSmart AI — Manage Smarter, Retain Better

AI-powered gym management for independent Pakistani gyms. Members, attendance, plans, payments, renewals, and Gemini-assisted follow-ups — each gym isolated by JWT, persisted in MongoDB.

This is a university Web Technologies project implemented as a commercial-style MERN SaaS.

**Live:** https://gymsmart-ai.vercel.app (website) · https://gymsmart-ai-api.vercel.app/api/health (API).
Free hosting on Vercel with MongoDB Atlas; WhatsApp (WAHA), n8n and Chatwoot run on the gym's own computer.
See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md), [docs/TESTING_REPORT.md](./docs/TESTING_REPORT.md) and the
[submission report template](./docs/SUBMISSION_REPORT.md).

## Features

**Gym workspace (owner and staff)**
- Dashboard: members, revenue, expiring memberships and unpaid balances
- Members with member codes (`GS-0001`), one phone number per member within a gym, search and status filters
- Membership lifecycle: awaiting payment, scheduled, active, expired, cancelled; activation on payment (partial payment
  optional); early renewals queued so no days are lost; freeze and cancel; discounts, complimentary and on-credit
  memberships need the owner and a reason. All dates follow Pakistan time
- Plans, attendance by QR code or member ID (inactive members blocked; owner-controlled override with a reason)
- Payments with receipt numbers and a printable branded receipt; voids and refunds keep the record
- Finance report (income, POS sales, refunds, expenses, profit), expenses, CSV exports, point of sale
- Leads from the public page, follow-ups and conversion into members
- Trainers: profiles (photo, contact, specialization, qualifications, experience, working hours, active/inactive,
  archive and restore), search and filters; one trainer per member with reassignment history; personal-training
  sessions with day and week views, rescheduling, and conflict checks for trainer, member and working hours; sessions
  marked completed, missed or cancelled with who did it and notes; trainer check-in/check-out (kept separate from
  member attendance) with monthly summaries; an activity report; dashboard figures; approved trainers on the public
  page. Trainers are records, not logins, and staff need the `trainers` permission to manage them
- Renewals: Gemini-drafted reminders that staff approve before sending, a daily expiry check, an outbox
- Notifications, Insights (trends, retention lists, rule-based next steps, AI recommendations)
- AI assistant answering from the gym's own data through named, permission-checked tools
- Staff accounts with per-area permissions; settings for gym profile, logo, public page and policies
- Dark mode, phone-friendly layout, print styles

**Member portal** (`/portal/login`)
- Membership status with a banner that explains frozen, unpaid and not-yet-started memberships; check-in QR code
- Attendance and payment history, printable receipts, freeze periods
- Their trainer and personal-training sessions (upcoming and recent; staff notes stay private)
- Renewal requests (approved by the gym), profile and password; members never see staff-only notes

**Public pages:** product landing page, gyms list, each gym's page with a photo header, photo gallery (up to 12 photos the
owner uploads in Settings, resized in the browser and stored in MongoDB), plans, approved trainers, an enquiry form and
a rate-limited chatbot.

**Optional integrations**
- WhatsApp through [WAHA](./docs/WAHA.md), with renewal reminders dispatched by an
  [n8n workflow](./docs/n8n/gymsmart-renewals-signed-dispatch.json) using signed requests
- [Chatwoot](./docs/CHATWOOT.md) team inbox: member replies appear in Chatwoot, staff reply from Chatwoot, and an
  optional AI auto-reply answers gym questions until staff take over
- Google Gemini for drafts, the assistant and insights; every other feature works without it

## Stack

- **Client:** React 18, Vite, Tailwind CSS, React Router, Axios, Recharts, Lucide
- **Server:** Node.js, Express, MongoDB / Mongoose, JWT, bcrypt, Helmet, rate limiting
- **AI:** Google Gemini via `@google/generative-ai` (server-side only)
- **Messaging (local, Docker):** WAHA (WhatsApp), n8n, Chatwoot CE
- **Testing:** Node.js test runner, mongodb-memory-server, Vitest, Testing Library
- **Hosting:** Vercel (website and API as two projects), MongoDB Atlas

## Windows setup

### Prerequisites

1. [Node.js](https://nodejs.org/) 20.19 or newer (developed and tested on Node.js 26)
2. [MongoDB Community Server](https://www.mongodb.com/try/download/community) running locally  
   Default URI: `mongodb://127.0.0.1:27017`
3. Optional: a [Google Gemini API key](https://aistudio.google.com/) for reminder drafts, assistant, and insight summaries. All other features work without it.

### 1. Backend

Open **Command Prompt** or **PowerShell** in the folder where you cloned this repository:

```bat
cd server
copy .env.example .env
```

On macOS or Linux use `cp .env.example .env`.

Edit `server\.env`:

- Set `JWT_SECRET` to a long random string
- Set `GEMINI_API_KEY` if you have one (otherwise leave blank)
- Confirm `MONGODB_URI`

```bat
npm install
npm run seed
npm run dev
```

> **`npm run seed` deletes every gym, user, member and payment** in the target database before inserting demo data.
> It refuses to run when `NODE_ENV=production`, and refuses non-local databases (such as MongoDB Atlas) unless you
> explicitly pass `npm run seed -- --allow-remote-reset`. Only do that for a disposable demo database.

API: `http://localhost:5000/api/health`

### 2. Frontend (second terminal)

From the repository folder:

```bat
cd client
copy .env.example .env
npm install
npm run dev
```

App: `http://localhost:5173`

Vite proxies `/api` to port 5000. You can also set `VITE_API_URL=http://localhost:5000/api`.

## Demo accounts (after seed)

Password for all: `Demo@12345`

| Role | Identifier | Gym | Route |
| --- | --- | --- | --- |
| Owner | `owner@fitzone.demo` | FitZone Lahore | `/login` |
| Staff | `staff@fitzone.demo` | FitZone Lahore (POS enabled, no payments/finance) | `/login` |
| Owner | `owner@ironhub.demo` | Iron Hub Karachi (isolation test) | `/login` |
| Member | `GS-0001` (`ali.raza@example.com`) | FitZone Lahore (`fitzone-lahore`) | `/portal/login` |

Public storefronts: `/gyms`, `/gym/fitzone-lahore`, `/gym/iron-hub-karachi`.
The root `/` route remains the GymSmart AI product landing page. A gym storefront is opened only through `/gyms` or `/gym/:slug`.
Published gym pages include an inquiry form and a rate-limited Gemini public chatbot. The chatbot receives only
published gym/contact/facility/plan information and does not access member or financial records.
Each new inquiry appears in the notification bell (Settings → "New inquiries") and, when the owner sets an alert number in
Settings, is also sent as a WhatsApp message to that number from the gym's WAHA session (at most 20 a day; a failed send
is recorded on the inquiry and not retried). An alert email address can be set the same way: the email comes from the
SMTP account in `server/.env` (`SMTP_*`, see `.env.example`) with the visitor's address as Reply-To, so replying
answers the visitor. Email stays off until SMTP is configured.

Seed data is **fictional**.

## Project layout

```
client/                 React SPA (Vite)
server/                 Express API, background workers, tests (server/test), e2e runner (server/scripts)
docs/API.md             REST reference
docs/WAHA.md            WhatsApp (WAHA) and n8n setup
docs/CHATWOOT.md        Chatwoot setup
docs/n8n/               Importable n8n workflow
docs/COMPLETION_REPORT.md  Audit, fixes and verification record
```

## Test status

Last full run: backend 121/121 (`npm test`), end-to-end 27/27 (`npm run e2e`), client 36/36 (`npm test`), production
build OK. Browser checks of the gym workspace, every member-portal tab and the trainer pages also passed. All tests use temporary
in-memory databases and mocked providers; see [docs/COMPLETION_REPORT.md](./docs/COMPLETION_REPORT.md).

## Security notes

- Gemini key, MongoDB URI, and JWT secret live only in `server/.env`
- Tenant isolation uses `req.user.gym`, never a client-supplied gym id
- The assistant runs named backend tools; it cannot run arbitrary queries or write records
- Renewal expiry is computed with date queries, not an LLM
- Renewal messages are sent only after approval and a signed n8n dispatch; WAHA credentials stay in the server environment

## Scripts

| Location | Command | Purpose |
| --- | --- | --- |
| server | `npm run dev` | API with `--watch` |
| server | `npm start` | Production-style start |
| server | `npm run seed` | **Wipe** and reseed a local DB with demo gyms (guarded, see above) |
| server | `npm test` | Backend unit/API tests (isolated in-memory MongoDB, mocked providers) |
| server | `npm run e2e` | Local end-to-end run: real API process, MongoDB replica set, local n8n/WAHA stand-ins |
| client | `npm run dev` | Vite |
| client | `npm test` | Frontend component tests (Vitest + Testing Library) |
| client | `npm run build` | Production build |

### Backend tests

From the `server` directory, run:

```bat
npm test
```

The test suite uses `mongodb-memory-server` with dedicated in-memory databases. Under `NODE_ENV=test` the server does
**not** load `server/.env`, so tests never see real credentials, `MONGODB_URI`, Gemini, WAHA or n8n endpoints.
The MongoDB test binary (8.2.6) is cached in `server/node_modules/.cache/mongodb-memory-server`. The first run on a new
machine downloads it once (about 800 MB unpacked).

`npm run e2e` starts the real API (`src/index.js`) against an in-memory MongoDB **replica set**, so payments run inside
transactions as they do on Atlas. It drives owner, staff, member and visitor workflows plus the full
approval → n8n → dispatch → WAHA → delivery-ack → inbound chain against local stand-ins. No external network calls are made.

### Optional WAHA setup

See [docs/WAHA.md](./docs/WAHA.md) for the Docker-based local setup, session QR pairing, server-only WAHA configuration, and signed n8n dispatch/callback flow. Automated tests use mocked provider responses and never send WhatsApp messages.

### Optional Chatwoot setup

See [docs/CHATWOOT.md](./docs/CHATWOOT.md) for server-only configuration, contact synchronization, signed webhook setup, and local API behavior.

## Production Deployment Checklist

### 1. MongoDB Atlas
- Create a MongoDB Atlas cluster and database user with read/write access.
- Allowlist your backend host IP. Serverless and free hosts have no fixed IP, so this deployment allows `0.0.0.0/0` with a dedicated database user (trade-off explained in docs/DEPLOYMENT.md).
- Set `MONGODB_URI` in the backend environment.

### 2. Google Gemini API
- Generate an API key in Google AI Studio.
- Set `GEMINI_API_KEY` in the backend environment (never in `client/.env`).
- Prefer a stable model for production (code default: `gemini-2.5-flash`). Preview models can be withdrawn without notice.
- Optional `GEMINI_TIMEOUT_MS` (default 20000). If Gemini is slow, out of quota or misconfigured, AI endpoints return
  `503` with a safe message and every non-AI feature keeps working.

The live deployment (Vercel + Atlas, with messaging on the gym's computer) is documented step by step in
[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md). The checklist below applies to any host.

### 3. Backend (Node.js / Express — Vercel, Render, Railway, Fly.io, or VPS)
- Vercel: separate project with root folder `server` (uses `server/api/index.js` and `server/vercel.json`).
- Other hosts: deploy `server/` with `npm install --omit=dev` and start command `npm start`. Node.js 20.19 or newer.
- A hosted copy that cannot reach the gym's WAHA/n8n/Chatwoot sets `BACKGROUND_WORKERS=false` (approved messages wait
  in the database and the gym's own server sends them once), `DNS_SERVERS=system` and `TRUST_PROXY=1`.
- The server **refuses to start** in production if `JWT_SECRET` is shorter than 32 characters or a placeholder, or if
  `MONGODB_URI` or `CLIENT_ORIGIN` is missing.
- Health check: `GET /api/health`.
- Background workers (n8n delivery, Chatwoot sync, renewal recovery) run inside the API process unless
  `BACKGROUND_WORKERS=false`. Their job claims are atomic MongoDB updates, which prevent double sends across
  instances (tested with two concurrent delivery cycles). The daily routine claims each day per gym atomically.
- Required production env vars (`server/.env.example`):
  - `NODE_ENV=production`
  - `PORT=5000`
  - `CLIENT_ORIGIN=https://your-frontend-domain.com`
  - `MONGODB_URI=...`
  - `JWT_SECRET=<at least 32 random bytes>` (generate: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`)
  - `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY=<64 hex chars>` (required only if gyms will connect Chatwoot; back it up)
- `CLIENT_ORIGIN` may list several comma-separated origins. In production, only listed origins pass CORS.
- Optional integration env vars (HTTPS required in production):
  - `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` (same >=32 char HMAC secret in n8n)
  - `WAHA_API_URL`, `WAHA_API_KEY`, `WAHA_WEBHOOK_SECRET` (with WAHA Core, also `WAHA_SESSION=default` and `WAHA_SESSION_GYM_ID`; see docs/WAHA.md)

### 4. Frontend (React / Vite — Vercel, Netlify, or Cloudflare Pages)
- Vercel: project with root folder `client`, preset Vite; `client/vercel.json` provides the SPA fallback.
- Build `client/` using `npm run build` (outputs `client/dist/`).
- Set `VITE_API_URL=https://your-backend-domain.com/api`.
- Configure SPA fallback rewrites (`/* -> /index.html`) so `/gym/:slug`, `/portal`, and `/app/*` routes load directly.
- Pages are code-split per route; serve `dist/assets/*` with long-lived cache headers (file names are content-hashed).

### 5. Before go-live
- `cd server && npm test && npm run e2e` and `cd client && npm test && npm run build` all pass.
- `npm audit --omit=dev` in `server/` reports 0 vulnerabilities.
- Never run `npm run seed` against the production database.
- Back up the Atlas cluster (enable continuous backup) and keep `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY` in your secret manager.

## Pricing (illustrative)

- Starter PKR 1,500/month  
- Pro PKR 3,000/month  

No payment gateway in the MVP.
