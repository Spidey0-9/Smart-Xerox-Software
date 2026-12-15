import { describe, expect, it } from 'vitest';
import { principalFromVerifiedClaims } from './principal.js';
import { AuthorizationError } from './errors.js';

const NOW = 1_700_000_000;

function expectInvalidClaims(run: () => unknown): void {
  try {
    run();
    expect.unreachable('expected invalid claims to be rejected');
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe('INVALID_CLAIMS');
  }
}

describe('principalFromVerifiedClaims', () => {
  it('builds a shop-bound ADMIN principal', () => {
    const principal = principalFromVerifiedClaims(
      {
        sub: 'admin-1',
        role: 'ADMIN',
        shopId: 'shop-a',
        accountStatus: 'active',
        mfaVerified: false,
        iat: NOW - 10,
        exp: NOW + 3600,
      },
      { nowSeconds: NOW },
    );
    expect(principal).toMatchObject({
      kind: 'admin',
      userId: 'admin-1',
      role: 'ADMIN',
      shopId: 'shop-a',
      accountStatus: 'active',
      mfaVerified: false,
    });
  });

  it('builds a platform-wide SUPER_ADMIN principal with null shopId', () => {
    const principal = principalFromVerifiedClaims(
      { sub: 'root-1', role: 'SUPER_ADMIN', shopId: null, mfaVerified: true, exp: NOW + 3600 },
      { nowSeconds: NOW },
    );
    expect(principal.shopId).toBeNull();
    expect(principal.mfaVerified).toBe(true);
  });

  it('rejects CUSTOMER and any non-admin role (customers are anonymous)', () => {
    for (const role of ['CUSTOMER', 'customer', 'USER', '', undefined, null, 42]) {
      expectInvalidClaims(() =>
        principalFromVerifiedClaims({ sub: 'x', role, exp: NOW + 60 }, { nowSeconds: NOW }),
      );
    }
  });

  it('rejects non-object claims and a missing subject', () => {
    expectInvalidClaims(() => principalFromVerifiedClaims(null, { nowSeconds: NOW }));
    expectInvalidClaims(() => principalFromVerifiedClaims('SUPER_ADMIN', { nowSeconds: NOW }));
    expectInvalidClaims(() =>
      principalFromVerifiedClaims({ role: 'ADMIN', shopId: 's', exp: NOW + 60 }, { nowSeconds: NOW }),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: '  ', role: 'ADMIN', shopId: 's', exp: NOW + 60 },
        { nowSeconds: NOW },
      ),
    );
  });

  it('requires exactly one shop for ADMIN and none for SUPER_ADMIN', () => {
    expectInvalidClaims(() =>
      principalFromVerifiedClaims({ sub: 'a', role: 'ADMIN', exp: NOW + 60 }, { nowSeconds: NOW }),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims({ sub: 'a', role: 'ADMIN', shopId: '', exp: NOW + 60 }, { nowSeconds: NOW }),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: 'r', role: 'SUPER_ADMIN', shopId: 'shop-a', exp: NOW + 60 },
        { nowSeconds: NOW },
      ),
    );
  });

  it('rejects expired tokens and tokens issued in the future', () => {
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: 'a', role: 'ADMIN', shopId: 's', exp: NOW - 1 },
        { nowSeconds: NOW },
      ),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: 'a', role: 'ADMIN', shopId: 's', iat: NOW + 3600, exp: NOW + 7200 },
        { nowSeconds: NOW },
      ),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims({ sub: 'a', role: 'ADMIN', shopId: 's' }, { nowSeconds: NOW }),
    );
  });

  it('rejects unrecognised account/shop statuses and defaults a missing status to active', () => {
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: 'a', role: 'ADMIN', shopId: 's', accountStatus: 'everything', exp: NOW + 60 },
        { nowSeconds: NOW },
      ),
    );
    expectInvalidClaims(() =>
      principalFromVerifiedClaims(
        { sub: 'a', role: 'ADMIN', shopId: 's', shopStatus: 'banana', exp: NOW + 60 },
        { nowSeconds: NOW },
      ),
    );
    const principal = principalFromVerifiedClaims(
      { sub: 'a', role: 'ADMIN', shopId: 's', exp: NOW + 60 },
      { nowSeconds: NOW },
    );
    expect(principal.accountStatus).toBe('active');
    expect(principal.mfaVerified).toBe(false);
  });

  it('carries a non-active account status through for the policy layer to deny', () => {
    const principal = principalFromVerifiedClaims(
      { sub: 'a', role: 'ADMIN', shopId: 's', accountStatus: 'suspended', exp: NOW + 60 },
      { nowSeconds: NOW },
    );
    expect(principal.accountStatus).toBe('suspended');
  });
});
