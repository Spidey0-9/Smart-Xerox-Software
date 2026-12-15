# Smart Xerox — System Architecture

## Core Workflow

`CUSTOMER INPUT → CLOUD TRANSFER → OWNER APPROVAL → LOCAL PRINTING → PHYSICAL OUTPUT`

1. **Customer Web (`apps/customer-web`, Phase 2)**: Mobile-first anonymous upload page opened by scanning a shop-specific QR code on mobile data. No account, login, or shop Wi-Fi required.
2. **Cloud API & Supabase (`apps/cloud-api`, `supabase/`, Phase 2 implemented)**: Multi-tenant Express + TypeScript backend backed by Supabase Auth (shop owners), PostgreSQL (with tenant isolation and stable UUIDs), private Supabase Storage (signed short-lived upload/download URLs), and an authenticated outbound WebSocket channel for desktop notifications (heartbeat, ack, pending-job replay on reconnect; transport-compatible with a future Supabase Realtime migration). Authorization is enforced server-side on every request via `@smart-xerox/authz`; see `docs/api.md` and `docs/security.md`.
3. **Desktop Application (`apps/desktop`, Phase 1–5)**: Electron + React + TypeScript + Tailwind CSS desktop console for Windows.
   - **Main Process**: Owns SQLite persistence (`node:sqlite` in WAL mode), validated IPC handlers, future Cloud Realtime sync, local file downloads, and the Windows Print Engine.
   - **Preload Bridge**: Sandboxed (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) exposing a strictly typed `window.smartXerox` API.
   - **Renderer**: Minimal light-theme operator console with sidebar navigation across Dashboard, Incoming Requests, Printing Queue, Completed Jobs, Rejected Jobs, Printer Management, QR Code Management, and Settings.

## Security Boundaries

- Renderer has **no Node.js access** and communicates exclusively over validated IPC channels.
- All IPC payloads are validated with Zod (`@smart-xerox/validation`) inside the main process.
- Customer files are treated as untrusted input, checked by binary file signature (`validateFileSignature`), and never executed.
- Jobs **never print automatically** after upload; the job state machine enforces `uploaded → pending_review → approved → queued → printing → completed`.
- Terminal statuses (`completed`, `rejected`) cannot transition further, preventing duplicate printing across restarts or retries.

## Local SQLite Schema (Migration `001_initial_schema`)

- `jobs`: Stable UUID jobs with shop isolation, job reference, status, rejection reason, and sync status.
- `job_files`: Uploaded file metadata, SHA-256 hash, storage path, local download path, and download status.
- `print_configs`: Per-job copies, page range, colour/B&W, duplex, paper size, and target printer.
- `print_attempts`: Idempotent print attempts separating spooler submission from confirmed completion.
- `job_status_events`: Immutable audit trail of every status transition.
- `printers`: Detected Windows printers, default flag, and availability.
- `app_settings`: Local shop display name, download path, retention hours, and cloud endpoint.
- `sync_queue`: Outbox queue for reliable desktop-to-cloud status synchronization.
