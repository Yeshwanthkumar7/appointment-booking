# BookFlow Deployment Guide

This guide covers deploying all five runtime components of BookFlow to production:

1. **Web** (`/web` — Next.js App Router)
2. **API** (`/api` — Express HTTP server)
3. **Worker** (`/api` — BullMQ background email worker)
4. **PostgreSQL 16+** (with `btree_gist` extension support)
5. **Redis 7+** (sessions + BullMQ queue)

---

## 1. Production Build & Start Commands

Build all workspaces from the repository root:

```bash
npm ci
npm run db:generate --workspace=api
npm run build
```

Run each process independently:

| Component | Command | Notes |
| --- | --- | --- |
| Database Migration | `npm run db:deploy --workspace=api` | Run once per deploy before starting API/Worker. Never run `db:seed` in production. |
| API Server | `npm start --workspace=api` | Runs `node dist/server.js` on `$PORT` (default `4000`). |
| Background Worker | `npm run start:worker` | Runs `node dist/worker.js` (processes BullMQ emails & reminder recovery). |
| Next.js Web | `npm run start --workspace=web` | Runs Next.js server on `$PORT` (default `3000`) and proxies `/api/*` to `API_INTERNAL_URL`. |

---

## 2. Production Environment Variables

Configure these securely in your hosting provider's secret manager (never commit `.env` files):

### Shared / API & Worker
| Variable | Example / Requirement |
| --- | --- |
| `NODE_ENV` | `production` (enables `Secure` cookies and blocks `db:seed`) |
| `PORT` | `4000` (or platform-assigned port) |
| `DATABASE_URL` | `postgresql://user:pass@host:5432/apbooking?sslmode=require` |
| `REDIS_URL` | `rediss://default:pass@host:6379` (TLS recommended for managed Redis) |
| `WEB_ORIGIN` | `https://your-domain.com` |
| `SESSION_SECRET` | `>= 32` random bytes (`openssl rand -hex 32`) |
| `CSRF_SECRET` | `>= 32` random bytes (distinct from `SESSION_SECRET`) |
| `INTERNAL_PROXY_SECRET` | `>= 32` random bytes (must match on **both** Web and API) |
| `TRUSTED_PROXY_IPS` | Optional comma-separated reverse proxy IPs (if an edge proxy sits between Next.js and API) |
| `MAIL_FROM` | `BookFlow <no-reply@your-domain.com>` |
| `MAIL_TRANSPORT` | Replace `console` with an SMTP/API transport in `api/src/lib/mailer.ts` |

### Web (`/web`)
| Variable | Example / Requirement |
| --- | --- |
| `API_INTERNAL_URL` | Private or HTTPS origin of the Express API (e.g. `https://api.your-domain.com` or internal service URL `http://api.internal:4000`) |
| `INTERNAL_PROXY_SECRET` | Exact same value as on API so `web/src/middleware.ts` authenticates proxied client IPs |

---

## 3. Production Security Checklist

- Serve both Web and API over **HTTPS** so `HttpOnly; SameSite=Lax; Secure` session and CSRF cookies are encrypted in transit.
- `api/src/config/env.ts` (`parseEnv`) automatically rejects known placeholder secrets from `.env.example` and rejects `SESSION_SECRET === CSRF_SECRET` when `NODE_ENV=production`.
- `web/src/proxy.ts` dynamically resolves `API_INTERNAL_URL` at request time (using `NextResponse.rewrite`) and stamps `x-internal-proxy-secret` + `x-forwarded-client-ip` after stripping untrusted client headers, so client IP rate limiting works even when an external hosting load balancer sits between Next.js and Express.
- Keep `API` private (VPC/internal network) or behind a firewall if possible; even if reachable publicly, `INTERNAL_PROXY_SECRET` prevents `X-Forwarded-For` / `x-forwarded-client-ip` rate-limit spoofing.
- Verify PostgreSQL role permissions allow `CREATE EXTENSION IF NOT EXISTS btree_gist;` when running the initial migrations (managed PostgreSQL providers like Neon, Supabase, Render, and Railway support `btree_gist`).
- Do **not** run `npm run db:seed` in production (it explicitly throws when `NODE_ENV=production`).
- Add a real SMTP/API mail transport (Nodemailer, Resend, Postmark, or SES) and configure SPF/DKIM/DMARC DNS records for your domain before enabling live user sign-ups.

---

### Safe Demo Data Strategy in Production (Without Public Privileged Passwords)

Never seed an `OWNER` (or admin) account with a hardcoded or publicly documented password in production:

1. **Operator-Provisioned Showcase Account (Recommended for Portfolio Demos)**:
   - Provision the showcase owner via a one-off bootstrap script or environment-injected credentials (`DEMO_OWNER_EMAIL` + a high-entropy random password generated at deploy time via `crypto.randomBytes(24).toString('base64url')`), or create the owner via `/register` with your private email/password.
   - Public visitors can still browse the showcase business, view services, and inspect live 15-minute slots **without logging in**, or register their own customer account to test booking.
2. **Scoped, Ephemeral Customer Demo (If One-Click Demo Login Is Wanted)**:
   - If you add a one-click demo button later, gate it behind `ENABLE_PUBLIC_DEMO=true`, restrict it strictly to a `CUSTOMER` role (or a dedicated isolated sandbox business with rate limiting and scheduled reset/cleanup), and generate per-session/per-sandbox credentials rather than sharing a single privileged `OWNER` password across visitors.

---

## 4. Free & Low-Cost Hosting Options (Current Limits)

No deployment or paid plan is provisioned automatically. Below are common hosting combinations and their published free/trial limits (verify provider pricing pages before deploying):

| Service | Role | Free / Trial Limits | Important Caveats |
| --- | --- | --- | --- |
| **Vercel (Hobby)** | Next.js Web | 100 GB bandwidth/mo, 1M serverless invocations/mo, 300s max duration | Strictly non-commercial on Hobby; pauses project if monthly bandwidth is exceeded. |
| **Neon (Free)** | PostgreSQL 16 | 1 GB storage/project, 100 CU-hours/mo, 5 GB egress/mo, up to 2 CU autoscale | Scales to zero after 5 min idle (cold starts on wake); supports `btree_gist`. |
| **Supabase (Free)** | PostgreSQL | 2 active projects, 500 MB DB storage, 5 GB egress/mo | **Pauses after 7 days of inactivity**; no automated backups on free tier. |
| **Upstash Redis (Free)** | Redis 7 | 500,000 commands/mo, 250 MB data size, 200 GB bandwidth/mo | BullMQ polling/idle workers consume Redis commands continuously — a constant-polling BullMQ worker can burn through 500k commands/mo quickly; monitor command usage or use a low-cost dedicated Redis instance for workers. |
| **Redis Cloud (Free)** | Redis 7 | 30 MB memory, 100 ops/sec, 30 concurrent connections, 5 GB bandwidth/mo | Tight 30 MB / 30-connection cap; no replication. |
| **Render (Free)** | API / Web / Postgres | Web services: 512 MB RAM; Free Postgres: 1 GB storage, 256 MB RAM, 100 connections | Web services spin down after 15 min idle (~30–50s cold start). **Free Postgres expires 30 days after creation.** Background workers generally require a paid instance. |
| **Railway (Free / Trial)** | API + Worker + DBs | 30-day trial with $5 one-time credit (up to 2 vCPU / 1 GB RAM/service); Free plan gives $5/mo credit on up to 3 micro services (1 vCPU / 0.5 GB RAM) | Services sleep after 5–10 min outbound inactivity; once the $5 monthly allowance runs out, services stop until the next cycle or upgrade. |
| **Fly.io (Free Plan)** | Containers (API + Worker) | $5/mo recurring usage credit (credit card required on file), up to 3 small shared-CPU Machines | Usage beyond $5/mo triggers pay-as-you-go billing or stops machines. |

### Recommended Practical Portfolio Setup
- **Lowest-friction all-in-one (low-cost ~\$5–\$10/mo)**: Deploy **API**, **Worker**, **PostgreSQL**, and **Redis** together on **Railway** or **Render** (private networking, zero BullMQ command-metering surprises), and deploy **Web** on **Vercel** (pointing `API_INTERNAL_URL` to your API URL).
- **Important note on BullMQ + Serverless Redis**: BullMQ workers maintain persistent blocking Redis connections and periodic checks. For anything beyond quick demos, prefer a standard non-metered Redis instance (Docker VPS, Railway Redis, or Render Key Value) rather than per-command serverless Redis free tiers.
