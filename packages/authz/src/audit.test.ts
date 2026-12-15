import { describe, expect, it } from 'vitest';
import type { AdminPrincipal, AnonymousPrincipal } from '@smart-xerox/shared-types';
import { buildAuditEntry, InMemoryAuditLog } from './audit.js';
import { AuthorizationError } from './errors.js';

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

const customer: AnonymousPrincipal = {
  kind: 'anonymous',
  shopId: 'shop-a',
  submissionId: 'job-1',
  tokenId: 'tok-1',
  expiresAtSeconds: 4_102_444_800,
};

function expectDenied(run: () => unknown, code: AuthorizationError['code']): void {
  try {
    run();
    expect.unreachable(`expected denial ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe(code);
  }
}

describe('audit entries', () => {
  it('pins a shop admin entry to their own shop and records the verified actor', () => {
    const entry = buildAuditEntry(shopAdmin, 'submission.approve', {
      targetType: 'print-job',
      targetId: 'job-1',
    });
    expect(entry).toMatchObject({
      actorUserId: 'admin-a',
      actorRole: 'ADMIN',
      shopId: 'shop-a',
      action: 'submission.approve',
      targetType: 'print-job',
      targetId: 'job-1',
    });
  });

  it('rejects a shop admin auditing another shop', () => {
    expectDenied(
      () =>
        buildAuditEntry(shopAdmin, 'submission.read', {
          targetType: 'print-job',
          targetId: 'job-9',
          shopId: 'shop-b',
        }),
      'FORBIDDEN',
    );
  });

  it('records platform actions with a null or explicit shop for SUPER_ADMIN', () => {
    expect(
      buildAuditEntry(superAdmin, 'platform.settings.manage', { targetType: 'platform-settings' }).shopId,
    ).toBeNull();
    expect(
      buildAuditEntry(superAdmin, 'shop.create', { targetType: 'shop', targetId: 'shop-c', shopId: 'shop-c' })
        .shopId,
    ).toBe('shop-c');
  });

  it('never records anonymous customers as administrative actors', () => {
    expectDenied(
      () => buildAuditEntry(customer, 'submission.read', { targetType: 'print-job' }),
      'FORBIDDEN',
    );
  });
});

describe('InMemoryAuditLog', () => {
  it('stores entries and hands out copies that cannot rewrite history', () => {
    const log = new InMemoryAuditLog();
    log.recordFor(shopAdmin, 'submission.reject', {
      targetType: 'print-job',
      targetId: 'job-1',
    });

    const listed = log.list(superAdmin);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ action: 'submission.reject', shopId: 'shop-a' });

    const mutated = listed[0] as { action: string; metadata: Record<string, unknown> };
    mutated.action = 'shop.suspend';
    mutated.metadata['tampered'] = true;
    expect(log.list(superAdmin)[0]).toMatchObject({ action: 'submission.reject' });
    expect(log.list(superAdmin)[0]?.metadata).toEqual({});
  });

  it('allows only an MFA-verified SUPER_ADMIN to read the log', () => {
    const log = new InMemoryAuditLog();
    log.recordFor(superAdmin, 'audit-log.read', { targetType: 'audit-log' });

    expectDenied(() => log.list(shopAdmin), 'FORBIDDEN');
    expectDenied(() => log.list({ ...superAdmin, mfaVerified: false }), 'MFA_REQUIRED');
    expectDenied(() => log.list(null), 'UNAUTHENTICATED');
    expectDenied(() => log.list(customer), 'FORBIDDEN');
    expect(log.list(superAdmin)).toHaveLength(1);
  });
});
