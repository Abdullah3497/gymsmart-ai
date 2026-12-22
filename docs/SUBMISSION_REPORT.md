# Project Submission Report: GymSmart AI

> Fill in every `[placeholder]` before submitting. Everything else describes the project as delivered.

## 1. Group details

| # | Name | Registration ID | Mobile |
| --- | --- | --- | --- |
| 1 | [Full name] | [e.g. FA23-BCS-000] | [03XX-XXXXXXX] |
| 2 | [Full name] | [Registration ID] | [03XX-XXXXXXX] |
| 3 | [Full name] | [Registration ID] | [03XX-XXXXXXX] |

Course: [Course name and code] · Instructor: [Instructor name] · Section: [Section] · Date: [Submission date]

## 2. Project overview

GymSmart AI is a gym-management web application for independent gyms in Pakistan, built with the MERN stack. Gym
owners manage members, plans, attendance, installment payments, a point-of-sale shop, expenses, trainers and staff, and
get AI-assisted renewal reminders. Members have their own portal, and every gym gets a public storefront with a gallery
and an inquiry form.

Main features:

- **Members and plans:** add, edit and renew members; memberships with freeze, cancellation and payment-based activation.
- **Payments:** installment ledger with receipts, outstanding balances, Paid/Partial/Pending tabs, void and refund.
- **Attendance:** manual and QR check-in, with blocking of inactive memberships.
- **POS and finance:** product sales with stock, expenses, monthly finance report, CSV exports.
- **Trainers and staff:** trainer profiles, member assignments and sessions; staff roles and permissions.
- **AI (Google Gemini):** renewal message drafts (English and Roman Urdu), a business assistant, insights, and a public
  chatbot. AI never writes records by itself.
- **Renewals and WhatsApp:** approval-first renewal reminders, delivered through n8n and WAHA (WhatsApp) from the gym's
  own computer, with conversations in Chatwoot and optional AI auto-replies.
- **Member portal and public storefront:** members see their membership, payments, attendance and trainer; visitors see
  plans, trainers, gallery and location, and send inquiries (owner alerted by notification and email).

## 3. Links

| Item | Link |
| --- | --- |
| GitHub repository (public) | https://github.com/Abdullah3497/gymsmart-ai |
| Branch with the submitted code | `production-readiness` |
| Live website | https://gymsmart-ai.vercel.app |
| Live public gym page | https://gymsmart-ai.vercel.app/gym/pulseline-fitness |
| Live API health check | https://gymsmart-ai-api.vercel.app/api/health |
| Demo video | [YouTube / Google Drive link, viewable by anyone with the link] |
| Video thumbnail | [link or attached image file name] |

Demo login for the examiner (optional): [email] / [password]. Share these only privately, and only if you create a
separate demo account for grading.

## 4. Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, Vite 6, Tailwind CSS, React Router, Axios, Recharts, Lucide icons |
| Backend | Node.js (20.19+), Express 4, Mongoose 9, JWT, bcrypt, Helmet, express-rate-limit, Nodemailer |
| Database | MongoDB Atlas |
| AI | Google Gemini API (`gemini-2.5-flash`), server-side only |
| Messaging (local) | WAHA (WhatsApp HTTP API), n8n workflows, Chatwoot CE (all in Docker) |
| Testing | Node.js test runner, mongodb-memory-server, Vitest, Testing Library |
| Hosting | Vercel (website and API, free Hobby plan), MongoDB Atlas (free tier) |

## 5. Installation instructions (local)

Prerequisites: Node.js 20.19 or newer, Git, and either a local MongoDB server or a MongoDB Atlas connection string.
Optional: a Google Gemini API key; Docker Desktop for WAHA, n8n and Chatwoot.

```bat
git clone https://github.com/Abdullah3497/gymsmart-ai.git
cd gymsmart-ai
git checkout production-readiness

cd server
copy .env.example .env
rem edit .env: set MONGODB_URI, JWT_SECRET (32+ random characters), GEMINI_API_KEY
npm install
npm run seed      (optional demo data: it DELETES all data first, so never run it against a database with real data)
npm run dev       (API on http://localhost:5000)

rem second terminal
cd client
copy .env.example .env
npm install
npm run dev       (website on http://localhost:5173)
```

Tests: `cd server && npm test && npm run e2e`, then `cd client && npm test && npm run build`.
WhatsApp, n8n and Chatwoot setup: see `docs/WAHA.md` and `docs/CHATWOOT.md`.

## 6. Environment variables

Real values are never committed; `server/.env.example` and `client/.env.example` list every variable.

| Variable | Where | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | API | MongoDB connection string (secret) |
| `JWT_SECRET` | API | signs login tokens; at least 32 random characters (secret) |
| `CLIENT_ORIGIN` | API | website address(es) allowed to call the API |
| `NODE_ENV` | API | `development` locally, `production` online |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | API | Google Gemini key (secret) and model |
| `BACKGROUND_WORKERS` | API | empty locally (all workers on); `false` online (no WhatsApp/Chatwoot workers) |
| `DNS_SERVERS` | API | empty locally (Google DNS); `system` online |
| `TRUST_PROXY` | API | `1` behind a hosting proxy, for correct rate limits |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | API | optional email alerts for new inquiries (secret) |
| `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET` | API (local) | n8n renewal workflow and its signing secret |
| `WAHA_API_URL`, `WAHA_API_KEY`, `WAHA_SESSION`, `WAHA_SESSION_GYM_ID`, `WAHA_WEBHOOK_SECRET` | API (local) | WhatsApp sending and webhooks |
| `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY` | API (local) | encrypts the Chatwoot tokens stored per gym |
| `PORT` | API (local) | default 5000 |
| `VITE_API_URL` | website | address of the API, e.g. `https://gymsmart-ai-api.vercel.app/api` |

## 7. Deployment

The website and API are two Vercel projects built from the `client` and `server` folders of the repository, connected
to the existing MongoDB Atlas database. WhatsApp (WAHA), n8n and Chatwoot run on the gym's own computer; messages
approved on the live site are delivered by the local server, exactly once. Full steps, settings and security notes:
`docs/DEPLOYMENT.md`.

## 8. Testing summary

Backend 121/121, end-to-end 27/27, frontend 36/36, production build passing, live deployment checked on 2026-12-22.
Details and limitations: `docs/TESTING_REPORT.md`.

## 9. Limitations

- WhatsApp sending, Chatwoot sync and the daily reminder routine need the gym's computer and Docker to be running.
- The free hosting plans have usage limits; the first request after a quiet period takes a few seconds.
- No online payment gateway; payments are recorded manually.

## 10. Contribution of members

| Member | Contribution |
| --- | --- |
| [Name] | [e.g. backend APIs, payments, renewals] |
| [Name] | [e.g. frontend pages, storefront, portal] |
| [Name] | [e.g. AI features, WhatsApp/Chatwoot integration, testing, deployment] |
