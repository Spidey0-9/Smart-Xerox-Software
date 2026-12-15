# @smart-xerox/authz

Backend-only enforcement for Smart Xerox user roles and access control.
This package must **only** be imported by server code (cloud API). Never
import it from the customer web app or an Electron renderer: it uses
`node:crypto` and its checks are meaningless (and forgeable) on a client.

## Model

- Exactly two authenticated roles, defined in `@smart-xerox/shared-types`:
  - `SUPER_ADMIN` — platform-wide: shops, shop-admin accounts,
    subscriptions/licensing, platform health/storage/analytics/settings,
    audit logs. Requires strong authentication **and MFA** for every
    action (`mfaVerified` on the principal).
  - `ADMIN` — belongs to exactly one shop; only that shop's submissions,
    files, printers, print history, QR code and connectivity.
- Customers are anonymous. There is no customer role, account or
  password — only a short-lived, server-signed upload token bound to one
  shop (and, once created, one submission).

## Usage

```ts
// 1. In auth middleware, after verifying the IdP token signature/issuer,
//    build the principal from the *verified* claims (never req.body):
const actor = principalFromVerifiedClaims(verifiedClaims);

// 2. Authorize every route, with the target resource for tenant checks:
assertAuthorized(actor, 'submission.approve', { shopId: job.shopId });
assertShopAccess(actor, shopId);
const shopFilter = effectiveShopFilter(actor, req.query.shopId); // list queries

// 3. Record administrative actions:
recordAudit(log, actor, 'submission.approve', {
  targetType: 'print-job',
  targetId: job.id,
  shopId: job.shopId,
});
```

Anonymous QR uploads:

```ts
const token = issueAnonymousUploadToken(process.env.ANONYMOUS_UPLOAD_TOKEN_SECRET!, {
  shopId,
  submissionId: job.id, // omit before the submission exists
  ttlSeconds: 600, // default 10 min, hard cap 15 min
});
const customer = principalFromAnonymousUploadToken(token, secret, { expectedShopId: shopId });
assertAuthorized(customer, 'anonymous-upload.create', { shopId });
```

## Trust boundaries

- `principalFromVerifiedClaims` validates claim shape, shop binding,
  account/shop status values and expiry, but **cannot** verify a token
  signature — the auth provider/middleware must do that first and enrich
  claims with authoritative database status.
- Role information from the frontend is never consulted anywhere in this
  package. A `CUSTOMER` role, an `ADMIN` without a shop, or a
  `SUPER_ADMIN` bound to one shop all fail closed.
- Cross-tenant denials are generic `403`s that do not reveal whether
  another shop's job/file exists.
- `ANONYMOUS_UPLOAD_TOKEN_SECRET` is server-only (min. 32 chars). Rotate
  it to invalidate all outstanding anonymous tokens.
- `InMemoryAuditLog` is a test/dev stub; production must persist audit
  entries append-only and only expose them to MFA-verified super admins.
