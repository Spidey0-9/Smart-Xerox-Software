import {
  hasRolePermission,
  isAnonymousPermission,
  isPermission,
  type AdminPrincipal,
  type AnonymousPermission,
  type Permission,
  type Principal,
} from '@smart-xerox/shared-types';
import { AuthorizationError, forbidden, type AuthorizationErrorCode } from './errors.js';

export interface AuthorizableResource {
  shopId: string;
  /** Submission/job id the resource belongs to, when it has one. */
  submissionId?: string | null;
}

export interface AuthorizationDecision {
  allowed: boolean;
  code: AuthorizationErrorCode | null;
  reason: string;
}

export interface PolicyOptions {
  /** Seconds since epoch. Injectable for tests; defaults to wall clock. */
  nowSeconds?: number;
}

function deny(code: AuthorizationErrorCode, reason: string): AuthorizationDecision {
  return { allowed: false, code, reason };
}

const ALLOWED: AuthorizationDecision = { allowed: true, code: null, reason: 'Allowed.' };

/**
 * Pure RBAC + tenant-isolation decision for one permission, optionally
 * against a shop/submission-scoped resource. Backend route handlers should
 * use {@link assertAuthorized} (this function is for tests, UI-independent
 * checks and building generic error responses).
 *
 * Rules, in order:
 * 1. No principal -> unauthenticated.
 * 2. Anonymous principals may only use anonymous permissions, only for
 *    their token's shop, and (for submission-scoped operations) only for
 *    their token's submission. Expired anonymous tokens are denied.
 * 3. Admin principals must have an active account (pending/deactivated/
 *    suspended accounts hold no permissions at all).
 * 4. SUPER_ADMIN requires a completed MFA step-up for every action.
 * 5. The permission must be granted to the principal's role.
 * 6. A shop ADMIN may only touch resources of their own shop; a resource
 *    from another shop is denied without distinguishing "missing" from
 *    "belongs to someone else".
 * 7. When the principal carries a shop status and that shop is not
 *    active, a shop ADMIN loses shop-scoped access (SUPER_ADMIN, who
 *    manages suspended shops, is unaffected).
 */
export function evaluateAuthorization(
  principal: Principal | null | undefined,
  permission: Permission | AnonymousPermission,
  resource?: AuthorizableResource,
  options: PolicyOptions = {},
): AuthorizationDecision {
  if (principal === null || principal === undefined) {
    return deny('UNAUTHENTICATED', 'Authentication is required.');
  }

  if (principal.kind === 'anonymous') {
    if (!isAnonymousPermission(permission)) {
      return deny('FORBIDDEN', 'Anonymous customers cannot perform administrative actions.');
    }
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (principal.expiresAtSeconds <= now) {
      return deny('TOKEN_EXPIRED', 'The anonymous upload token has expired.');
    }
    if (resource === undefined || resource.shopId !== principal.shopId) {
      return deny('FORBIDDEN', 'The token is not valid for this shop.');
    }
    if (permission === 'anonymous-submission.read-status') {
      if (
        principal.submissionId === null ||
        resource.submissionId === undefined ||
        resource.submissionId === null ||
        resource.submissionId !== principal.submissionId
      ) {
        return deny('FORBIDDEN', 'The token is not valid for this submission.');
      }
    } else if (
      principal.submissionId !== null &&
      resource.submissionId !== undefined &&
      resource.submissionId !== principal.submissionId
    ) {
      return deny('FORBIDDEN', 'The token is not valid for this submission.');
    }
    return ALLOWED;
  }

  if (!isPermission(permission)) {
    return deny('FORBIDDEN', 'Unknown permission.');
  }
  if (principal.accountStatus !== 'active') {
    return deny('ACCOUNT_NOT_ACTIVE', 'The administrative account is not active.');
  }
  if (principal.role === 'SUPER_ADMIN' && !principal.mfaVerified) {
    return deny('MFA_REQUIRED', 'Super admin actions require MFA.');
  }
  if (!hasRolePermission(principal.role, permission)) {
    return deny('FORBIDDEN', 'The role does not hold this permission.');
  }
  if (principal.role === 'ADMIN') {
    if (principal.shopStatus !== undefined && principal.shopStatus !== 'active') {
      return deny('SHOP_NOT_ACTIVE', 'The shop is not active.');
    }
    if (resource !== undefined && resource.shopId !== principal.shopId) {
      return deny('FORBIDDEN', 'The resource belongs to another shop.');
    }
  }
  return ALLOWED;
}

/** Boolean wrapper over {@link evaluateAuthorization}. */
export function can(
  principal: Principal | null | undefined,
  permission: Permission | AnonymousPermission,
  resource?: AuthorizableResource,
  options?: PolicyOptions,
): boolean {
  return evaluateAuthorization(principal, permission, resource, options).allowed;
}

/**
 * Throws {@link AuthorizationError} unless the principal may perform
 * `permission` (optionally on `resource`). Call this on the backend for
 * every administrative route, with a principal built by
 * `principalFromVerifiedClaims` / `principalFromAnonymousUploadToken`.
 */
export function assertAuthorized(
  principal: Principal | null | undefined,
  permission: Permission | AnonymousPermission,
  resource?: AuthorizableResource,
  options?: PolicyOptions,
): void {
  const decision = evaluateAuthorization(principal, permission, resource, options);
  if (!decision.allowed) {
    throw new AuthorizationError(decision.code ?? 'FORBIDDEN', decision.reason);
  }
}

/** SUPER_ADMIN actions always require a completed MFA step-up. */
export function requiresMfa(principal: Principal): boolean {
  return principal.kind === 'admin' && principal.role === 'SUPER_ADMIN';
}

export function assertMfaSatisfied(principal: Principal): void {
  if (principal.kind !== 'admin') {
    throw forbidden('MFA applies only to administrative accounts.');
  }
  if (principal.role === 'SUPER_ADMIN' && !principal.mfaVerified) {
    throw new AuthorizationError('MFA_REQUIRED', 'Super admin actions require MFA.');
  }
}

/**
 * Tenant dimension only (ignores permission/MFA/account checks that
 * {@link assertAuthorized} layers on top): may this principal touch data
 * belonging to `shopId` at all?
 */
export function canAccessShop(principal: Principal, shopId: string): boolean {
  if (principal.kind === 'anonymous') {
    return principal.shopId === shopId;
  }
  if (principal.role === 'SUPER_ADMIN') {
    return true;
  }
  return principal.shopId === shopId;
}

function assertAdminActive(principal: AdminPrincipal): void {
  if (principal.accountStatus !== 'active') {
    throw new AuthorizationError('ACCOUNT_NOT_ACTIVE', 'The administrative account is not active.');
  }
  if (
    principal.role === 'ADMIN' &&
    principal.shopStatus !== undefined &&
    principal.shopStatus !== 'active'
  ) {
    throw new AuthorizationError('SHOP_NOT_ACTIVE', 'The shop is not active.');
  }
}

export function assertShopAccess(principal: Principal, shopId: string): void {
  if (principal.kind === 'admin') {
    assertAdminActive(principal);
    assertMfaSatisfied(principal);
  }
  if (!canAccessShop(principal, shopId)) {
    throw forbidden('The resource belongs to another shop.');
  }
}

/**
 * Computes the shop filter a list query must use, so a shop ADMIN can
 * never widen a listing beyond their own shop by passing a `shopId`
 * parameter. Returns `null` for "all shops" (SUPER_ADMIN only).
 */
export function effectiveShopFilter(
  principal: Principal,
  requestedShopId?: string | null,
): string | null {
  if (principal.kind === 'admin') {
    assertAdminActive(principal);
  }
  if (principal.kind === 'anonymous') {
    if (requestedShopId !== undefined && requestedShopId !== null && requestedShopId !== principal.shopId) {
      throw forbidden('The token is not valid for this shop.');
    }
    return principal.shopId;
  }
  if (principal.role === 'ADMIN') {
    const ownShopId = principal.shopId;
    if (ownShopId === null) {
      throw forbidden('The administrative account is not bound to a shop.');
    }
    if (requestedShopId !== undefined && requestedShopId !== null && requestedShopId !== ownShopId) {
      throw forbidden('Shop admins may only access their own shop.');
    }
    return ownShopId;
  }
  return requestedShopId ?? null;
}

/**
 * Asserts a principal may act on one print job/submission. Cross-shop and
 * cross-submission access is denied identically whether or not the job
 * exists in the caller's shop, so job references cannot be probed.
 */
export function assertJobAccess(
  principal: Principal,
  job: { id: string; shopId: string },
): void {
  assertShopAccess(principal, job.shopId);
  if (principal.kind === 'anonymous') {
    if (principal.submissionId === null || principal.submissionId !== job.id) {
      throw forbidden('The token is not valid for this submission.');
    }
  }
}

/**
 * Guard for the shop-admin provisioning path. Only an MFA-verified
 * SUPER_ADMIN may create shop admin accounts, and the account being
 * created can only ever be an ADMIN bound to one shop — there is no path
 * here for minting another SUPER_ADMIN.
 */
export function assertCanCreateShopAdmin(
  actor: Principal | null | undefined,
  input: { shopId: string; role?: string },
): void {
  assertAuthorized(actor, 'shop-admin.create');
  if (typeof input.shopId !== 'string' || input.shopId.trim().length === 0) {
    throw forbidden('A shop admin account must be bound to a shop.');
  }
  if (input.role !== undefined && input.role !== 'ADMIN') {
    throw forbidden('Shop admin accounts can only be created with the ADMIN role.');
  }
}
