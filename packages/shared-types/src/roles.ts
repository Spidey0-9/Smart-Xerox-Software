import type { ISODateString, UUID } from './domain.js';

/**
 * Canonical user-role and permission vocabulary for Smart Xerox.
 *
 * There are exactly two *authenticated* administrative roles:
 * `SUPER_ADMIN` (platform-wide) and `ADMIN` (one shop). Customers are
 * anonymous: they have no account, no role, no password and no dashboard,
 * and are represented by a scoped anonymous principal/token instead of a
 * user role. `CUSTOMER` is therefore deliberately NOT an authenticated
 * role and must never be accepted as one.
 *
 * These constants are shared so the desktop app, customer web and backend
 * agree on names. Sharing the vocabulary does NOT make the frontend an
 * authority: enforcement happens on the backend, from server-verified
 * claims, in `@smart-xerox/authz`.
 */
export const AUTHENTICATED_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

export type AuthenticatedRole = (typeof AUTHENTICATED_ROLES)[number];

export function isAuthenticatedRole(value: unknown): value is AuthenticatedRole {
  return value === 'SUPER_ADMIN' || value === 'ADMIN';
}

/** Lifecycle of an administrative account (shop admins and super admins). */
export const ACCOUNT_STATUSES = ['pending', 'active', 'deactivated', 'suspended'] as const;

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export function isAccountStatus(value: unknown): value is AccountStatus {
  return (
    value === 'pending' || value === 'active' || value === 'deactivated' || value === 'suspended'
  );
}

export const SHOP_STATUSES = ['active', 'suspended', 'deactivated'] as const;

export type ShopStatus = (typeof SHOP_STATUSES)[number];

export function isShopStatus(value: unknown): value is ShopStatus {
  return value === 'active' || value === 'suspended' || value === 'deactivated';
}

export const SUBSCRIPTION_STATUSES = [
  'trial',
  'active',
  'past_due',
  'suspended',
  'cancelled',
  'expired',
] as const;

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface Shop {
  id: UUID;
  name: string;
  status: ShopStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** Licensing record for one shop, managed only by a SUPER_ADMIN. */
export interface Subscription {
  id: UUID;
  shopId: UUID;
  status: SubscriptionStatus;
  currentPeriodStart: ISODateString | null;
  currentPeriodEnd: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface UserAccount {
  id: UUID;
  email: string;
  role: AuthenticatedRole;
  /** Owning shop for ADMIN accounts; always null for SUPER_ADMIN. */
  shopId: UUID | null;
  status: AccountStatus;
  mfaEnrolled: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** An account that can only ever manage its single registered shop. */
export type ShopAdminAccount = UserAccount & { role: 'ADMIN'; shopId: UUID };

/**
 * Platform-wide permissions. Held only by SUPER_ADMIN: registering and
 * managing shops, managing shop admin accounts, subscriptions/licensing,
 * platform health/storage/analytics/settings, and audit logs.
 */
export const PLATFORM_PERMISSIONS = [
  'shop.create',
  'shop.read',
  'shop.update',
  'shop.suspend',
  'shop-admin.create',
  'shop-admin.read',
  'shop-admin.activate',
  'shop-admin.deactivate',
  'shop-admin.suspend',
  'subscription.read',
  'subscription.manage',
  'platform.health.read',
  'platform.storage.read',
  'platform.analytics.read',
  'platform.settings.manage',
  'audit-log.read',
] as const;

export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

/**
 * Shop-scoped permissions. A shop ADMIN holds these for their own shop
 * only; SUPER_ADMIN also holds them (platform-wide access) but every such
 * action against a shop is audited.
 */
export const SHOP_PERMISSIONS = [
  'submission.read',
  'submission.preview',
  'submission.approve',
  'submission.reject',
  'print-config.update',
  'printer.read',
  'printer.manage',
  'print-history.read',
  'qr-code.manage',
  'connectivity.read',
] as const;

export type ShopPermission = (typeof SHOP_PERMISSIONS)[number];

/**
 * The only operations an anonymous customer may perform, and only with a
 * short-lived token bound to one shop (and, once a submission exists, to
 * that submission). Never assign these to an authenticated role.
 */
export const ANONYMOUS_PERMISSIONS = [
  'anonymous-upload.create',
  'anonymous-submission.read-status',
] as const;

export type AnonymousPermission = (typeof ANONYMOUS_PERMISSIONS)[number];

/** Every permission an authenticated role can hold. */
export const PERMISSIONS = [...PLATFORM_PERMISSIONS, ...SHOP_PERMISSIONS] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

export function isAnonymousPermission(value: unknown): value is AnonymousPermission {
  return value === 'anonymous-upload.create' || value === 'anonymous-submission.read-status';
}

/**
 * Role -> permission assignment. This mapping is the backend policy source
 * of truth; SUPER_ADMIN gets every authenticated permission, ADMIN gets
 * only shop-scoped ones. No anonymous permission is granted to any role.
 */
export const ROLE_PERMISSIONS: Readonly<Record<AuthenticatedRole, readonly Permission[]>> = {
  SUPER_ADMIN: PERMISSIONS,
  ADMIN: SHOP_PERMISSIONS,
};

export function hasRolePermission(role: AuthenticatedRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Claims as verified by the backend's auth middleware (signature, issuer
 * and expiry already checked there). This shape must be built server-side
 * from the verified token/session — never from a request body, query
 * string or any other frontend-supplied value. `principalFromVerifiedClaims`
 * in `@smart-xerox/authz` validates this shape before trusting it.
 */
export interface AuthTokenClaims {
  /** Subject: the administrative user's id. */
  sub: string;
  role: AuthenticatedRole;
  /** Required for ADMIN; must be null/absent for SUPER_ADMIN. */
  shopId?: UUID | string | null;
  /** Authoritative account status, enriched server-side from the database. */
  accountStatus?: AccountStatus;
  /** Shop status when the caller loaded it server-side; enforced when present. */
  shopStatus?: ShopStatus;
  /** True only when this session completed MFA (required for SUPER_ADMIN). */
  mfaVerified?: boolean;
  /** Issued-at, seconds since epoch. */
  iat?: number;
  /** Expiry, seconds since epoch (required). */
  exp: number;
}

/** An authenticated administrator as reconstructed on the server. */
export interface AdminPrincipal {
  kind: 'admin';
  userId: string;
  role: AuthenticatedRole;
  /** Owning shop for ADMIN; null (platform-wide) for SUPER_ADMIN. */
  shopId: UUID | null;
  accountStatus: AccountStatus;
  shopStatus?: ShopStatus;
  mfaVerified: boolean;
}

export const ANONYMOUS_UPLOAD_TOKEN_SCOPE = 'anonymous-upload' as const;

/**
 * Payload of a short-lived anonymous upload token. The token is signed by
 * the server, bound to exactly one shop, and — once the customer has
 * submitted — to exactly one submission.
 */
export interface AnonymousUploadTokenClaims {
  scope: typeof ANONYMOUS_UPLOAD_TOKEN_SCOPE;
  shopId: UUID;
  submissionId: UUID | null;
  /** Unique token id, for revocation/auditing. */
  jti: string;
  iat: number;
  exp: number;
}

/** A customer acting through a verified anonymous token. Not a user role. */
export interface AnonymousPrincipal {
  kind: 'anonymous';
  shopId: UUID;
  submissionId: UUID | null;
  tokenId: string;
  /** Token expiry, seconds since epoch. */
  expiresAtSeconds: number;
}

export type AuthenticatedPrincipal = AdminPrincipal;
export type Principal = AdminPrincipal | AnonymousPrincipal;

export interface AuditLogEntry {
  id: UUID;
  actorUserId: string;
  actorRole: AuthenticatedRole;
  /** Shop the action applied to; null for platform-level actions. */
  shopId: UUID | null;
  action: Permission;
  targetType: string;
  targetId: string | null;
  metadata: Readonly<Record<string, unknown>>;
  createdAt: ISODateString;
}
