# BookFlow — Full-Stack Appointment Booking Platform

BookFlow is a full-stack appointment scheduling platform built for **salons, clinics, and tutors**. Customers can browse businesses and inspect real-time 15-minute availability in each business's local timezone without logging in, then sign in to book, reschedule, or cancel appointments. Business owners manage their profile, services, weekly working hours, and daily/weekly schedules from a dedicated dashboard.

---

## Tech Stack

- **Monorepo**: npm workspaces (`/web` and `/api`)
- **Frontend (`/web`)**: Next.js 16 (App Router + `proxy.ts`), React 19, TypeScript, Tailwind CSS v4
- **Backend (`/api`)**: Node.js, Express, TypeScript, Prisma ORM, Zod v4 validation, Luxon (IANA timezones)
- **Database & Concurrency**: PostgreSQL 16 with `btree_gist` exclusion constraint
- **Sessions & Background Jobs**: Redis 7, BullMQ worker process
- **Security**: Argon2id password hashing, Redis-backed HTTP-only `SameSite=Lax` cookies, signed double-submit CSRF tokens, Helmet, IP-aware rate limiting
- **Testing**: Vitest 5 + Supertest against an isolated `apbooking_test` database

---

## Architecture Diagram

```mermaid
flowchart LR
  Browser["Browser (Customer / Owner)"] -->|"Same-origin /api/* + cookies"| NextProxy["Next.js Web (:3000)\nApp Router + Rewrite & Proxy Middleware"]
  NextProxy -->|"x-internal-proxy-secret + X-Forwarded-For"| API["Express API (:4000)\nAuth, Slots, Bookings"]
  API -->|"Prisma + SELECT FOR UPDATE\n+ btree_gist Exclusion"| Postgres[("PostgreSQL 16 (:5432)")]
  API -->|"Sessions & BullMQ Jobs"| Redis[("Redis 7 (:6379)")]
  Worker["BullMQ Worker Process\n(api/src/worker.ts)"] -->|"Consumes jobs & recovers reminders"| Redis
  Worker -->|"Reads & claims reminder_sent_at"| Postgres
  Worker -->|"Dev: Console / Prod: SMTP or API"| Mailer["Email Transport"]
```

---

## Local Setup

### Prerequisites
- Node.js `22+` (tested on `v24.19.0`) and npm `10+`
- Docker Desktop (for local PostgreSQL 16 and Redis 7)

### 1. Clone and configure environment
```bash
git clone <your-repo-url>
cd APBooking
cp .env.example .env
```

> **Windows PowerShell**: `Copy-Item .env.example .env`

Review `.env` if you want to customize ports or secrets. Never commit `.env` to Git.

### 2. Start PostgreSQL and Redis
```bash
docker compose up -d
```

### 3. Install dependencies, run migrations, and seed demo data
```bash
npm install
npm run db:generate --workspace=api
npm run db:deploy --workspace=api
npm run db:seed
```

### 4. Start the API, Web, and Worker processes
Run these in three separate terminals:

```bash
# Terminal 1 — Express API (http://localhost:4000)
npm run dev:api

# Terminal 2 — Next.js Web App (http://localhost:3000)
npm run dev:web

# Terminal 3 — BullMQ Email Worker (prints emails to console in development)
npm run dev:worker
```

Open `http://localhost:3000` in your browser.

---

## Demo Accounts (Development Only)

Running `npm run db:seed` creates demo accounts (refused automatically when `NODE_ENV=production`):

| Role | Email | Password | Business / Notes |
| --- | --- | --- | --- |
| `OWNER` | `owner@bookflow.local` | `Password123!` | **Serene Studio** (`serene-studio`, Salon, `Asia/Kolkata`) |
| `OWNER` | `clinic-owner@bookflow.local` | `Password123!` | **Apex Care Clinic** (`apex-care-clinic`, Clinic, `Asia/Kolkata`) |
| `CUSTOMER` | `customer@bookflow.local` | `Password123!` | Sample upcoming & completed bookings |

---

## Running Tests, Lint, and Production Builds

Tests automatically provision and migrate an isolated `apbooking_test` PostgreSQL database and Redis DB `/1` (`TEST_DATABASE_URL` / `TEST_REDIS_URL`) so development data in `apbooking` is untouched.

```bash
# Run full Vitest + Supertest suite
npm test

# Lint Next.js + typecheck Express API
npm run lint

# Build API, Worker, and Next.js production bundles
npm run build
```

---

## API Reference

All mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require a valid `apb_csrf` cookie and matching `x-csrf-token` header from `GET /api/auth/csrf`. Errors consistently return `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

### Health & Auth
| Method | Path | Auth / Role | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Database & Redis connectivity status |
| `GET` | `/api/auth/csrf` | Public | Issues signed CSRF cookie + token |
| `POST` | `/api/auth/register` | Public (rate-limited) | Register as `OWNER` or `CUSTOMER`, starts session |
| `POST` | `/api/auth/login` | Public (rate-limited) | Authenticate, rotates session ID |
| `POST` | `/api/auth/logout` | Public | Deletes Redis session & clears cookie |
| `GET` | `/api/auth/me` | Authenticated | Current user profile |

### Businesses, Services & Availability
| Method | Path | Auth / Role | Description |
| --- | --- | --- | --- |
| `GET` | `/api/businesses` | Public | List/search businesses (`?q=&category=`) |
| `GET` | `/api/businesses/:slug` | Public | Business details, active services & hours |
| `GET` | `/api/businesses/:slug/availability` | Public | Weekly working hours |
| `GET` | `/api/businesses/:slug/slots` | Public | Open 15-min slots (`?serviceId=&date=YYYY-MM-DD[&excludeBookingId=]`) |
| `GET` | `/api/businesses/me` | `OWNER` | Owner's business, all services & hours |
| `POST` | `/api/businesses` | `OWNER` | Create business (one per owner) |
| `PATCH` | `/api/businesses/me` | `OWNER` | Update own business settings |
| `POST` | `/api/services` | `OWNER` | Create service |
| `PATCH` | `/api/services/:id` | `OWNER` (owner check) | Update own service |
| `DELETE` | `/api/services/:id` | `OWNER` (owner check) | Deactivate service (`active = false`) |
| `PUT` | `/api/availability` | `OWNER` | Replace weekly working hours (preserves bookings) |

See [DEPLOYMENT.md](DEPLOYMENT.md) for the full free-tier cloud deployment guide (**Vercel + Render Free Web Service + Neon PostgreSQL + Render Key Value**), including `RUN_WORKER=true`, pooled vs. direct Neon connection strings, automated Render Free migrations without a paid pre-deploy step, and `npm run db:seed:demo --workspace=api`.

### Bookings
| Method | Path | Auth / Role | Description |
| --- | --- | --- | --- |
| `GET` | `/api/bookings` | Authenticated | Customer's own bookings or owner's business bookings (`?status=&date=&from=&to=`) |
| `GET` | `/api/bookings/:id` | Owner or Customer | View own/business booking |
| `POST` | `/api/bookings` | `CUSTOMER` | Create confirmed booking (`409` on slot conflict) |
| `PATCH` | `/api/bookings/:id/reschedule` | `CUSTOMER` (owner check) | Move confirmed booking (`>= 2h` cutoff, active service, resets `reminder_sent_at`) |
| `PATCH` | `/api/bookings/:id/cancel` | Customer (`>= 2h`) or Owner | Cancel confirmed booking |
| `PATCH` | `/api/bookings/:id/complete` | `OWNER` (owner check) | Mark confirmed booking completed after `ends_at` |

---

## Key Design Decisions

1. **UTC Storage + Business Timezone Math**:
   - All timestamps are persisted as PostgreSQL `timestamptz` in UTC (`starts_at`, `ends_at`).
   - Slot generation, 15-minute grid validation, and day/week boundary queries convert `YYYY-MM-DD` dates in `business.timezone` (default `Asia/Kolkata`) to exact UTC intervals via Luxon. The frontend uses `Intl.DateTimeFormat(..., { timeZone })` so times always display in the business's timezone regardless of the browser's clock.
2. **Two-Layer Double-Booking & Concurrency Protection**:
   - **Booking creation & rescheduling** revalidate working hours, 15-minute alignment, past times, active service status, and overlaps inside a transaction, backed by a PostgreSQL `btree_gist` exclusion constraint (`EXCLUDE USING gist (business_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'confirmed')`) so simultaneous requests yield one `201`/`200` winner and `409 Conflict` for losers while allowing adjacent `[)` back-to-back bookings.
   - **State transitions** (`reschedule`, `cancel`, `complete`) acquire a row-level `SELECT ... FOR UPDATE` lock inside `prisma.$transaction` so simultaneous updates serialize and never revive a cancelled booking.
3. **Same-Origin Cookie Proxy & Safe IP Rate Limiting**:
   - Next.js `proxy.ts` (`NextResponse.rewrite`) and `next.config.ts` proxy `/api/:path*` to the Express API at runtime so `httpOnly`, `SameSite=Lax` cookies stay first-party and `API_INTERNAL_URL` can be configured per environment after build.
   - `web/src/proxy.ts` strips untrusted headers and stamps `INTERNAL_PROXY_SECRET` plus `x-forwarded-client-ip`. Express disables blind `trust proxy` and uses `resolveClientIp()` so direct callers cannot spoof headers while users behind Next.js and hosting load balancers retain isolated rate-limit buckets.
4. **Resilient Queueing & Idempotent Reminders**:
   - Booking mutations commit to PostgreSQL first and enqueue BullMQ jobs in a non-blocking `try/catch` so temporary Redis/email failures never block bookings.
   - Reminder jobs carry `expectedStartsAt`, re-verify `status === 'confirmed'` and start time in PostgreSQL, cancel/replace deterministic `reminder-<bookingId>` jobs on reschedule/cancel, and run a periodic recovery sweep.

---

## Known Limitations

1. **Worker Hard-Crash Window on Reminder Delivery (At-Most-Once Claim)**:
   - To prevent duplicate reminders across concurrent workers, retries, and restarts, `processEmailJob()` atomically sets `reminder_sent_at` in PostgreSQL **before** calling `transport.send()`.
   - If `transport.send()` throws a normal JavaScript error, the `catch` block resets `reminder_sent_at` back to `null` so BullMQ retries or `recoverDueReminders()` can deliver it.
   - **However**, if the worker process suffers an uncatchable hard crash (`SIGKILL`, OOM kill, or sudden power loss) **after** `reminder_sent_at` is written to PostgreSQL and **before** the email finishes sending, `reminder_sent_at` remains set and that single reminder will not be retried automatically.
   - *Production improvement*: Record an `email_deliveries` outbox row (`pending` → `sent`) or use a transactional email provider's `Idempotency-Key` (`reminder-<bookingId>-<startsAt>`) so `reminder_sent_at` is only finalized on confirmed provider acceptance without risking duplicates.
2. **Real Email Delivery Setup**:
   - Currently `MAIL_TRANSPORT=console` prints emails to stdout for local development and portfolio demos.
   - Real production email delivery requires plugging an SMTP transport (e.g., Nodemailer) or transactional API SDK (Resend, Postmark, SendGrid, AWS SES) into `api/src/lib/mailer.ts`, configuring provider API keys/SMTP credentials via environment variables, and verifying SPF/DKIM/DMARC records on the sender domain.
3. **Single Provider per Business & V1 Scope**:
   - Each business has one provider schedule; multi-staff calendars, online payments, and live WebSocket push updates are out of scope for v1.
4. **Free-Tier Demo Hosting Constraints (Vercel + Render Free + Neon + Render Key Value)**:
   - **Cold starts & sleeping worker**: Render Free Web Services sleep after 15 minutes of inactivity (~30–60s wake time) and Neon Free Postgres scales to zero after 5 minutes (~1–3s wake time). When running the embedded worker (`RUN_WORKER=true`) inside Render Free instead of a dedicated paid worker (`RUN_WORKER=false`), BullMQ job processing and reminder sweeps sleep whenever the web service is idle and catch up when HTTP traffic wakes the instance.
   - **Ephemeral free Redis**: Render Key Value Free provides 25 MB RAM / 50 connections with no persistence, so Redis restarts wipe active sessions (users log in again) and queued jobs; booking rows remain durable in Neon and due reminders (<24h) recover on worker startup.
   - **Demo privacy & email notice**: The web app displays `"Demo project. Please don't enter real personal details. Emails are not sent."`, and production demo seeding (`npm run db:seed:demo --workspace=api`) requires operator-supplied environment passwords (`DEMO_OWNER_PASSWORD`, `DEMO_CLINIC_OWNER_PASSWORD`) instead of hardcoded passwords. See [DEPLOYMENT.md](DEPLOYMENT.md) for exact commands and limits.
