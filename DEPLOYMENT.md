# BookFlow Deployment Guide

BookFlow runs five logical components:

1. **Web** (`/web` — Next.js App Router + proxy middleware)
2. **API** (`/api` — Express HTTP server)
3. **Worker** (`/api` — BullMQ background email worker; runs as a separate process by default when `RUN_WORKER=false`, or inside the API process when `RUN_WORKER=true`)
4. **PostgreSQL 16+** (with `btree_gist` extension support)
5. **Redis 7+** (sessions + BullMQ queue)

No cloud services or paid plans are created automatically. Below is the complete free-tier portfolio deployment blueprint (**Vercel + Render Free Web Service + Neon + Render Key Value**) followed by general production notes and service limits.

---

## 1. Recommended Free Demo Architecture

| Component | Free Hosting Provider | Notes |
| --- | --- | --- |
| **Web (`/web`)** | **Vercel (Hobby)** | Proxies `/api/*` via `web/src/proxy.ts` so `apb_sid` and `apb_csrf` stay first-party cookies |
| **API + Embedded Worker (`/api`)** | **Render (Free Web Service)** | Set `RUN_WORKER=true` to run the BullMQ worker inside the API process with graceful shutdown |
| **PostgreSQL 16** | **Neon (Free)** | Supports `btree_gist`; provides both **Pooled** (`-pooler`) and **Direct** connection strings |
| **Redis 7** | **Render Key Value (Free)** | Placed in the same Render region as the API service; no per-command metering surprises |

> **Demo Banner Notice**: The UI renders a global top banner (`Demo project. Please don't enter real personal details. Emails are not sent.`) and `MAIL_TRANSPORT=console` prints emails to Render logs instead of sending external mail.

---

## 2. Service-by-Service Configuration

### Service A: Neon (PostgreSQL 16)

Create a free Neon PostgreSQL 16 project and copy **both** connection strings from the Neon dashboard:

| Purpose | Env Var | Which Neon Connection String to Use | Why |
| --- | --- | --- | --- |
| **App Runtime** (API & Worker queries) | `DATABASE_URL` | **Pooled** connection string (`-pooler` in hostname, e.g. `postgresql://neondb_owner:<pass>@ep-xxx-pooler.<region>.aws.neon.tech/neondb?sslmode=require&pgbouncer=true`) | Keeps active Postgres connections low across wakes/spikes. BookFlow uses transaction-scoped `pg_advisory_xact_lock` and `SELECT ... FOR UPDATE` inside Prisma transactions, which work with PgBouncer transaction pooling (`&pgbouncer=true` disables prepared-statement collisions). |
| **Database Migrations** (`prisma migrate deploy`) | `DIRECT_DATABASE_URL` | **Direct (unpooled)** connection string (hostname **without** `-pooler`, e.g. `postgresql://neondb_owner:<pass>@ep-xxx.<region>.aws.neon.tech/neondb?sslmode=require`) | `prisma migrate deploy` uses session-level advisory locks (`pg_advisory_lock`) and runs DDL including `CREATE EXTENSION IF NOT EXISTS btree_gist;`, which fail or hang through PgBouncer transaction pooling. |

`npm run db:deploy:direct --workspace=api` ([api/src/scripts/migrate-deploy.ts](api/src/scripts/migrate-deploy.ts)) automatically prefers `DIRECT_DATABASE_URL` and falls back to `DATABASE_URL` when `DIRECT_DATABASE_URL` is unset (such as local dev and CI).

---

### Service B: Render Key Value (Redis 7)

Create a free **Render Key Value** instance in the **exact same region** as your Render Web Service:
- Copy its **Internal Key Value URL** (for example `redis://red-xxxxxxxxxxxxxxxxxxxx:6379`) into the API service's `REDIS_URL`.
- Avoid putting the External URL (`rediss://...`) in the API service unless connecting from outside Render's private network.

---

### Service C: Render Free Web Service (API + Embedded Worker)

Create a **Web Service** linked to your GitHub repository:

- **Root Directory**: `.` *(leave blank / repository root so `npm ci` reads the root `package-lock.json`)*
- **Runtime**: `Node`
- **Health Check Path**: `/api/health`
- **Build Command**:
  ```bash
  npm ci --include=dev && npm run db:generate --workspace=api && npm run build --workspace=api
  ```
  > `--include=dev` is required so `typescript` (for compilation) and `prisma` CLI (for migrations) are available even when `NODE_ENV=production` is set.

- **Start Command (Without a Paid Pre-Deploy Step)**:
  Render Free Web Services do not include the paid Pre-Deploy Command or free interactive Shell. Instead, run migrations at the start of the Start Command before booting Express:
  ```bash
  # Apply pending Prisma migrations (via DIRECT_DATABASE_URL) then start API + embedded worker
  npm run db:deploy:direct --workspace=api && npm start --workspace=api
  ```
  Or, to also idempotently create/update demo businesses, services, and hours on boot:
  ```bash
  npm run db:deploy:direct --workspace=api && npm run db:seed:demo --workspace=api && npm start --workspace=api
  ```
  *(Alternative: run migrations and `seed:demo` once from your own computer against Neon's Direct URL, and use `npm start --workspace=api` as the Start Command for slightly faster cold starts.)*

- **Render API Environment Variables**:

| Variable | Value / Example | Required | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | `production` | Yes | Enables `Secure` cookies, rejects example placeholder secrets, blocks `db:seed` |
| `DATABASE_URL` | `postgresql://...@ep-xxx-pooler.../neondb?sslmode=require&pgbouncer=true` | Yes | Neon **Pooled** connection string for runtime queries |
| `DIRECT_DATABASE_URL` | `postgresql://...@ep-xxx.../neondb?sslmode=require` | Yes (for auto-migrate) | Neon **Direct** connection string used by `db:deploy:direct` |
| `REDIS_URL` | `redis://red-xxxxxxxxxxxxxxxxxxxx:6379` | Yes | Render Key Value **Internal** URL |
| `WEB_ORIGIN` | `https://<your-project>.vercel.app` | Yes | Your Vercel frontend origin |
| `RUN_WORKER` | `true` | Yes on Render Free | Runs the BullMQ worker inside the API process (`false` by default for separate worker processes) |
| `SESSION_SECRET` | `openssl rand -hex 32` (`>= 32` chars) | Yes | Unique random secret (never `.env.example` value) |
| `CSRF_SECRET` | `openssl rand -hex 32` (`>= 32` chars) | Yes | Must differ from `SESSION_SECRET` |
| `INTERNAL_PROXY_SECRET` | `openssl rand -hex 32` (`>= 32` chars) | Yes | Must match **Vercel's** `INTERNAL_PROXY_SECRET` |
| `MAIL_FROM` | `BookFlow Demo <noreply@example.com>` | Optional | Label used in logged demo emails |
| `MAIL_TRANSPORT` | `console` | Optional | Prints emails to Render logs (`console` only in v1) |
| `DEMO_OWNER_PASSWORD` | `openssl rand -base64 24` (`>= 12` chars) | Needed for `db:seed:demo` | Owner password for **Serene Studio** (`serene-studio`) |
| `DEMO_CLINIC_OWNER_PASSWORD` | `openssl rand -base64 24` (`>= 12` chars) | Needed for `db:seed:demo` | Owner password for **Apex Care Clinic** (`apex-care-clinic`) |
| `DEMO_OWNER_EMAIL` | `demo-salon@bookflow.example` | Optional | Override default owner email for **Serene Studio** |
| `DEMO_CLINIC_OWNER_EMAIL` | `demo-clinic@bookflow.example` | Optional | Override default owner email for **Apex Care Clinic** |

> Render injects `PORT` automatically (`10000` by default); Express binds to `env.PORT` (`4000` locally, `process.env.PORT` on Render).

---

### Service D: Vercel (Next.js Web)

Import the same GitHub repository in Vercel:

- **Root Directory**: `web` *(`/web` has zero workspace imports from `/api` and builds standalone)*
- **Framework Preset**: `Next.js`
- **Install Command**: `npm install` *(Vercel default inside `web/`)*
- **Build Command**: `npm run build` *(runs `next build`)*
- **Output / Start Command**: Managed automatically by Vercel *(no custom start command needed)*
- **Vercel Environment Variables** *(set for Production, and Preview if using preview deployments)*:

| Variable | Value / Example | Notes |
| --- | --- | --- |
| `API_INTERNAL_URL` | `https://<your-render-api-service>.onrender.com` | Public HTTPS URL of your Render API service (read by `web/src/proxy.ts` at runtime) |
| `INTERNAL_PROXY_SECRET` | `<exact same secret as Render API>` | Authenticates `x-forwarded-client-ip` forwarded from Vercel (`x-vercel-forwarded-for`) to Express |

---

## 3. Running Production Demo Seed Safely

BookFlow keeps two separate seed scripts:
- `npm run db:seed` (`api/prisma/seed.ts`): **Development/test only**. Hardcodes `Password123!` and creates sample customers/bookings, so it **refuses to run** when `NODE_ENV=production`.
- `npm run db:seed:demo --workspace=api` ([api/src/scripts/seed-demo.ts](api/src/scripts/seed-demo.ts)): **Production-safe & idempotent**.
  - Reads `DEMO_OWNER_PASSWORD` and `DEMO_CLINIC_OWNER_PASSWORD` exclusively from environment variables (never hardcoded, minimum 12 characters, rejects weak placeholders).
  - Creates **only** the two showcase businesses (**Serene Studio** and **Apex Care Clinic**), their `OWNER` accounts, services, and weekly working hours — **no** public customer accounts or customer booking data.
  - Safe to run multiple times (`upsert` owners & businesses, find-and-update services by name, and only create default weekly hours if none exist yet; only re-hashes passwords when the env password actually changes).

You can also run it once from your local terminal against Neon's Direct URL without putting demo passwords in Render's dashboard:
```bash
DATABASE_URL="<NEON_DIRECT_URL>" DEMO_OWNER_PASSWORD="<strong-random-pw-1>" DEMO_CLINIC_OWNER_PASSWORD="<strong-random-pw-2>" npm run db:seed:demo:dev --workspace=api
```

---

## 4. Production Security Checklist

- Serve both Web (Vercel) and API (Render) over **HTTPS** so `HttpOnly; SameSite=Lax; Secure` session and CSRF cookies stay encrypted in transit.
- `api/src/config/env.ts` (`parseEnv`) automatically rejects known placeholder secrets from `.env.example` and rejects `SESSION_SECRET === CSRF_SECRET` when `NODE_ENV=production`.
- `web/src/proxy.ts` dynamically resolves `API_INTERNAL_URL` at request time (`NextResponse.rewrite`) and stamps `x-internal-proxy-secret` + `x-forwarded-client-ip` after stripping untrusted client headers, isolating rate limits per end-user IP behind Vercel & Render load balancers.
- Keep `RUN_WORKER=false` (the default) whenever you deploy a dedicated background worker (`npm run start:worker`) on a non-sleeping environment; use `RUN_WORKER=true` only when hosting API + worker in a single process (such as Render Free).
- Before accepting real end users, replace `MAIL_TRANSPORT=console` with a real SMTP/API provider in `api/src/lib/mailer.ts` and configure SPF/DKIM/DMARC records.

---

## 5. Free-Tier Hosting Limitations (Verify Provider Pricing Pages Before Deploying)

| Service | Published Free / Hobby Limits | Impact on BookFlow |
| --- | --- | --- |
| **Render Free Web Service (API)** | 512 MB RAM, 0.1 CPU, **750 free instance hours/month** total across free web services; **spins down after 15 minutes of inactivity**; no paid Pre-Deploy step or free interactive Shell; no free standalone background worker service | First API request after idle takes **~30–60s cold start** (may look like an initial delay when loading `/businesses` or logging in). Because `RUN_WORKER=true` shares the web process, **the email worker & 60s reminder recovery sweep also pause whenever Render sleeps**, so 24-hour reminders do not run while idle and only catch up when the web service wakes on traffic. |
| **Neon Free (PostgreSQL 16)** | **0.5 GB storage per branch** (100 CU-hours/month compute, scales from 0.25–2 CU, 5 GB egress/mo), **scales to zero after 5 minutes of inactivity** | Adds ~1–3s DB wake latency on the first query after idle; 0.5 GB is plenty for demo schedules but not large archival traffic. Supports `btree_gist`. |
| **Render Key Value Free (Redis 7)** | **25 MB RAM**, **50 concurrent connections**, **no disk persistence on Free tier** | Sufficient for demo sessions and BullMQ queues (~4 connections per API+worker instance), **but restarting/redeploying or memory eviction clears Redis sessions (users must log back in), rate-limit counters, and un-delivered email jobs**. Confirmed bookings stay safe in Neon, and due reminders (<24h) recover when the worker runs. |
| **Vercel Hobby (Next.js Web)** | Non-commercial/personal hobby use; 100 GB bandwidth/mo, 1M edge requests/100k+ serverless limits | Commercial SaaS usage requires Vercel Pro. Long cold API wakes on Render can cause initial `/api/*` proxy timeouts if Vercel's function timeout is exceeded during a rare simultaneous Neon + Render cold wake — retrying the request succeeds immediately once warm. |
