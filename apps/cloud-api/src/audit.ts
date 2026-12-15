import { buildAuditEntry } from '@smart-xerox/authz';
import type { Permission, Principal } from '@smart-xerox/shared-types';
import type { AuditRecord, CloudRepository } from './repository.js';

/**
 * Audit helpers. Administrative entries are built with buildAuditEntry()
 * from @smart-xerox/authz (actor/role/shop pinned server-side, never from
 * request input). Anonymous/device entries use fixed actor identities.
 */
export async function recordAdminAudit(
  repo: CloudRepository,
  actor: Principal,
  action: Permission,
  target: { targetType: string; targetId?: string | null; shopId?: string | null },
  metadata: Record<string, unknown> = {},
): Promise<AuditRecord> {
  const entry = buildAuditEntry(actor, action, target, { metadata });
  return repo.insertAudit({
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    shopId: entry.shopId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    metadata: entry.metadata,
  });
}

export function adminAuditPayload(
  actor: Principal,
  action: Permission,
  target: { targetType: string; targetId?: string | null; shopId?: string | null },
  metadata: Record<string, unknown> = {},
): Omit<AuditRecord, 'id' | 'createdAt'> {
  const entry = buildAuditEntry(actor, action, target, { metadata });
  return {
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    shopId: entry.shopId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    metadata: entry.metadata,
  };
}

export function anonymousAuditPayload(
  shopId: string,
  action: string,
  targetId: string | null,
  metadata: Record<string, unknown> = {},
): Omit<AuditRecord, 'id' | 'createdAt'> {
  return {
    actorUserId: 'anonymous',
    actorRole: 'ANONYMOUS',
    shopId,
    action,
    targetType: 'print_job',
    targetId,
    metadata,
  };
}

export function deviceAuditPayload(
  deviceId: string,
  shopId: string,
  action: string,
  targetId: string | null,
  metadata: Record<string, unknown> = {},
): Omit<AuditRecord, 'id' | 'createdAt'> {
  return {
    actorUserId: `device:${deviceId}`,
    actorRole: 'DEVICE',
    shopId,
    action,
    targetType: 'print_job',
    targetId,
    metadata,
  };
}
