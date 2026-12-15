# Smart Xerox

**QR-Based Document Submission & Automated Print Management System** for Xerox and photocopy shops.

`CUSTOMER INPUT → CLOUD TRANSFER → OWNER APPROVAL → LOCAL PRINTING → PHYSICAL OUTPUT`

---

## Project Structure

```text
smart-xerox/
  apps/
    desktop/          # Electron + React + TypeScript + Vite + Tailwind + SQLite + Realtime Sync
    customer-web/     # Mobile-first anonymous customer document upload website (Vite + React)
    cloud-api/        # Express + TypeScript + Supabase + WebSocket DeviceHub + @smart-xerox/authz
  packages/
    shared-types/     # Domain models, role/permission vocabulary, job state machine, IPC & cloud types
    authz/            # Server-only RBAC, MFA enforcement, tenant isolation & anonymous HMAC tokens
    validation/       # Zod runtime schemas & binary magic-byte file signature validators
    ui/               # Shared Tailwind React UI primitives
  supabase/
    migrations/       # Versioned PostgreSQL migrations, atomic RPCs, RLS & private Storage bucket
  docs/
    architecture.md   # Architecture & security boundary reference
  package.json
  pnpm-workspace.yaml
  .env.example
```

---

## Prerequisites

- **Windows 10 / 11** (64-bit)
- **Node.js** `>= 20.0.0` (verified on Node `v24.15.0`)
- **pnpm** `>= 9.0.0` (verified on `pnpm 10.34.10`)
- **Supabase Project** (PostgreSQL + Auth + private Storage bucket) for running `apps/cloud-api` in production

---

## Environment Configuration

Copy `.env.example` to `.env` and populate your Supabase and server secrets (never commit `.env`):

```powershell
Copy-Item .env.example .env
```

Required for `apps/cloud-api` (server-only — NEVER ship to desktop or customer-web):
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `ANONYMOUS_UPLOAD_TOKEN_SECRET` (min. 32 chars)
- `CUSTOMER_WEB_BASE_URL` (default `http://localhost:5174`), `CORS_ORIGINS`

Optional for `apps/customer-web`:
- `VITE_CLOUD_API_BASE_URL` (default `http://localhost:4000`)

Optional for `apps/desktop`:
- `SMART_XEROX_DB_PATH`, `SMART_XEROX_DOWNLOAD_DIR`, `SMART_XEROX_LOCAL_RETENTION_HOURS`

Apply the Supabase PostgreSQL migration before starting `apps/cloud-api`:
- `supabase/migrations/20260101000000_phase2_foundation.sql`

---

## Setup & Commands

Run all commands from the `smart-xerox/` directory:

```powershell
# 1. Install all monorepo dependencies
pnpm install

# 2. Build shared workspace packages
pnpm build:packages

# 3. Run strict TypeScript typechecks across all packages & apps
pnpm typecheck

# 4. Run all automated unit & integration tests
pnpm test

# 5. Build all apps (cloud-api, customer-web, desktop)
pnpm build

# 6. Run applications in development mode (in separate terminals)
pnpm dev:cloud-api
pnpm dev:customer-web
pnpm dev:desktop
```

---

## Phase 1–3 Status

Implemented and verified:
- **Phase 1**: Monorepo, hardened Electron desktop shell (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), light-theme 8-section dashboard, local SQLite (`node:sqlite` in WAL mode) with versioned migrations and state-machine enforcement.
- **Phase 2**:
  - Multi-tenant `apps/cloud-api` with Express + TypeScript + Supabase PostgreSQL/Storage + `@smart-xerox/authz` (`SUPER_ADMIN` with MFA, single-shop `ADMIN`, anonymous short-lived HMAC upload tokens).
  - Supabase migration `20260101000000_phase2_foundation.sql` with default-deny RLS, atomic RPCs, and private `customer-documents` Storage bucket.
  - Mobile-first `apps/customer-web` supporting shop QR resolution, multi-file drag-and-drop & mobile picker, binary signature pre-validation, live upload progress, idempotency protection, and submission confirmation + status lookup.
  - Desktop `LiveCloudSyncService` integrating the existing `CloudSyncService` interface: shop admin pairing & device registration (`safeStorage`-protected secret), persistent outbound WebSocket (`/ws/desktop`), short-lived signed downloads, local SHA-256 + magic-byte verification, SQLite persistence, Windows OS notifications, live Incoming Requests display, and scannable shop QR SVG generation/download.
- **Phase 3 (Document Review & Approval)**:
  - Split-pane **Incoming Requests** workspace connected directly to SQLite (job reference, submission time, optional customer name, files, sizes, extracted page counts, status).
  - Sandboxed in-app **Document Preview** (`pdfjs-dist` with `isEvalSupported: false` for multi-page PDFs with page navigation, zoom, and full-screen modal; JPG/JPEG/PNG preview; non-executing safe fallback for DOC/DOCX).
  - Print configuration controls (copies stepper, page ranges, paper size, colour/B&W, single/double-sided, printer selector) and **Accept** (`pending_review → approved → queued`) / **Reject** (with confirmation dialog & optional reason, `pending_review → rejected`) actions with duplicate-approval protection.
  - Persistent SQLite `print_queue` (`003_print_queue.sql`) surviving restarts, cloud sync via device-authenticated `/api/desktop/jobs/:jobId/{print-settings,approve,queue,reject}` endpoints, and automatic `sync_queue` retry on reconnect.

Upcoming phases (not yet implemented):
- **Phase 4**: Windows printer detection and main-process local Windows Print Engine with spooler submission vs. confirmed completion tracking.
- **Phase 5**: Retention cleanup scheduler, operational metrics, and Windows installer packaging.
