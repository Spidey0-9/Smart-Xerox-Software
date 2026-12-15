import { randomUUID } from 'node:crypto';
import {
  assertAuthorized,
  assertCanCreateShopAdmin,
  effectiveShopFilter,
} from '@smart-xerox/authz';
import express, { type Router } from 'express';
import { adminAuditPayload, recordAdminAudit } from '../audit.js';
import type { UserProvisioningService } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { presentAccount, presentShop, presentSubscription } from '../presenters.js';
import type { CloudRepository, ShopRecord } from '../repository.js';
import {
  asyncHandler,
  parseBody,
  shopAdminCreateSchema,
  shopConfigPatchSchema,
  shopCreateSchema,
  shopUpdateSchema,
  slugifyName,
  subscriptionUpsertSchema,
} from '../validate.js';
import type { Principal } from '@smart-xerox/shared-types';

export interface AdminShopsDeps {
  repo: CloudRepository;
  provisioning: UserProvisioningService;
}

function principalOf(req: express.Request): Principal {
  if (!req.principal) throw notFound('Route'); // authenticateAdmin runs first; defensive
  return req.principal;
}

async function loadShop(repo: CloudRepository, shopId: string): Promise<ShopRecord> {
  const shop = await repo.getShopById(shopId);
  if (!shop) throw notFound('Shop');
  return shop;
}

function assertDualPermission(
  principal: Principal,
  superPermission: Parameters<typeof assertAuthorized>[1],
  shopPermission: Parameters<typeof assertAuthorized>[1],
  shopId: string,
): void {
  if (principal.kind === 'admin' && principal.role === 'SUPER_ADMIN') {
    assertAuthorized(principal, superPermission);
  } else {
    assertAuthorized(principal, shopPermission, { shopId });
  }
}

export function createAdminShopsRouter(deps: AdminShopsDeps): Router {
  const { repo, provisioning } = deps;
  const router = express.Router();

  // --- Shops (SUPER_ADMIN) -------------------------------------------------
  router.post(
    '/shops',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop.create');
      const body = parseBody(shopCreateSchema, req.body ?? {});
      const slugBase = body.slug ?? slugifyName(body.name);
      let slug = slugBase;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const clash = await repo.getShopBySlug(slug);
        if (!clash) break;
        slug = `${slugBase}-${attempt + 2}`;
        if (attempt === 9) throw badRequest('Could not allocate a unique shop slug.');
      }
      const now = new Date().toISOString();
      const shop: ShopRecord = {
        id: randomUUID(),
        slug,
        name: body.name,
        status: 'active',
        config: body.config ?? {},
        createdAt: now,
        updatedAt: now,
      };
      const subscription = {
        id: randomUUID(),
        shopId: shop.id,
        status: 'trial' as const,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        createdAt: now,
        updatedAt: now,
      };
      const created = await repo.createShopAtomic({
        shop,
        subscription,
        audit: adminAuditPayload(principal, 'shop.create', {
          targetType: 'shop',
          targetId: shop.id,
          shopId: shop.id,
        }, { slug }),
      });
      res.status(201).json({ shop: presentShop(created), subscription: presentSubscription(subscription) });
    }),
  );

  router.get(
    '/shops',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop.read');
      const requested = typeof req.query['shopId'] === 'string' ? (req.query['shopId'] as string) : undefined;
      const filter = effectiveShopFilter(principal, requested);
      const shops = await repo.listShops(filter);
      res.json({ shops: shops.map(presentShop) });
    }),
  );

  router.get(
    '/shops/:shopId',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const shopId = req.params['shopId'] as string;
      assertDualPermission(principal, 'shop.read', 'connectivity.read', shopId);
      const shop = await loadShop(repo, shopId);
      res.json({ shop: presentShop(shop) });
    }),
  );

  router.patch(
    '/shops/:shopId',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop.update');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const body = parseBody(shopUpdateSchema, req.body ?? {});
      const updated = await repo.updateShop(shopId, {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.config !== undefined ? { config: body.config } : {}),
      });
      if (!updated) throw notFound('Shop');
      await recordAdminAudit(repo, principal, 'shop.update', { targetType: 'shop', targetId: shopId, shopId }, {
        fields: Object.keys(body),
      });
      res.json({ shop: presentShop(updated) });
    }),
  );

  router.post(
    '/shops/:shopId/suspend',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop.suspend');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const updated = await repo.updateShop(shopId, { status: 'suspended' });
      if (!updated) throw notFound('Shop');
      await recordAdminAudit(repo, principal, 'shop.suspend', { targetType: 'shop', targetId: shopId, shopId });
      res.json({ shop: presentShop(updated) });
    }),
  );

  router.post(
    '/shops/:shopId/activate',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop.update');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const updated = await repo.updateShop(shopId, { status: 'active' });
      if (!updated) throw notFound('Shop');
      await recordAdminAudit(repo, principal, 'shop.update', { targetType: 'shop', targetId: shopId, shopId }, { transition: 'activate' });
      res.json({ shop: presentShop(updated) });
    }),
  );

  // --- Shop configuration --------------------------------------------------
  // SUPER_ADMIN: shop.read / shop.update. Shop ADMIN (own shop only):
  // connectivity.read / qr-code.manage. Documented in docs/api.md.
  router.get(
    '/shops/:shopId/config',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const shopId = req.params['shopId'] as string;
      assertDualPermission(principal, 'shop.read', 'connectivity.read', shopId);
      const shop = await loadShop(repo, shopId);
      res.json({ shopId: shop.id, slug: shop.slug, config: shop.config });
    }),
  );

  router.patch(
    '/shops/:shopId/config',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const shopId = req.params['shopId'] as string;
      assertDualPermission(principal, 'shop.update', 'qr-code.manage', shopId);
      const shop = await loadShop(repo, shopId);
      const body = parseBody(shopConfigPatchSchema, req.body ?? {});
      const updated = await repo.updateShop(shopId, { config: body.config });
      if (!updated) throw notFound('Shop');
      await recordAdminAudit(
        repo,
        principal,
        principal.kind === 'admin' && principal.role === 'SUPER_ADMIN' ? 'shop.update' : 'qr-code.manage',
        { targetType: 'shop', targetId: shopId, shopId },
        { keys: Object.keys(body.config) },
      );
      res.json({ shopId: updated.id, slug: updated.slug, config: updated.config });
    }),
  );

  // --- Shop admin accounts (SUPER_ADMIN only, MFA enforced by authz) -------
  router.post(
    '/shops/:shopId/admins',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const shopId = req.params['shopId'] as string;
      const body = parseBody(shopAdminCreateSchema, req.body ?? {});
      assertCanCreateShopAdmin(principal, { shopId, role: 'ADMIN' });
      await loadShop(repo, shopId);
      const existing = await repo.getUserAccountByEmail(body.email);
      if (existing) throw badRequest('An account with this email already exists.');
      const authUser = await provisioning.createUser({ email: body.email, password: body.password });
      const now = new Date().toISOString();
      const account = await repo.createUserAccount({
        id: authUser.id,
        email: authUser.email,
        role: 'ADMIN',
        shopId,
        status: 'active',
        mfaEnrolled: false,
        createdAt: now,
        updatedAt: now,
      });
      await recordAdminAudit(repo, principal, 'shop-admin.create', {
        targetType: 'user_account',
        targetId: account.id,
        shopId,
      });
      res.status(201).json({ account: presentAccount(account) });
    }),
  );

  router.get(
    '/shops/:shopId/admins',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'shop-admin.read');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const accounts = await repo.listUserAccounts(shopId);
      res.json({ accounts: accounts.map(presentAccount) });
    }),
  );

  const userStatusRoute = (
    path: string,
    permission: 'shop-admin.activate' | 'shop-admin.deactivate' | 'shop-admin.suspend',
    status: 'active' | 'deactivated' | 'suspended',
  ): void => {
    router.post(
      path,
      asyncHandler(async (req, res) => {
        const principal = principalOf(req);
        assertAuthorized(principal, permission);
        const userId = req.params['userId'] as string;
        const account = await repo.getUserAccountById(userId);
        if (!account) throw notFound('User account');
        if (account.role !== 'ADMIN') {
          throw badRequest('Only shop admin (ADMIN) accounts can be managed through this endpoint.');
        }
        const updated = await repo.updateUserAccountStatus(userId, status);
        if (!updated) throw notFound('User account');
        await recordAdminAudit(repo, principal, permission, {
          targetType: 'user_account',
          targetId: userId,
          shopId: account.shopId,
        });
        res.json({ account: presentAccount(updated) });
      }),
    );
  };
  userStatusRoute('/users/:userId/activate', 'shop-admin.activate', 'active');
  userStatusRoute('/users/:userId/deactivate', 'shop-admin.deactivate', 'deactivated');
  userStatusRoute('/users/:userId/suspend', 'shop-admin.suspend', 'suspended');

  // --- Subscriptions (SUPER_ADMIN) -----------------------------------------
  router.get(
    '/shops/:shopId/subscription',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'subscription.read');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const subscription = await repo.getSubscriptionByShopId(shopId);
      res.json({ subscription: presentSubscription(subscription) });
    }),
  );

  router.put(
    '/shops/:shopId/subscription',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'subscription.manage');
      const shopId = req.params['shopId'] as string;
      await loadShop(repo, shopId);
      const body = parseBody(subscriptionUpsertSchema, req.body ?? {});
      const existing = await repo.getSubscriptionByShopId(shopId);
      const now = new Date().toISOString();
      const saved = await repo.upsertSubscription({
        id: existing?.id ?? randomUUID(),
        shopId,
        status: body.status,
        currentPeriodStart: body.currentPeriodStart ?? existing?.currentPeriodStart ?? null,
        currentPeriodEnd: body.currentPeriodEnd ?? existing?.currentPeriodEnd ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      await recordAdminAudit(repo, principal, 'subscription.manage', {
        targetType: 'subscription',
        targetId: saved.id,
        shopId,
      }, { status: body.status });
      res.json({ subscription: presentSubscription(saved) });
    }),
  );

  // --- Audit log (SUPER_ADMIN + MFA) ---------------------------------------
  router.get(
    '/audit-logs',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'audit-log.read');
      const requested = typeof req.query['shopId'] === 'string' ? (req.query['shopId'] as string) : null;
      const limitRaw = Number.parseInt(String(req.query['limit'] ?? '100'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;
      const entries = await repo.listAudit({ shopId: requested, limit });
      res.json({
        entries: entries.map((entry) => ({
          id: entry.id,
          actorUserId: entry.actorUserId,
          actorRole: entry.actorRole,
          shopId: entry.shopId,
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId,
          metadata: entry.metadata,
          createdAt: entry.createdAt,
        })),
      });
    }),
  );

  return router;
}
