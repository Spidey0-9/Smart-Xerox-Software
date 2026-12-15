import { createHash, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AuthorizationError,
  principalFromVerifiedClaims,
} from '@smart-xerox/authz';
import type { AdminPrincipal, AuthenticatedRole } from '@smart-xerox/shared-types';
import type { RequestHandler } from 'express';
import { unauthorized } from './errors.js';
import type { CloudRepository, RegisteredDeviceRecord } from './repository.js';

// Express request augmentation (cloud-api only).
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: AdminPrincipal;
      device?: RegisteredDeviceRecord;
    }
  }
}

export interface VerifiedAccessToken {
  userId: string;
  email: string;
  /** True only when the Supabase session completed MFA step-up (aal2). */
  mfaVerified: boolean;
  expiresAtSeconds: number;
  issuedAtSeconds?: number;
}

export interface SignInResult {
  accessToken: string;
  tokenType: string;
  expiresInSeconds: number;
  userId: string;
  email: string;
  role: AuthenticatedRole | null;
  shopId: string | null;
  mfaVerified: boolean;
}

/**
 * Server-side identity verification boundary.
 * Production: Supabase Auth (getUser verifies the JWT against Supabase;
 * the payload's aal/exp claims are only read after that verification).
 * Tests inject a fake implementing the same interface.
 */
export interface AdminAuthService {
  verifyAccessToken(token: string): Promise<VerifiedAccessToken>;
  signInWithPassword(email: string, password: string): Promise<SignInResult>;
}

/** Creates Supabase Auth users (service_role client, server-only). */
export interface UserProvisioningService {
  createUser(input: { email: string; password: string }): Promise<{ id: string; email: string }>;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class SupabaseAdminAuthService implements AdminAuthService {
  constructor(private readonly client: SupabaseClient) {}

  async verifyAccessToken(token: string): Promise<VerifiedAccessToken> {
    const { data, error } = await this.client.auth.getUser(token);
    if (error || !data.user) {
      throw unauthorized('Access token is invalid or expired.');
    }
    // Signature/issuer/expiry have now been verified by Supabase; only
    // then is it safe to read aal/exp from the payload.
    const payload = decodeJwtPayload(token);
    const exp = typeof payload?.['exp'] === 'number' ? (payload['exp'] as number) : Math.floor(Date.now() / 1000) + 3600;
    const iat = typeof payload?.['iat'] === 'number' ? (payload['iat'] as number) : undefined;
    return {
      userId: data.user.id,
      email: data.user.email ?? '',
      mfaVerified: payload?.['aal'] === 'aal2',
      expiresAtSeconds: exp,
      ...(iat !== undefined ? { issuedAtSeconds: iat } : {}),
    };
  }

  async signInWithPassword(email: string, password: string): Promise<SignInResult> {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data.session || !data.user) {
      throw unauthorized('Invalid email or password.');
    }
    const payload = decodeJwtPayload(data.session.access_token);
    const roleRaw = payload?.['role'];
    const shopRaw = payload?.['shopId'] ?? payload?.['shop_id'];
    return {
      accessToken: data.session.access_token,
      tokenType: data.session.token_type,
      expiresInSeconds: data.session.expires_in ?? 3600,
      userId: data.user.id,
      email: data.user.email ?? email,
      role: roleRaw === 'SUPER_ADMIN' || roleRaw === 'ADMIN' ? roleRaw : null,
      shopId: typeof shopRaw === 'string' ? shopRaw : null,
      mfaVerified: payload?.['aal'] === 'aal2',
    };
  }
}

export class SupabaseUserProvisioningService implements UserProvisioningService {
  constructor(private readonly client: SupabaseClient) {}

  async createUser(input: { email: string; password: string }): Promise<{ id: string; email: string }> {
    const { data, error } = await this.client.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new Error(`Failed to create auth user: ${error?.message ?? 'unknown error'}`);
    }
    return { id: data.user.id, email: data.user.email ?? input.email };
  }
}

/**
 * Builds the trusted AdminPrincipal for a request: verifies the bearer
 * token via AdminAuthService, loads the authoritative account row (never
 * trusting role/shop claims from the client), enriches account/shop
 * status, then runs the @smart-xerox/authz principal validator.
 */
export function authenticateAdmin(
  auth: AdminAuthService,
  repo: CloudRepository,
): RequestHandler {
  return async (req, _res, next) => {
    try {
      const header = req.header('authorization') ?? '';
      const match = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (!match?.[1]) {
        throw unauthorized('A bearer access token is required.');
      }
      const verified = await auth.verifyAccessToken(match[1]);
      const account = await repo.getUserAccountById(verified.userId);
      if (!account) {
        throw unauthorized('No administrative account exists for this token.');
      }
      let shopStatus: AdminPrincipal['shopStatus'];
      if (account.shopId) {
        const shop = await repo.getShopById(account.shopId);
        shopStatus = shop?.status ?? 'suspended';
      }
      const principal = principalFromVerifiedClaims({
        sub: account.id,
        role: account.role,
        shopId: account.shopId,
        accountStatus: account.status,
        ...(shopStatus !== undefined ? { shopStatus } : {}),
        mfaVerified: verified.mfaVerified,
        exp: verified.expiresAtSeconds,
        ...(verified.issuedAtSeconds !== undefined ? { iat: verified.issuedAtSeconds } : {}),
      });
      req.principal = principal;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function hashDeviceSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function deviceSecretMatches(secret: string, expectedHashHex: string): boolean {
  const provided = Buffer.from(hashDeviceSecret(secret), 'utf8');
  const expected = Buffer.from(expectedHashHex, 'utf8');
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/**
 * Authenticates a registered desktop device by device id + secret.
 * The desktop initiates this outbound connection to the cloud API; the
 * desktop itself never listens on a public port.
 */
export function authenticateDevice(repo: CloudRepository): RequestHandler {
  return async (req, _res, next) => {
    try {
      const deviceId =
        req.header('x-device-id') ??
        (typeof req.params['deviceId'] === 'string' ? req.params['deviceId'] : undefined) ??
        (typeof req.query['deviceId'] === 'string' ? (req.query['deviceId'] as string) : undefined);
      const authHeader = req.header('authorization') ?? '';
      const bearer = /^Bearer\s+(.+)$/i.exec(authHeader.trim())?.[1];
      const secret = req.header('x-device-secret') ?? bearer;
      if (!deviceId || !secret) {
        throw unauthorized('Registered device credentials are required.');
      }
      const device = await repo.getDeviceById(deviceId);
      if (!device || device.status !== 'active' || !deviceSecretMatches(secret, device.deviceSecretHash)) {
        throw unauthorized('Registered device credentials are invalid.');
      }
      const shop = await repo.getShopById(device.shopId);
      if (!shop || shop.status !== 'active') {
        throw new AuthorizationError('SHOP_NOT_ACTIVE', 'The shop is not active.');
      }
      req.device = device;
      next();
    } catch (error) {
      next(error);
    }
  };
}
