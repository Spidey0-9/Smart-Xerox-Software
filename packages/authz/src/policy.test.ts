import { describe, expect, it } from 'vitest';
import type {
  AdminPrincipal,
  AnonymousPrincipal,
  Permission,
} from '@smart-xerox/shared-types';
import { AuthorizationError } from './errors.js';
import {
  assertAuthorized,
  assertCanCreateShopAdmin,
  assertJobAccess,
  assertMfaSatisfied,
  can,
  effectiveShopFilter,
  evaluateAuthorization,
} from './policy.js';

const NOW = 1_700_000_000;

const shopAdmin: AdminPrincipal = {
  kind: 'admin',
  userId: 'admin-a',
  role: 'ADMIN',
  shopId: 'shop-a',
  accountStatus: 'active',
  mfaVerified: false,
};

const superAdmin: AdminPrincipal = {
  kind: 'admin',
  userId: 'root',
  role: 'SUPER_ADMIN',
  shopId: null,
  accountStatus: 'active',
  mfaVerified: true,
};

const superAdminNoMfa: AdminPrincipal = { ...superAdmin, mfaVerified: false };

const customer: AnonymousPrincipal = {
  kind: 'anonymous',
  shopId: 'shop-a',
  submissionId: 'job-1',
  tokenId: 'tok-1',
  expiresAtSeconds: NOW + 600,
};

function expectDenied(
  run: () => unknown,
  code: AuthorizationError['code'],
): void {
  try {
    run();
    expect.unreachable(`expected denial with code ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe(code);
  }
}

describe('evaluateAuthorization: unauthenticated & anonymous', () => {
  it('denies a missing principal', () => {
    expect(evaluateAuthorization(null, 'submission.read')).toMatchObject({
      allowed: false,
      code: 'UNAUTHENTICATED',
    });
    expect(can(undefined, 'shop.read')).toBe(false);
  });

  it('lets a customer upload only to their token shop', () => {
    expect(can(customer, 'anonymous-upload.create', { shopId: 'shop-a' }, { nowSeconds: NOW })).toBe(true);
    expect(can(customer, 'anonymous-upload.create', { shopId: 'shop-a', submissionId: 'job-1' }, { nowSeconds: NOW })).toBe(true);
    expect(can(customer, 'anonymous-upload.create', { shopId: 'shop-b' }, { nowSeconds: NOW })).toBe(false);
  });

  it('lets a customer read only their own submission status', () => {
    expect(
      can(customer, 'anonymous-submission.read-status', { shopId: 'shop-a', submissionId: 'job-1' }, { nowSeconds: NOW }),
    ).toBe(true);
    expect(
      can(customer, 'anonymous-submission.read-status', { shopId: 'shop-a', submissionId: 'job-2' }, { nowSeconds: NOW }),
    ).toBe(false);
    expect(can(customer, 'anonymous-submission.read-status', { shopId: 'shop-a' }, { nowSeconds: NOW })).toBe(false);
  });

  it('never lets a customer perform an administrative action', () => {
    const adminPermissions: Permission[] = ['submission.approve', 'submission.read', 'shop.read', 'audit-log.read'];
    for (const permission of adminPermissions) {
      expect(
        can(customer, permission, { shopId: 'shop-a', submissionId: 'job-1' }, { nowSeconds: NOW }),
      ).toBe(false);
    }
  });

  it('denies an expired anonymous token', () => {
    expect(
      evaluateAuthorization(customer, 'anonymous-upload.create', { shopId: 'shop-a' }, {
        nowSeconds: NOW + 601,
      }).code,
    ).toBe('TOKEN_EXPIRED');
  });
});

describe('evaluateAuthorization: shop ADMIN', () => {
  it('holds every shop-scoped permission for their own shop', () => {
    const own = { shopId: 'shop-a', submissionId: 'job-1' };
    for (const permission of [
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
    ] as const) {
      expect(can(shopAdmin, permission, own), permission).toBe(true);
    }
  });

  it('is tenant-isolated: another shop\'s data is denied', () => {
    expect(can(shopAdmin, 'submission.read', { shopId: 'shop-b' })).toBe(false);
    expect(can(shopAdmin, 'submission.preview', { shopId: 'shop-b', submissionId: 'job-9' })).toBe(false);
    expectDenied(
      () => assertAuthorized(shopAdmin, 'submission.approve', { shopId: 'shop-b' }),
      'FORBIDDEN',
    );
  });

  it('holds no platform permission', () => {
    for (const permission of [
      'shop.create',
      'shop.read',
      'shop.update',
      'shop.suspend',
      'shop-admin.create',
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
    ] as const) {
      expect(can(shopAdmin, permission), permission).toBe(false);
    }
  });

  it('loses all access when pending, deactivated or suspended', () => {
    for (const accountStatus of ['pending', 'deactivated', 'suspended'] as const) {
      const principal: AdminPrincipal = { ...shopAdmin, accountStatus };
      expect(can(principal, 'submission.read', { shopId: 'shop-a' })).toBe(false);
      expectDenied(
        () => assertAuthorized(principal, 'submission.read', { shopId: 'shop-a' }),
        'ACCOUNT_NOT_ACTIVE',
      );
    }
  });

  it('loses shop access when the shop itself is not active', () => {
    const principal: AdminPrincipal = { ...shopAdmin, shopStatus: 'suspended' };
    expect(can(principal, 'submission.read', { shopId: 'shop-a' })).toBe(false);
    expect(evaluateAuthorization(principal, 'submission.read', { shopId: 'shop-a' }).code).toBe(
      'SHOP_NOT_ACTIVE',
    );
  });
});

describe('evaluateAuthorization: SUPER_ADMIN', () => {
  it('holds platform and shop permissions for any shop (with MFA)', () => {
    expect(can(superAdmin, 'shop.create')).toBe(true);
    expect(can(superAdmin, 'shop-admin.create')).toBe(true);
    expect(can(superAdmin, 'subscription.manage')).toBe(true);
    expect(can(superAdmin, 'platform.health.read')).toBe(true);
    expect(can(superAdmin, 'platform.storage.read')).toBe(true);
    expect(can(superAdmin, 'platform.analytics.read')).toBe(true);
    expect(can(superAdmin, 'platform.settings.manage')).toBe(true);
    expect(can(superAdmin, 'audit-log.read')).toBe(true);
    expect(can(superAdmin, 'submission.approve', { shopId: 'shop-b' })).toBe(true);
  });

  it('is denied everything without MFA, with a dedicated code', () => {
    expect(can(superAdminNoMfa, 'shop.create')).toBe(false);
    expect(evaluateAuthorization(superAdminNoMfa, 'audit-log.read').code).toBe('MFA_REQUIRED');
    expectDenied(() => assertMfaSatisfied(superAdminNoMfa), 'MFA_REQUIRED');
    expect(() => assertMfaSatisfied(shopAdmin)).not.toThrow();
    expect(() => assertMfaSatisfied(superAdmin)).not.toThrow();
  });

  it('is denied when the super admin account is not active', () => {
    const principal: AdminPrincipal = { ...superAdmin, accountStatus: 'suspended' };
    expect(can(principal, 'shop.read')).toBe(false);
  });
});

describe('tenant helpers', () => {
  it('forces a list filter to the admin\'s own shop and rejects widening', () => {
    expect(effectiveShopFilter(shopAdmin)).toBe('shop-a');
    expect(effectiveShopFilter(shopAdmin, 'shop-a')).toBe('shop-a');
    expectDenied(() => effectiveShopFilter(shopAdmin, 'shop-b'), 'FORBIDDEN');
  });

  it('gives SUPER_ADMIN an unfiltered (null = all shops) filter by default', () => {
    expect(effectiveShopFilter(superAdmin)).toBeNull();
    expect(effectiveShopFilter(superAdmin, 'shop-b')).toBe('shop-b');
  });

  it('pins anonymous list filters to the token shop', () => {
    expect(effectiveShopFilter(customer)).toBe('shop-a');
    expectDenied(() => effectiveShopFilter(customer, 'shop-b'), 'FORBIDDEN');
  });

  it('denies tenant helpers when the admin account or shop is not active', () => {
    const suspendedShop: AdminPrincipal = { ...shopAdmin, shopStatus: 'suspended' };
    expectDenied(() => effectiveShopFilter(suspendedShop), 'SHOP_NOT_ACTIVE');
    expectDenied(
      () => assertJobAccess(suspendedShop, { id: 'job-1', shopId: 'shop-a' }),
      'SHOP_NOT_ACTIVE',
    );
    const suspendedAccount: AdminPrincipal = { ...shopAdmin, accountStatus: 'deactivated' };
    expectDenied(() => effectiveShopFilter(suspendedAccount), 'ACCOUNT_NOT_ACTIVE');
  });

  it('asserts job access per tenant and per anonymous submission', () => {
    expect(() => assertJobAccess(shopAdmin, { id: 'job-1', shopId: 'shop-a' })).not.toThrow();
    expectDenied(() => assertJobAccess(shopAdmin, { id: 'job-9', shopId: 'shop-b' }), 'FORBIDDEN');
    expect(() => assertJobAccess(superAdmin, { id: 'job-9', shopId: 'shop-b' })).not.toThrow();
    expect(() => assertJobAccess(customer, { id: 'job-1', shopId: 'shop-a' })).not.toThrow();
    expectDenied(() => assertJobAccess(customer, { id: 'job-2', shopId: 'shop-a' }), 'FORBIDDEN');
    expectDenied(() => assertJobAccess(customer, { id: 'job-1', shopId: 'shop-b' }), 'FORBIDDEN');
  });
});

describe('assertCanCreateShopAdmin', () => {
  it('allows only an MFA-verified SUPER_ADMIN to create an ADMIN for a shop', () => {
    expect(() => assertCanCreateShopAdmin(superAdmin, { shopId: 'shop-a' })).not.toThrow();
    expect(() => assertCanCreateShopAdmin(superAdmin, { shopId: 'shop-a', role: 'ADMIN' })).not.toThrow();
    expectDenied(() => assertCanCreateShopAdmin(superAdminNoMfa, { shopId: 'shop-a' }), 'MFA_REQUIRED');
    expectDenied(() => assertCanCreateShopAdmin(shopAdmin, { shopId: 'shop-a' }), 'FORBIDDEN');
    expectDenied(() => assertCanCreateShopAdmin(null, { shopId: 'shop-a' }), 'UNAUTHENTICATED');
  });

  it('can never mint a SUPER_ADMIN or an unbound account through this path', () => {
    expectDenied(
      () => assertCanCreateShopAdmin(superAdmin, { shopId: 'shop-a', role: 'SUPER_ADMIN' }),
      'FORBIDDEN',
    );
    expectDenied(() => assertCanCreateShopAdmin(superAdmin, { shopId: ' ' }), 'FORBIDDEN');
  });
});
