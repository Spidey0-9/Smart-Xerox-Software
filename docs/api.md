# Smart Xerox Cloud API — API Documentation

Base URL: `http://localhost:4000` (dev) · JSON bodies · errors are
`{"error":{"code":"...","message":"..."}}` with the HTTP status shown below.

## Authentication model

| Caller | Credential | How it is verified (server-side) |
| --- | --- | --- |
| SUPER_ADMIN / ADMIN | Supabase Auth access token (`Authorization: Bearer …`) | `supabase.auth.getUser()` on the server, then the authoritative `user_accounts` row is loaded; role/shop/status are never taken from the client. `aal2` (MFA step-up) is required for SUPER_ADMIN (`@smart-xerox/authz`). |
| Anonymous customer | Short-lived HMAC upload token (`X-Anonymous-Upload-Token` or `Authorization: Bearer …`) | `@smart-xerox/authz` verification: signature, shop binding, expiry, TTL ≤ 900s. |
| Desktop device | Registered device id + secret (`X-Device-Id` + `X-Device-Secret`, or WS headers) | SHA-256 hash comparison (`device_secret_hash`), device must be `active`, shop must be `active`. |
| No credentials | — | Public shop info / upload-token issuance only, rate-limited. |

Anonymous principals can **never** call `/api/admin/*` or `/api/desktop/*`.
There is no customer account, login, or `CUSTOMER` role anywhere.

## Health

| Method & path | Auth | Description |
| --- | --- | --- |
| `GET /health`, `GET /api/health` | none | Liveness probe: `{status:"ok",service,time}`. |

## Auth

| Method & path | Auth | Body | Description |
| --- | --- | --- | --- |
| `POST /api/auth/login` | none (rate-limited) | `{email,password}` | Supabase password sign-in via the server. Response includes the access token plus the server-resolved principal (`role`, `shopId`, `accountStatus`, `mfaVerified`). SUPER_ADMIN tokens without MFA step-up (`aal2`) are issued but every subsequent action is denied with `MFA_REQUIRED` until step-up completes (see docs/security.md). |

## Public (anonymous customer) — `/api/public`

| Method & path | Auth | Description |
| --- | --- | --- |
| `GET /shops/:shopSlug` | none | Minimal public shop info `{slug,name}` for active shops; suspended/unknown → `404`. |
| `POST /shops/:shopSlug/upload-token` | none (strictly rate-limited) | Issues a 600s (configurable, max 900s) upload token bound to the shop: `{uploadToken,tokenType,expiresAtSeconds}`. Suspended shop / blocked subscription → `403`. |
| `POST /shops/:shopSlug/submissions` | upload token | `multipart/form-data`, field `files` (1–10 files), optional `customerName`, `customerPhone`, `printSettings` (JSON string validated by `@smart-xerox/validation`). Headers: `Idempotency-Key` (optional). Files are validated by size, extension, MIME **and** binary signature, hashed (SHA-256), stored in the private bucket, and recorded atomically with audit. Returns `201 {submissionId,jobReference,status:"pending_review",statusToken}`; idempotent replay returns `200` with `replayed:true` and the original job. |
| `GET /submissions/:submissionId/status` | status token (bound to that submission) | `{submissionId,jobReference,status,rejectionReason?,createdAt,updatedAt}`. |

File rules: PDF, JPG/JPEG, PNG, DOC, DOCX only; per-file size limit
`MAX_UPLOAD_FILE_SIZE_MB` (default 25 MB); magic-byte signature must match
the extension and the declared MIME type must match the extension.

## Admin (authenticated) — `/api/admin`

All routes require a verified admin token. Permissions below are the
`@smart-xerox/authz` permissions enforced server-side on every request.

### Shops & configuration (SUPER_ADMIN, MFA required)

| Method & path | Permission | Description |
| --- | --- | --- |
| `POST /shops` | `shop.create` | `{name,slug?,config?}` → creates shop + trial subscription atomically, audited. |
| `GET /shops?shopId=` | `shop.read` | List shops (`effectiveShopFilter` pins ADMINs; ADMINs lack this platform permission). |
| `GET /shops/:shopId` | `shop.read` (SUPER) / `connectivity.read` + own-shop (ADMIN) | One shop. |
| `PATCH /shops/:shopId` | `shop.update` | `{name?,config?}`. |
| `POST /shops/:shopId/suspend` | `shop.suspend` | Suspends shop → blocks submissions and shop-admin access. |
| `POST /shops/:shopId/activate` | `shop.update` | Reactivates a suspended shop. |
| `GET /shops/:shopId/config` | `shop.read` / `connectivity.read` | Shop configuration. |
| `PATCH /shops/:shopId/config` | `shop.update` / `qr-code.manage` (own shop) | Replace shop configuration object. |
| `GET /shops/:shopId/subscription` | `subscription.read` | Current subscription. |
| `PUT /shops/:shopId/subscription` | `subscription.manage` | `{status,currentPeriodStart?,currentPeriodEnd?}`. Statuses `suspended`/`cancelled`/`expired` block submissions. |
| `GET /audit-logs?shopId=&limit=` | `audit-log.read` | Append-only audit trail (SUPER_ADMIN + MFA). |

### Shop admin accounts (SUPER_ADMIN + MFA)

| Method & path | Permission | Description |
| --- | --- | --- |
| `POST /shops/:shopId/admins` | `shop-admin.create` (via `assertCanCreateShopAdmin`) | `{email,password}` → creates a Supabase Auth user + `ADMIN` account bound to that one shop. Can never mint a SUPER_ADMIN. |
| `GET /shops/:shopId/admins` | `shop-admin.read` | List accounts of a shop. |
| `POST /users/:userId/activate` | `shop-admin.activate` | ADMIN account → `active`. |
| `POST /users/:userId/deactivate` | `shop-admin.deactivate` | ADMIN account → `deactivated` (API access revoked). |
| `POST /users/:userId/suspend` | `shop-admin.suspend` | ADMIN account → `suspended`. |

### Jobs

Lifecycle (validated state machine from `@smart-xerox/shared-types`):
`uploaded → pending_review → approved → queued → printing → completed`,
with `rejected` from review/approval and `failed` from several states
(failed jobs may be re-queued). **Approval never queues or prints** —
approval, queueing and spooler submission are separate operations with
separate permissions. Cross-shop job access returns `404` (no tenant
probing). `Idempotency-Key` replays return the current job with
`replayed:true` instead of re-applying the transition.

| Method & path | Permission | Description |
| --- | --- | --- |
| `GET /jobs?status=a,b&limit=&shopId=` | `submission.read` | List jobs; shop filter pinned to caller's shop for ADMINs. |
| `GET /jobs/:jobId` | `submission.read` | Job + files + print settings + attempts + events. |
| `POST /jobs/:jobId/approve` | `submission.approve` | `pending_review → approved`. |
| `POST /jobs/:jobId/reject` | `submission.reject` | `{reason}` → `rejected` (terminal). |
| `POST /jobs/:jobId/queue` | `printer.manage` | `approved|failed → queued`. |
| `POST /jobs/:jobId/printing` | `printer.manage` | `{printerName}` + **required** `Idempotency-Key` → `queued → printing` and creates a print attempt atomically. |
| `POST /jobs/:jobId/complete` | `printer.manage` | `{attemptId?,note?}` → `completed`; marks the attempt `confirmed_completed`. |
| `POST /jobs/:jobId/fail` | `printer.manage` | `{reason,attemptId?}` → `failed`. |
| `PUT /jobs/:jobId/print-settings` | `print-config.update` | Body validated by `printConfigInputSchema` (copies, page range, colour, duplex, paper, printer). Not editable in terminal/printing/failed states. |
| `GET /jobs/:jobId/files/:fileId/download-url` | `submission.preview` | Short-lived signed URL (private bucket; TTL `SIGNED_URL_TTL_SECONDS`). |
| `GET /jobs/:jobId/print-attempts` | `print-history.read` | Print attempts for the job. |
| `GET /jobs/:jobId/events` | `submission.read` | Immutable transition history. |

### Devices (admin side)

| Method & path | Permission | Description |
| --- | --- | --- |
| `POST /shops/:shopId/devices` | `printer.manage` (own shop for ADMIN) | `{deviceName}` → `{deviceId, deviceSecret}` — the secret is returned **once**; only its SHA-256 hash is stored. |
| `GET /shops/:shopId/devices` | `connectivity.read` | Devices with derived `connected`/`online` status (never secrets). |
| `POST /devices/:deviceId/revoke` | `printer.manage` | Revokes a device; its credentials stop working immediately. |

## Desktop (device-authenticated) — `/api/desktop`

The desktop connects **outbound** (this API + WebSocket client). Nothing
listens on a public port on the shop desktop.

| Method & path | Auth | Description |
| --- | --- | --- |
| `POST /devices/:deviceId/heartbeat` | device | Updates `last_seen_at`. |
| `GET /devices/:deviceId/status` | device | Device + live connection status. |
| `GET /shop` | device | `{shop:{id,slug,name,status,updatedAt}, uploadUrl}` — `uploadUrl` is `{CUSTOMER_WEB_BASE_URL}/s/{slug}` for QR generation (customer-web also accepts `/shop/{slug}` and `?shop={slug}`). |
| `GET /jobs?status=a,b&limit=` | device | Device-shop-scoped job list (desktop sync/recovery pull). |
| `GET /jobs/:jobId` | device (same shop) | `{job, files, printSettings}` for ingestion on the desktop. |
| `GET /jobs/:jobId/download-url?fileId=` | device (same shop) | Short-lived signed download URL. `fileId` required when the job has multiple files. |
| `POST /jobs/:jobId/ack` | device (same shop) | Persists a desktop acknowledgement event (idempotent by `idempotencyKey`). |
| `POST /jobs/:jobId/printing` | device | `{printerName}` + required `Idempotency-Key` → creates attempt + `printing`. |
| `POST /jobs/:jobId/complete` | device | → `completed`. |
| `POST /jobs/:jobId/fail` | device | `{reason}` → `failed`. |

## WebSocket — `GET /ws/desktop`

Headers: `X-Device-Id`, `X-Device-Secret` (Bearer/query fallbacks exist
but headers are preferred — URLs get logged).

Server → client:

- `{type:"connected",deviceId,shopId}` on connect.
- `{type:"pending_jobs",jobs:[{jobId,jobReference,status,createdAt}]}` —
  actionable jobs (`pending_review`/`approved`/`queued`) replayed on
  every (re)connect, so notifications missed while offline are recovered.
- `{type:"job_available"|"job_updated",jobId,status}` — live transitions.
- `{type:"pong",at}` — heartbeat reply.
- `{type:"ack_received",jobId}` / `{type:"error",message}`.

Client → server (JSON):

- `{type:"heartbeat"}` → updates `last_seen_at`, replies `pong`.
- `{type:"ack",jobId,idempotencyKey?}` → persisted acknowledgement.
- `{type:"job_status",jobId,status:"printing"|"completed"|"failed",printerName?,idempotencyKey?,reason?}` —
  devices may only report these three statuses; anything else is an
  `error` reply. Approval/rejection are operator (admin) actions only.

On reconnect with the same credentials the pending-jobs replay runs
again (verified by automated test `devices-ws.test.ts`).

## Errors

| HTTP | `code` examples |
| --- | --- |
| 400 | `BAD_REQUEST` (validation, file signature/MIME/size, missing idempotency key) |
| 401 | `UNAUTHENTICATED`, `TOKEN_INVALID`, `TOKEN_EXPIRED`, `INVALID_CLAIMS` |
| 403 | `FORBIDDEN`, `MFA_REQUIRED`, `ACCOUNT_NOT_ACTIVE`, `SHOP_NOT_ACTIVE`, `SHOP_SUBSCRIPTION_INACTIVE`, `TOKEN_SCOPE_MISMATCH` |
| 404 | `NOT_FOUND` (including cross-shop jobs — indistinguishable from missing) |
| 409 | `CONFLICT` (invalid transition, concurrent status change, settings locked) |
| 413 | `UPLOAD_REJECTED` (multer file-size limit) |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL_ERROR` (details logged server-side only) |
