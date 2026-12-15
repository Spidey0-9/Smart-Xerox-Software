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

## Prerequisites

- Windows 10 / 11 (64-bit)
- Node.js >= 20.0.0
- pnpm >= 9.0.0
- Supabase Project for production

## Environment Configuration

Copy `.env.example` to `.env` and populate your Supabase and server secrets. Never commit `.env`.

```powershell
Copy-Item .env.example .env
```

Required for `apps/cloud-api`:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ANONYMOUS_UPLOAD_TOKEN_SECRET`
- `CUSTOMER_WEB_BASE_URL`
- `CORS_ORIGINS`

## Setup & Commands

```powershell
pnpm install
pnpm build:packages
pnpm typecheck
pnpm test
pnpm build
```

## Phase 1–3 Status

- **Phase 1:** Monorepo, hardened Electron desktop shell, SQLite persistence and dashboard.
- **Phase 2:** Cloud API, authentication, anonymous customer uploads, QR generation, desktop synchronization and file integrity verification.
- **Phase 3:** Document preview, print configuration, accept/reject workflow, persistent print queue, cloud synchronization and end-to-end integration testing.

## Upcoming Phases

- **Phase 4:** Windows printer detection and local Windows Print Engine.
- **Phase 5:** Print queue recovery, history and operational reliability.
- **Phase 6:** Super Admin dashboard and multi-shop management.
- **Phase 7:** Security hardening and production end-to-end QA.
- **Phase 8:** Windows installer, licensing and production deployment.
