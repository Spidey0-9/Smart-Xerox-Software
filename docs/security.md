# Smart Xerox — Security Documentation (Phase 2 Cloud Backend)

## Trust boundaries

```
Customer browser ──(QR slug + short-lived HMAC token)──┐
Desktop main proc ──(outbound HTTPS + WebSocket)───────┤
Shop operator ──────(Supabase Auth bearer token)───────┤
                                                       ▼
                                          apps/cloud-api (Express)
                                          │  @smart-xerox/authz on
                                          │  EVERY admin/device request
                                          ▼
                              Supabase PostgreSQL (service_role only)
                              Supabase Storage (private bucket)
```

- The Electron **renderer** has no network/Node access (Phase 1 sandbox);
  future desktop sync runs in the main process with the device
  credentials held outside the renderer.
- `SUPABASE_SERVICE_ROLE_KEY`, `ANONYMOUS_UPLOAD_TOKEN_SECRET` and device
  secrets exist **only** on the server / registered desktop. They are
  never sent to customer-web or the desktop renderer.
- The desktop never listens on a public port. It dials outbound HTTPS/WSS
  to the cloud API; the server pushes job notifications down that
  established connection.

## Authorization (`@smart-xerox/authz`, reused unchanged)

- Every `/api/admin/*` route: bearer token verified server-side
  (`supabase.auth.getUser`), then the authoritative `user_accounts` row
  is loaded and `principalFromVerifiedClaims()` builds the principal.
  Role/shop/status/MFA are **never** read from request bodies.
- Permission checks use `assertAuthorized` / `assertJobAccess` /
  `effectiveShopFilter` / `assertCanCreateShopAdmin` from the existing
  package — no parallel policy implementation in the API.
- **MFA:** SUPER_ADMIN principals require `mfaVerified` on every action.
  Supabase JWT `aal` is read only after Supabase has verified the token
  signature; `aal2` means step-up completed. (Enrolment/verification UI
  is a remaining integration — see below.)
- **Tenant isolation:** shop ADMIN principals are pinned to their shop
  (`effectiveShopFilter`, resource checks). Cross-shop job access
  returns `404` so references cannot be probed. Suspended shops strip
  shop-admin access (`SHOP_NOT_ACTIVE`); deactivated/suspended accounts
  hold no permissions (`ACCOUNT_NOT_ACTIVE`).
- **Anonymous principals** can only: request an upload token for an
  active shop, upload to that shop with a valid token, and read the
  status of the one submission their token is bound to. Any attempt at
  an administrative permission is denied by the policy layer itself.
- **Devices:** a device credential is bound to one shop + one creating
  admin account, stored only as a SHA-256 hash, compared in constant
  time, revocable at any time. Devices may only report
  `printing`/`completed`/`failed` — approval/rejection stay operator-only.

## Anonymous upload tokens

- Format/signature from `@smart-xerox/authz` (`v1.<payload>.<HMAC>`),
  server secret ≥ 32 chars, TTL default 600s with a hard 900s cap
  enforced at issue **and** verify time.
- Upload tokens are shop-bound pre-submission; status tokens are
  additionally submission-bound and issued only after a successful
  submission.
- Upload-token issuance is unauthenticated by design (QR flow) and is
  therefore strictly rate-limited per IP; shops must be `active` with a
  non-blocking subscription.

## Upload & storage safety

- Magic-byte signature validation via `@smart-xerox/validation`
  (`validateFileSignature`) is authoritative; extension allow-list
  (pdf/jpg/jpeg/png/doc/docx) and declared-MIME-must-match-extension are
  checked too. Size limits enforced by multer and re-checked per file.
- Files land in a **private** Supabase Storage bucket under
  `{shopId}/{jobId}/{fileId}/{sanitizedName}`. SHA-256 of every file is
  recorded. Downloads (preview + desktop) are short-lived signed URLs
  (`SIGNED_URL_TTL_SECONDS`, default 300s, hard cap 900s) minted only
  after authorization. Customer files are never executed.
- Submission creation uploads objects first, then writes metadata in one
  atomic DB RPC; on DB failure the uploaded objects are deleted
  (compensating cleanup). Idempotent replays never re-upload.

## Database & RLS

- PostgreSQL schema + atomic RPCs: `supabase/migrations/20260101000000_phase2_foundation.sql`.
- RLS is enabled on all tables with **no** `anon`/`authenticated`
  policies and grants revoked from those roles: anonymous browsers
  cannot query administrative records directly, even with the anon key.
  All access goes through the cloud API with the server-only
  `service_role` key, after authz checks.
- RPCs (`create_shop_atomic`, `create_submission_atomic`,
  `transition_job_atomic`) are `security definer`, execute-revoked from
  `public`, granted only to `service_role`. Job transitions use a
  conditional update on the expected status + unique idempotency
  anchors, so duplicates/concurrent writers cannot double-apply.
- Uniqueness: shop slug, account email, job reference, storage path,
  `(shop_id, idempotency_key)` on jobs, attempt idempotency keys,
  `(job_id, attempt_number)`, `(job_id, idempotency_key)` on events.

## Audit logging

Append-only `audit_logs` written for: shop create/update/suspend/
activate/config, shop-admin create/activate/deactivate/suspend,
subscription changes, device register/revoke, job approve/reject/queue/
print/complete/fail (admin and device actors), print-settings changes,
and anonymous submissions. Admin entries are built with
`buildAuditEntry()` from `@smart-xerox/authz` (actor/role/shop pinned
server-side). Reading requires `audit-log.read` (SUPER_ADMIN + MFA).

## Rate limiting & headers

- Fixed-window per-IP limiters: public (default 30/min), admin/desktop/
  login (default 600/min), configurable via env. In-process store — for
  multi-instance deployments swap the limiter for a shared store
  (documented limitation below).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, no
  `X-Powered-By`; CORS is an explicit allow-list (`CORS_ORIGINS`).
- Request bodies JSON-validated with Zod schemas; print settings reuse
  `printConfigInputSchema` from `@smart-xerox/validation`.

## Secrets (server-only)

`SUPABASE_SERVICE_ROLE_KEY`, `ANONYMOUS_UPLOAD_TOKEN_SECRET` (≥32 chars;
rotation invalidates outstanding tokens), device secrets (returned once
at registration, hashed at rest). The bootstrap fails fast if required
secrets are missing/short instead of falling back to unsafe defaults.

## Known limitations / remaining integrations

1. **MFA enrolment & step-up UX** — the API *enforces* `aal2` for
   SUPER_ADMIN and reports `mfaVerified`, but TOTP enrolment/verify
   screens (Supabase Auth MFA API) still need customer/admin and desktop
   UI work. Until then, SUPER_ADMIN tokens from plain password login are
   correctly denied with `MFA_REQUIRED`.
2. **Supabase Realtime** — the desktop channel is implemented as a
   secured WebSocket hub in the cloud API (authenticated, heartbeat,
   replay-on-reconnect, ack). Migrating transport to Supabase Realtime
   broadcasts is optional future work; the device protocol above is the
   contract either way.
3. **Live Supabase verification** — unit/integration tests run against
   repository/storage/auth fakes implementing the production interfaces.
   A gated live test (`SUPABASE_INTEGRATION_TEST=1`) exercises
   `create_shop_atomic` against a real project; it was **not** run here
   because Docker (required for local Supabase) is unavailable in the
   dev environment used for this phase. Run `supabase start` +
   `supabase db push`, then the gated test, before production deploy.
4. **Rate limiter store** — in-process fixed window; replace with Redis
   (or API-gateway limiting) when scaling beyond one instance.
5. **Shop-admin provisioning compensation** — if the `user_accounts`
   insert fails after a Supabase Auth user is created, the auth user is
   orphaned (no profile row → API denies access, fail-closed). Add an
   admin-delete compensation call when wiring real provisioning ops.
6. **Desktop sync client** — the backend channel (REST + WebSocket
   protocol documented in `docs/api.md`) is implemented and tested; the
   Electron main-process client that consumes it is Phase 3 work. The
   customer-web frontend already consumes the public API contract.
