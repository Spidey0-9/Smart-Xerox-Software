# Smart Xerox — Phase 3 Integration Verification

Customer-to-desktop workflow: **scan QR → browser upload → cloud →
desktop notification → verified local download → Incoming Requests**.

## Milestone 1 — Live backend verification

### Exact blocker for hosted/local Supabase
- No `.env` exists; `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are not set in the environment.
- `supabase start` (CLI 2.109.1) fails: *"Docker Desktop is a prerequisite… `open //./pipe/docker_engine: The system cannot find the file specified`"* — Docker Desktop is not installed/running and there is no `supabase/config.toml` or linked project in the repo.
- Therefore migrations were **not** applied to a Supabase instance and the gated live test (`SUPABASE_INTEGRATION_TEST=1`) remains skipped. This is **not** reported as live-verified.

### What was executed instead (real PostgreSQL)
`apps/cloud-api/tests/migration-pglite.test.ts` executes the exact
`20260101000000_phase2_foundation.sql` on a real PostgreSQL engine
(PGlite/WASM) with only Supabase stubs added (roles `anon`/`authenticated`/
`service_role`, `storage.buckets` table). Verified, all passing:

- All 10 tables created (`shops`, `user_accounts`, `subscriptions`,
  `registered_devices`, `print_jobs`, `job_files`, `print_settings`,
  `print_attempts`, `job_events`, `audit_logs`).
- RLS enabled on every table; **zero** permissive policies (deny-by-default
  for anon/authenticated, as designed).
- `customer-documents` bucket row exists with `public = false`.
- Indexes (`uq_print_jobs_shop_idempotency`, `uq_job_events_job_idempotency`,
  shop/status listings, …) and unique constraints (`shops.slug`,
  `print_jobs.job_reference`) present.
- CHECK constraints reject bad statuses and ADMIN-without-shop /
  SUPER_ADMIN-with-shop bindings.
- RPCs run end-to-end: `create_shop_atomic`, `create_submission_atomic`
  (incl. idempotent replay returning the same job), and
  `transition_job_atomic` (valid transition, idempotent replay,
  stale-status `STATUS_CONFLICT`).

To verify against real Supabase later: install Docker Desktop (or link a
hosted project), `supabase start` (or `supabase link` + `supabase db push`),
set `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, then
`SUPABASE_INTEGRATION_TEST=1 pnpm --filter @smart-xerox/cloud-api test`.

## Milestones 2–6 — implementation status

- **Desktop auth (M2)**: Settings pairing form → `POST /api/auth/login`
  (server resolves role/shop from `user_accounts`) → device registration →
  session persisted in SQLite with the device secret protected by Electron
  `safeStorage` (fallback `plain:` only outside Electron). Logout = Unpair
  (clears session). If the cloud rejects device credentials (401/403 on WS
  upgrade), the desktop now stops reconnecting and shows a "re-pair required"
  status instead of looping forever (`sessionRejected` in
  `cloud-sync-service.ts`). Only `SUPER_ADMIN`/`ADMIN` are authenticated
  roles; customers stay anonymous.
- **QR code (M3)**: desktop fetches the shop profile from the authenticated
  backend (`GET /api/desktop/shop` with device credentials) and renders a
  real QR (SVG) for `{CUSTOMER_WEB_BASE_URL}/s/{slug}` — no hardcoded shop
  IDs/URLs. Download SVG and **Print QR Poster** (hidden-window print of
  just the poster) are available. See screenshot below.
- **Customer web (M4)**: mobile-first, no login/registration, multi-file
  selection (PDF/JPG/JPEG/PNG/DOC/DOCX), client validation, remove files,
  XHR upload progress, unique job reference confirmation, clear errors.
- **Realtime (M5)**: persistent outbound WebSocket, device auth, incoming-job
  notification + OS desktop notification, automatic download with SHA-256 +
  signature verification, SQLite persistence, duplicate protection
  (idempotency + ingest dedupe), exponential-backoff reconnection, and
  pending-job replay on reconnect (REST pull + WS `pending_jobs`).
- **Incoming interface (M6)**: SQLite-backed list/detail with job reference,
  submission time, filenames, file sizes, page counts, customer info, source
  and status; PDF (pdf.js) and image preview from verified local files via a
  containment-checked main-process preview service. Printing is **not**
  started automatically (and the spooler engine remains Phase 4).

## Milestone 7 — End-to-end test (executed)

Gated Vitest E2E (`apps/desktop/src/main/services/phase3-e2e.test.ts`,
engine in `phase3-e2e.engine.mts`) drives the **production** code paths:
real cloud-api HTTP/WS server, real desktop `LiveCloudSyncService` +
SQLite + downloader, real Edge browser uploading through the built
customer-web UI (CDP `DOM.setFileInputFiles`), and the real Electron GUI
(screenshots via CDP). The only substituted boundary is Supabase
(repository/storage/auth test doubles with signed URLs served over real
HTTP) because of the Docker blocker above.

**Result: 28/28 checks passed**, including: login + device registration,
WS connect, invalid token (401), browser upload → confirmation with job
reference, desktop ingestion + OS-level persistence, per-file SHA-256 match
against uploaded bytes, duplicate submission dedupe, suspended-shop 403,
Electron Incoming view showing the browser job, QR view showing the shop
upload URL, and jobs surviving a full process restart (new DB connection
sees both jobs).

Screenshots (`docs/phase3-screenshots/`, captured during the run):

- `customer-upload-mobile.png` — mobile upload page for "Campus Xerox".
- `customer-confirmation-mobile.png` — "Documents Sent!" with job reference.
- `desktop-incoming-requests.png` — Electron Incoming Requests with both
  jobs, PDF preview rendered, "SHA-256 Verified", Cloud: Connected.
- `desktop-qr-code.png` — QR Code Management with scannable shop QR,
  slug/tenant ID, Download SVG + Print QR Poster.
- `desktop-dashboard.png` — Electron dashboard after pairing.

### Reproduce

```powershell
cd smart-xerox
pnpm install
pnpm build:packages

# API must listen on 4000 (customer-web default) for the browser step.
$env:VITE_CLOUD_API_BASE_URL='http://127.0.0.1:4000'
pnpm --filter @smart-xerox/customer-web build
pnpm --filter @smart-xerox/desktop build

$env:PHASE3_E2E='1'
pnpm --filter @smart-xerox/desktop exec vitest run src/main/services/phase3-e2e.test.ts
# Screenshots land in docs/phase3-screenshots/
```

Ports used by the harness: API 4000, storage 4111, customer-web 4174,
Edge CDP 9222, Electron CDP 9229. Leftover harness browsers are cleaned by
profile-marker matching before each run.

## Remaining issues

1. **Live Supabase unverified** (Docker absent, no hosted project/env) —
   run the gated Supabase test + `supabase db push` in an environment with
   Docker Desktop or a linked hosted project before production deploy.
2. Expired anonymous tokens and cross-shop isolation are covered by the
   cloud-api unit suite (`tests/public-submissions.test.ts`, `admin.test.ts`)
   rather than the browser harness; network-disconnection/reconnection is
   covered at the WS layer (`devices-ws.test.ts` + desktop backoff logic).
3. MFA enrolment/step-up UX for SUPER_ADMIN (API enforces `aal2`; enrolment
   screens pending), and the Windows printing engine (Phase 4) are out of
   scope for this milestone.
