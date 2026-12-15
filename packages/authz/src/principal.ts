import {
  isAccountStatus,
  isAuthenticatedRole,
  isShopStatus,
  ANONYMOUS_UPLOAD_TOKEN_SCOPE,
  type AdminPrincipal,
  type AnonymousPrincipal,
  type AnonymousUploadTokenClaims,
} from '@smart-xerox/shared-types';
import { AuthorizationError, invalidClaims } from './errors.js';

export interface PrincipalOptions {
  /** Seconds since epoch. Injectable for tests; defaults to wall clock. */
  nowSeconds?: number;
  /** Allowed clock skew for `iat` checks, in seconds (default 60). */
  clockSkewSeconds?: number;
}

function nowSeconds(options: PrincipalOptions): number {
  return options.nowSeconds ?? Math.floor(Date.now() / 1000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * Builds an {@link AdminPrincipal} from *server-verified* auth claims.
 *
 * Trust boundary: the caller (auth middleware / session loader running on
 * the backend) must have already verified the token signature, issuer and
 * audience, and enriched `accountStatus`/`shopStatus` from the database.
 * This function then validates the claims' shape and bindings so a forged
 * or confused claim set fails closed:
 *
 * - `role` must be exactly `SUPER_ADMIN` or `ADMIN` (`CUSTOMER`, missing
 *   and lower-case roles are rejected — customers are anonymous).
 * - `ADMIN` must be bound to exactly one shop (`shopId` required).
 * - `SUPER_ADMIN` must be platform-wide (`shopId` must be absent/null).
 * - Expired tokens and tokens issued in the future are rejected.
 *
 * It never reads role/shop from request input; route handlers must call
 * this with the verified session claims, not with `req.body`/`req.query`.
 * A SUPER_ADMIN principal with `mfaVerified: false` is valid here but is
 * denied by every policy check in `policy.ts` until MFA completes.
 */
export function principalFromVerifiedClaims(
  claims: unknown,
  options: PrincipalOptions = {},
): AdminPrincipal {
  if (!isRecord(claims)) {
    throw invalidClaims('Auth claims must be an object.');
  }
  const now = nowSeconds(options);
  const skew = options.clockSkewSeconds ?? 60;

  const userId = nonEmptyString(claims['sub']);
  if (userId === null) {
    throw invalidClaims('Auth claims are missing a subject (`sub`).');
  }
  if (!isAuthenticatedRole(claims['role'])) {
    throw invalidClaims('Auth claims carry no recognised administrative role.');
  }
  const role = claims['role'];

  const rawShopId = claims['shopId'];
  let shopId: string | null;
  if (role === 'ADMIN') {
    shopId = nonEmptyString(rawShopId);
    if (shopId === null) {
      throw invalidClaims('ADMIN claims must be bound to exactly one shop.');
    }
  } else {
    if (rawShopId !== undefined && rawShopId !== null) {
      throw invalidClaims('SUPER_ADMIN claims must not be bound to a single shop.');
    }
    shopId = null;
  }

  const rawAccountStatus = claims['accountStatus'];
  if (rawAccountStatus !== undefined && !isAccountStatus(rawAccountStatus)) {
    throw invalidClaims('Auth claims carry an unrecognised account status.');
  }
  const rawShopStatus = claims['shopStatus'];
  if (rawShopStatus !== undefined && !isShopStatus(rawShopStatus)) {
    throw invalidClaims('Auth claims carry an unrecognised shop status.');
  }

  const exp = claims['exp'];
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw invalidClaims('Auth claims are missing a numeric expiry (`exp`).');
  }
  if (exp <= now) {
    throw invalidClaims('Auth claims have expired.');
  }
  const iat = claims['iat'];
  if (iat !== undefined && (typeof iat !== 'number' || !Number.isFinite(iat) || iat > now + skew)) {
    throw invalidClaims('Auth claims were issued in the future.');
  }

  const principal: AdminPrincipal = {
    kind: 'admin',
    userId,
    role,
    shopId,
    accountStatus: rawAccountStatus ?? 'active',
    mfaVerified: claims['mfaVerified'] === true,
  };
  if (rawShopStatus !== undefined) {
    principal.shopStatus = rawShopStatus;
  }
  return principal;
}

/**
 * Builds an {@link AnonymousPrincipal} from token payload claims. Only the
 * anonymous-token verifier in this package should call this, after the
 * HMAC signature and expiry have been verified.
 */
export function anonymousPrincipalFromTokenClaims(
  claims: unknown,
  options: PrincipalOptions = {},
): AnonymousPrincipal {
  if (!isRecord(claims)) {
    throw invalidClaims('Anonymous token claims must be an object.');
  }
  const now = nowSeconds(options);

  if (claims['scope'] !== ANONYMOUS_UPLOAD_TOKEN_SCOPE) {
    throw invalidClaims('Anonymous token has an unrecognised scope.');
  }
  const shopId = nonEmptyString(claims['shopId']);
  if (shopId === null) {
    throw invalidClaims('Anonymous token is not bound to a shop.');
  }
  const rawSubmissionId = claims['submissionId'];
  const submissionId =
    rawSubmissionId === undefined || rawSubmissionId === null
      ? null
      : nonEmptyString(rawSubmissionId);
  if (rawSubmissionId !== undefined && rawSubmissionId !== null && submissionId === null) {
    throw invalidClaims('Anonymous token carries an invalid submission binding.');
  }
  const tokenId = nonEmptyString(claims['jti']);
  if (tokenId === null) {
    throw invalidClaims('Anonymous token is missing its token id (`jti`).');
  }
  const exp = claims['exp'];
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw invalidClaims('Anonymous token is missing a numeric expiry (`exp`).');
  }
  if (exp <= now) {
    throw new AuthorizationError('TOKEN_EXPIRED', 'Anonymous token has expired.');
  }
  const iat = claims['iat'];
  if (iat !== undefined && (typeof iat !== 'number' || !Number.isFinite(iat) || iat > now + 60)) {
    throw invalidClaims('Anonymous token was issued in the future.');
  }

  const verified: AnonymousUploadTokenClaims = {
    scope: ANONYMOUS_UPLOAD_TOKEN_SCOPE,
    shopId,
    submissionId,
    jti: tokenId,
    iat: typeof iat === 'number' ? iat : now,
    exp,
  };
  return {
    kind: 'anonymous',
    shopId: verified.shopId,
    submissionId: verified.submissionId,
    tokenId: verified.jti,
    expiresAtSeconds: verified.exp,
  };
}

export function isSuperAdmin(principal: AdminPrincipal): boolean {
  return principal.role === 'SUPER_ADMIN';
}

export function isShopAdmin(principal: AdminPrincipal): boolean {
  return principal.role === 'ADMIN';
}
