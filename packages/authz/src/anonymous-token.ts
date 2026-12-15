import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ANONYMOUS_UPLOAD_TOKEN_SCOPE,
  type AnonymousPrincipal,
  type AnonymousUploadTokenClaims,
} from '@smart-xerox/shared-types';
import { AuthorizationError } from './errors.js';
import { anonymousPrincipalFromTokenClaims } from './principal.js';

/**
 * Short-lived, server-signed tokens for the anonymous QR upload flow.
 *
 * Format: `v1.<base64url(payloadJson)>.<base64url(hmac-sha256)>`. The
 * payload binds the token to one shop and optionally one submission;
 * the signature is made with a server-only secret (env var, never shipped
 * to the desktop app or customer web). Verification is constant-time and
 * re-checks scope, bindings and lifetime — a token can never be used for
 * another shop, another submission, or past the hard lifetime cap, even
 * if a correctly-signed token somehow claimed otherwise.
 */

export const ANONYMOUS_UPLOAD_TOKEN_DEFAULT_TTL_SECONDS = 600; // 10 minutes
export const ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS = 900; // 15 minutes, hard cap

export interface IssueAnonymousUploadTokenInput {
  shopId: string;
  /** Bind to one submission once it exists; null/omitted before upload. */
  submissionId?: string | null;
  ttlSeconds?: number;
  tokenId?: string;
  nowSeconds?: number;
}

export interface VerifyAnonymousUploadTokenOptions {
  nowSeconds?: number;
  clockSkewSeconds?: number;
  expectedShopId?: string;
  expectedSubmissionId?: string;
}

function assertUsableSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new AuthorizationError(
      'TOKEN_INVALID',
      'Anonymous upload tokens require a server secret of at least 32 characters.',
    );
  }
}

function sign(payloadSegment: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadSegment).digest('base64url');
}

export function issueAnonymousUploadToken(
  secret: string,
  input: IssueAnonymousUploadTokenInput,
): string {
  assertUsableSecret(secret);
  if (typeof input.shopId !== 'string' || input.shopId.trim().length === 0) {
    throw new AuthorizationError('TOKEN_INVALID', 'An anonymous upload token must be bound to a shop.');
  }
  if (
    input.submissionId !== undefined &&
    input.submissionId !== null &&
    (typeof input.submissionId !== 'string' || input.submissionId.trim().length === 0)
  ) {
    throw new AuthorizationError('TOKEN_INVALID', 'Anonymous token submission binding is invalid.');
  }
  const ttlSeconds = input.ttlSeconds ?? ANONYMOUS_UPLOAD_TOKEN_DEFAULT_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds <= 0 ||
    ttlSeconds > ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS
  ) {
    throw new AuthorizationError(
      'TOKEN_INVALID',
      `Anonymous upload token TTL must be between 1 and ${ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS} seconds.`,
    );
  }
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: AnonymousUploadTokenClaims = {
    scope: ANONYMOUS_UPLOAD_TOKEN_SCOPE,
    shopId: input.shopId,
    submissionId: input.submissionId ?? null,
    jti: input.tokenId ?? randomUUID(),
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };
  const payloadSegment = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `v1.${payloadSegment}.${sign(payloadSegment, secret)}`;
}

/**
 * Verifies signature, scope, lifetime cap and (when requested) the
 * expected shop/submission binding, returning the trusted claims.
 */
export function verifyAnonymousUploadToken(
  token: string,
  secret: string,
  options: VerifyAnonymousUploadTokenOptions = {},
): AnonymousUploadTokenClaims {
  assertUsableSecret(secret);
  const invalid = (message: string): AuthorizationError =>
    new AuthorizationError('TOKEN_INVALID', message);

  if (typeof token !== 'string') {
    throw invalid('Anonymous upload token must be a string.');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || parts[1] === undefined || parts[2] === undefined) {
    throw invalid('Anonymous upload token is malformed.');
  }
  const [, payloadSegment, signature] = parts as [string, string, string];

  const expected = Buffer.from(sign(payloadSegment, secret), 'utf8');
  const provided = Buffer.from(signature, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw invalid('Anonymous upload token signature is invalid.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as unknown;
  } catch {
    throw invalid('Anonymous upload token payload is not valid.');
  }

  // Reuse the principal parser for shape/scope/expiry validation.
  let principal: AnonymousPrincipal;
  try {
    principal = anonymousPrincipalFromTokenClaims(parsed, {
      nowSeconds: options.nowSeconds,
      clockSkewSeconds: options.clockSkewSeconds,
    });
  } catch (error) {
    if (error instanceof AuthorizationError && error.code === 'TOKEN_EXPIRED') {
      throw error;
    }
    throw invalid('Anonymous upload token claims are invalid.');
  }
  const claims = parsed as AnonymousUploadTokenClaims;

  if (!Number.isInteger(claims.exp) || !Number.isInteger(claims.iat)) {
    throw invalid('Anonymous upload token timestamps are invalid.');
  }
  const ttl = claims.exp - claims.iat;
  if (ttl <= 0 || ttl > ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS) {
    throw invalid('Anonymous upload token lifetime exceeds the maximum allowed.');
  }
  if (options.expectedShopId !== undefined && options.expectedShopId !== principal.shopId) {
    throw new AuthorizationError('TOKEN_SCOPE_MISMATCH', 'Token is not valid for this shop.');
  }
  if (
    options.expectedSubmissionId !== undefined &&
    options.expectedSubmissionId !== principal.submissionId
  ) {
    throw new AuthorizationError('TOKEN_SCOPE_MISMATCH', 'Token is not valid for this submission.');
  }
  return claims;
}

/** Verifies a token and returns the anonymous principal for policy checks. */
export function principalFromAnonymousUploadToken(
  token: string,
  secret: string,
  options: VerifyAnonymousUploadTokenOptions = {},
): AnonymousPrincipal {
  const claims = verifyAnonymousUploadToken(token, secret, options);
  return anonymousPrincipalFromTokenClaims(claims, { nowSeconds: options.nowSeconds });
}
