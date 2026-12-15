import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { SupabaseCloudRepository } from '../src/supabase-repository.js';

/**
 * Live-Supabase integration test, opt-in only:
 *
 *   SUPABASE_INTEGRATION_TEST=1 SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... pnpm test
 *
 * Requires the Phase 2 migration applied (e.g. `supabase start` locally +
 * `supabase db push`, or applied to a hosted project). Skipped by default
 * so the standard unit suite stays hermetic with mocked Supabase services.
 */
const enabled =
  process.env['SUPABASE_INTEGRATION_TEST'] === '1' &&
  Boolean(process.env['SUPABASE_URL']) &&
  Boolean(process.env['SUPABASE_SERVICE_ROLE_KEY']);

describe.skipIf(!enabled)('Supabase repository (live)', () => {
  it('creates and reads back a shop via create_shop_atomic', async () => {
    const client = createClient(
      process.env['SUPABASE_URL'] as string,
      process.env['SUPABASE_SERVICE_ROLE_KEY'] as string,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const repo = new SupabaseCloudRepository(client);
    const now = new Date().toISOString();
    const shopId = randomUUID();
    const slug = `integration-${randomUUID().slice(0, 8)}`;
    const created = await repo.createShopAtomic({
      shop: {
        id: shopId,
        slug,
        name: 'Integration Shop',
        status: 'active',
        config: {},
        createdAt: now,
        updatedAt: now,
      },
      subscription: {
        id: randomUUID(),
        shopId,
        status: 'trial',
        currentPeriodStart: null,
        currentPeriodEnd: null,
        createdAt: now,
        updatedAt: now,
      },
      audit: null,
    });
    expect(created.slug).toBe(slug);
    const fetched = await repo.getShopBySlug(slug);
    expect(fetched?.id).toBe(shopId);
    const subscription = await repo.getSubscriptionByShopId(shopId);
    expect(subscription?.status).toBe('trial');
  });
});
