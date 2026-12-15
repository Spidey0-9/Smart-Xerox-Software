import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminFetch, createJobViaApi, createTestWorld, type TestWorld } from './helpers.js';

let world: TestWorld;

beforeAll(async () => {
  world = await createTestWorld();
});
afterAll(async () => {
  await world.close();
});

describe('shop administration authorization', () => {
  it('SUPER_ADMIN with MFA can create a shop with a trial subscription', async () => {
    const res = await adminFetch(world, '/api/admin/shops', {
      token: world.superToken,
      method: 'POST',
      body: { name: 'New Corner Xerox', slug: 'new-corner-xerox' },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      shop: { slug: string; status: string };
      subscription: { status: string };
    };
    expect(body.shop.slug).toBe('new-corner-xerox');
    expect(body.subscription.status).toBe('trial');
    expect(world.repo.audit.some((e) => e.action === 'shop.create')).toBe(true);
  });

  it('rejects shop creation without authentication', async () => {
    const res = await adminFetch(world, '/api/admin/shops', {
      method: 'POST',
      body: { name: 'Nope' },
    });
    expect(res.status).toBe(401);
  });

  it('rejects shop creation by a shop ADMIN (platform permission)', async () => {
    const res = await adminFetch(world, '/api/admin/shops', {
      token: world.adminAToken,
      method: 'POST',
      body: { name: 'Nope Shop' },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('enforces MFA for SUPER_ADMIN actions', async () => {
    const res = await adminFetch(world, '/api/admin/shops', {
      token: world.superNoMfaToken,
      method: 'POST',
      body: { name: 'Mfa Shop' },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('MFA_REQUIRED');
  });

  it('creates shop admin accounts bound to exactly one shop', async () => {
    const res = await adminFetch(world, `/api/admin/shops/${world.shopBId}/admins`, {
      token: world.superToken,
      method: 'POST',
      body: { email: 'new-admin@shop-b.test', password: 'shop-admin-password' },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { account: { role: string; shopId: string } };
    expect(body.account.role).toBe('ADMIN');
    expect(body.account.shopId).toBe(world.shopBId);
  });

  it('refuses to mint a SUPER_ADMIN through the shop-admin endpoint', async () => {
    const res = await adminFetch(world, `/api/admin/shops/${world.shopAId}/admins`, {
      token: world.superToken,
      method: 'POST',
      body: { email: 'sneaky@test.dev', password: 'password-123', role: 'SUPER_ADMIN' },
    });
    expect(res.status).toBe(400);
  });

  it('denies shop-admin creation by a shop ADMIN', async () => {
    const res = await adminFetch(world, `/api/admin/shops/${world.shopAId}/admins`, {
      token: world.adminAToken,
      method: 'POST',
      body: { email: 'another@shop-a.test', password: 'password-123' },
    });
    expect(res.status).toBe(403);
  });

  it('suspends and reactivates shops; suspended shop admins lose shop access', async () => {
    const suspend = await adminFetch(world, `/api/admin/shops/${world.shopAId}/suspend`, {
      token: world.superToken,
      method: 'POST',
      body: {},
    });
    expect(suspend.status).toBe(200);

    const list = await adminFetch(world, '/api/admin/jobs', { token: world.adminAToken });
    expect(list.status).toBe(403);
    const listBody = (await list.json()) as { error: { code: string } };
    expect(listBody.error.code).toBe('SHOP_NOT_ACTIVE');

    const activate = await adminFetch(world, `/api/admin/shops/${world.shopAId}/activate`, {
      token: world.superToken,
      method: 'POST',
      body: {},
    });
    expect(activate.status).toBe(200);
    const listAfter = await adminFetch(world, '/api/admin/jobs', { token: world.adminAToken });
    expect(listAfter.status).toBe(200);
  });

  it('deactivating an admin account revokes its API access', async () => {
    const deactivate = await adminFetch(world, `/api/admin/users/${world.adminBId}/deactivate`, {
      token: world.superToken,
      method: 'POST',
      body: {},
    });
    expect(deactivate.status).toBe(200);
    const body = (await deactivate.json()) as { account: { status: string } };
    expect(body.account.status).toBe('deactivated');

    const list = await adminFetch(world, '/api/admin/jobs', { token: world.adminBToken });
    expect(list.status).toBe(403);

    const reactivate = await adminFetch(world, `/api/admin/users/${world.adminBId}/activate`, {
      token: world.superToken,
      method: 'POST',
      body: {},
    });
    expect(reactivate.status).toBe(200);
  });

  it('manages subscriptions only as SUPER_ADMIN', async () => {
    const denied = await adminFetch(world, `/api/admin/shops/${world.shopAId}/subscription`, {
      token: world.adminAToken,
      method: 'PUT',
      body: { status: 'cancelled' },
    });
    expect(denied.status).toBe(403);

    const ok = await adminFetch(world, `/api/admin/shops/${world.shopAId}/subscription`, {
      token: world.superToken,
      method: 'PUT',
      body: { status: 'active' },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { subscription: { status: string } };
    expect(body.subscription.status).toBe('active');
  });

  it('cross-shop job access is denied as not-found for shop admins', async () => {
    const jobB = await createJobViaApi(world, { slug: 'shop-b' });
    const res = await adminFetch(world, `/api/admin/jobs/${jobB.submissionId}`, {
      token: world.adminAToken,
    });
    expect(res.status).toBe(404);

    const approve = await adminFetch(world, `/api/admin/jobs/${jobB.submissionId}/approve`, {
      token: world.adminAToken,
      method: 'POST',
      body: {},
    });
    expect(approve.status).toBe(404);
  });

  it('reads audit logs only for MFA-verified SUPER_ADMIN', async () => {
    const denied = await adminFetch(world, '/api/admin/audit-logs', { token: world.superNoMfaToken });
    expect(denied.status).toBe(403);

    const ok = await adminFetch(world, '/api/admin/audit-logs', { token: world.superToken });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { entries: Array<{ action: string }> };
    expect(body.entries.some((e) => e.action === 'shop.create')).toBe(true);
  });
});
