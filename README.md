# GymSmart AI — Manage Smarter, Retain Better

AI-powered gym management for independent Pakistani gyms. Members, attendance, plans, payments, renewals, and Gemini-assisted follow-ups — each gym isolated by JWT, persisted in MongoDB.

This is a university Web Technologies project implemented as a commercial-style MERN SaaS.

## Stack

- **Client:** React 18, Vite, Tailwind CSS, React Router, Axios, Recharts, Lucide
- **Server:** Node.js, Express, MongoDB / Mongoose, JWT, bcrypt, Helmet, rate limiting
- **AI:** Google Gemini via `@google/generative-ai` (server-side only)

## Windows setup

### Prerequisites

1. [Node.js 20 LTS](https://nodejs.org/)
2. [MongoDB Community Server](https://www.mongodb.com/try/download/community) running locally  
   Default URI: `mongodb://127.0.0.1:27017`
3. Optional: a [Google Gemini API key](https://aistudio.google.com/) for reminder drafts, assistant, and insight summaries. All other features work without it.

### 1. Backend

Open **Command Prompt** or **PowerShell**:

```bat
cd "C:\Users\msn\Desktop\web project gym\server"
copy .env.example .env
```

Edit `server\.env`:

- Set `JWT_SECRET` to a long random string
- Set `GEMINI_API_KEY` if you have one (otherwise leave blank)
- Confirm `MONGODB_URI`

```bat
npm install
npm run seed
npm run dev
```

API: `http://localhost:5000/api/health`

### 2. Frontend (second terminal)

```bat
cd "C:\Users\msn\Desktop\web project gym\client"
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

Seed data is **fictional**.

## Project layout

```
client/     React SPA
server/     Express API
docs/API.md REST reference
```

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
| server | `npm run seed` | Reset DB with demo gyms |
| server | `npm test` | Backend tests using an isolated in-memory MongoDB |
| client | `npm run dev` | Vite |
| client | `npm run build` | Production build |

### Backend tests

From the `server` directory, run:

```bat
npm test
```

The test suite uses `mongodb-memory-server` with a dedicated `gymsmart_test` database. It does not connect to `MONGODB_URI` or make Gemini API calls.

### Optional WAHA setup

See [docs/WAHA.md](./docs/WAHA.md) for the Docker-based local setup, session QR pairing, server-only WAHA configuration, and signed n8n dispatch/callback flow. Automated tests use mocked provider responses and never send WhatsApp messages.

### Optional Chatwoot setup

See [docs/CHATWOOT.md](./docs/CHATWOOT.md) for server-only configuration, contact synchronization, signed webhook setup, and local API behavior.

## Production Deployment Checklist

### 1. MongoDB Atlas
- Create a MongoDB Atlas cluster and database user with read/write access.
- Allowlist your backend host IP (or configure VPC peering).
- Set `MONGODB_URI` in the backend environment.

### 2. Google Gemini API
- Generate an API key in Google AI Studio.
- Set `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-2.0-flash` in backend environment variables (never in `client/.env`).

### 3. Backend (Node.js / Express — Render, Railway, Fly.io, or VPS)
- Deploy `server/` with `npm install --omit=dev` and start command `npm start`.
- Required production env vars (`server/.env.example`):
  - `NODE_ENV=production`
  - `PORT=5000`
  - `CLIENT_ORIGIN=https://your-frontend-domain.com`
  - `MONGODB_URI=...`
  - `JWT_SECRET=<at least 32 random bytes>`
  - `CHATWOOT_CREDENTIAL_ENCRYPTION_KEY=<64 hex chars>`
- Optional integration env vars (HTTPS required in production):
  - `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` (same >=32 char HMAC secret in n8n)
  - `WAHA_API_URL`, `WAHA_API_KEY`, `WAHA_WEBHOOK_SECRET`

### 4. Frontend (React / Vite — Vercel, Netlify, or Cloudflare Pages)
- Build `client/` using `npm run build` (outputs `client/dist/`).
- Set `VITE_API_URL=https://your-backend-domain.com/api`.
- Configure SPA fallback rewrites (`/* -> /index.html`) so `/gym/:slug`, `/portal`, and `/app/*` routes load directly.

## Pricing (illustrative)

- Starter PKR 1,500/month  
- Pro PKR 3,000/month  

No payment gateway in the MVP.
