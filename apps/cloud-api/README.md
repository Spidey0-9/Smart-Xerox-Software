# Smart Xerox — Cloud API (Phase 2)

Express + TypeScript backend for multi-tenant shop administration,
anonymous customer submissions, job lifecycle management and the
outbound desktop WebSocket channel. Backed by Supabase PostgreSQL
(service_role, server-only), a private Supabase Storage bucket, and the
existing `@smart-xerox/authz` / `@smart-xerox/validation` /
`@smart-xerox/shared-types` packages (reused unchanged).

Full references: [`docs/api.md`](../../docs/api.md) ·
[`docs/security.md`](../../docs/security.md) ·
[`supabase/migrations/README.md`](../../supabase/migrations/README.md)

## Run locally

Prerequisites (repo root): Node ≥ 20, pnpm ≥ 9, and a Supabase project
(local `supabase start` or hosted) with the Phase 2 migration applied.

```powershell
cd smart-xerox
pnpm install

# 1. Build shared packages (@smart-xerox/authz etc. are consumed from dist)
pnpm build:packages

# 2. Configure environment (server-only secrets — never commit .env)
Copy-Item .env.example .env   # then fill SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
                              # ANONYMOUS_UPLOAD_TOKEN_SECRET (>= 32 chars), ...

# 3. Apply database migrations to your Supabase project
supabase db push              # or: supabase migration up

# 4. Run the cloud API (dev: tsx watch) — independently runnable
pnpm dev:cloud-api            # http://localhost:4000  (GET /health)

#    Production-style: 
pnpm build:cloud-api
pnpm --filter @smart-xerox/cloud-api start
```

The server **fails fast** with a clear error if required production
configuration (Supabase URL/service key, token secret) is missing —
there is no in-memory production fallback.

## Commands

| Command (repo root) | What |
| --- | --- |
| `pnpm dev:cloud-api` | Dev server with watch (`tsx watch src/index.ts`) |
| `pnpm build:cloud-api` | `tsc -p tsconfig.build.json` → `dist/` |
| `pnpm --filter @smart-xerox/cloud-api typecheck` | Strict typecheck (src + tests) |
| `pnpm --filter @smart-xerox/cloud-api test` | Vitest suite (mocked Supabase fakes) |
| `pnpm typecheck` / `pnpm test` | Whole monorepo (unchanged commands) |

## Environment variables (server-only)

See repo-root `.env.example` for the annotated template. Summary:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SUPABASE_URL` | yes | — | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | — | Server-only service-role key (RLS bypass; never expose to frontend/desktop) |
| `SUPABASE_ANON_KEY` | no | — | Reserved for clients using RLS (cloud-api itself uses service_role) |
| `ANONYMOUS_UPLOAD_TOKEN_SECRET` | yes | — | HMAC secret for anonymous upload tokens, ≥ 32 chars |
| `ANONYMOUS_UPLOAD_TOKEN_TTL_SECONDS` | no | `600` | Upload token TTL (hard cap 900 enforced by authz) |
| `SUPABASE_STORAGE_BUCKET` | no | `customer-documents` | Private bucket for customer files |
| `SIGNED_URL_TTL_SECONDS` | no | `300` | Signed download URL TTL (1–900) |
| `MAX_UPLOAD_FILE_SIZE_MB` | no | `25` | Per-file upload limit |
| `MAX_FILES_PER_SUBMISSION` | no | `10` | Files per anonymous submission |
| `CLOUD_API_PORT` / `PORT` | no | `4000` | Listen port |
| `CLOUD_API_HOST` | no | `0.0.0.0` | Listen host |
| `CLOUD_API_BASE_URL` | no | `http://localhost:4000` | Public base URL (docs/scripts) |
| `CUSTOMER_WEB_BASE_URL` | no | `http://localhost:5174` | Customer web origin (QR codes) |
| `CORS_ORIGINS` | no | `http://localhost:5174,http://localhost:5173` | CORS allow-list (comma-separated) |
| `SUPER_ADMIN_MFA_REQUIRED` | no | `true` | Documented policy flag; enforcement is via authz `mfaVerified` (`aal2`) |
| `PUBLIC_RATE_LIMIT_PER_MINUTE` | no | `30` | Per-IP limit for `/api/public` |
| `ADMIN_RATE_LIMIT_PER_MINUTE` | no | `600` | Per-IP limit for admin/desktop/login |

## Tests

```powershell
pnpm --filter @smart-xerox/cloud-api test
```

41 tests cover: anonymous submissions, invalid/expired/cross-shop upload
tokens, suspended shops, oversize/spoofed/unsupported files, duplicate
submissions (idempotency), unauthorized & MFA-less admin actions,
shop-admin provisioning rules, deactivation, cross-shop job access,
approval-vs-queue separation, print attempts (exactly-once), failure/
re-queue, print settings, signed download URLs, device registration/
heartbeat/revocation, WebSocket heartbeat/ack/job_status, and desktop
reconnection replay. One additional **live Supabase** test is gated
behind `SUPABASE_INTEGRATION_TEST=1` + real env vars (skipped otherwise).

## Layout

```text
src/
  index.ts               production bootstrap (Supabase clients, fail-fast config)
  app.ts                 Express app factory (injectable deps for tests)
  config.ts              env loading + validation
  auth.ts                Supabase Auth verification, principal building, device auth
  audit.ts               audit helpers on top of @smart-xerox/authz
  repository.ts          persistence interfaces (CloudRepository) + records
  supabase-repository.ts production repository (PostgreSQL + atomic RPCs)
  storage.ts             private storage boundary (signed URLs)
  realtime.ts            desktop WebSocket hub (heartbeat/ack/replay)
  job-service.ts         validated, idempotent job transitions
  routes/public.ts       anonymous shop/token/submission/status
  routes/admin-shops.ts  shops, config, subscriptions, accounts, audit-logs
  routes/jobs.ts         admin job lifecycle + print settings + previews
  routes/devices.ts      device registration (admin) + desktop REST channel
tests/
  fakes.ts               TEST-ONLY in-memory doubles (never used in prod)
  helpers.ts             world builder (seeded shops/accounts, real HTTP server)
  *.test.ts              suites listed above
```
