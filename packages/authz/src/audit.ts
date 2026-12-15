import { randomUUID } from 'node:crypto';
import {
  isPermission,
  type AuditLogEntry,
  type Permission,
  type Principal,
} from '@smart-xerox/shared-types';
import { forbidden } from './errors.js';
import { assertAuthorized } from './policy.js';

export interface AuditTarget {
  targetType: string;
  targetId?: string | null;
  /** Shop the action applies to. Defaults to the actor's own shop. */
  shopId?: string | null;
}

export interface AuditLogRecorder {
  record(entry: AuditLogEntry): AuditLogEntry;
}

function nowIso(now?: Date): string {
  return (now ?? new Date()).toISOString();
}

/**
 * Builds an audit entry server-side from a verified principal, so the
 * recorded actor/role/shop can never be forged by the caller or client.
 * For a shop ADMIN the entry is pinned to their own shop: an explicit
 * different `target.shopId` is rejected rather than recorded.
 */
export function buildAuditEntry(
  actor: Principal,
  action: Permission,
  target: AuditTarget,
  options: { metadata?: Record<string, unknown>; now?: Date; id?: string } = {},
): AuditLogEntry {
  if (actor.kind !== 'admin') {
    throw forbidden('Anonymous submissions are not recorded as administrative actions.');
  }
  if (!isPermission(action)) {
    throw forbidden('Unknown audit action.');
  }
  if (typeof target.targetType !== 'string' || target.targetType.trim().length === 0) {
    throw forbidden('Audit target type is required.');
  }

  let shopId: string | null;
  if (actor.role === 'ADMIN') {
    shopId = actor.shopId;
    if (target.shopId !== undefined && target.shopId !== null && target.shopId !== shopId) {
      throw forbidden('Shop admins may only audit actions in their own shop.');
    }
  } else {
    shopId = target.shopId ?? null;
  }

  return Object.freeze({
    id: options.id ?? randomUUID(),
    actorUserId: actor.userId,
    actorRole: actor.role,
    shopId,
    action,
    targetType: target.targetType,
    targetId: target.targetId ?? null,
    metadata: Object.freeze({ ...(options.metadata ?? {}) }),
    createdAt: nowIso(options.now),
  });
}

export function recordAudit(
  recorder: AuditLogRecorder,
  actor: Principal,
  action: Permission,
  target: AuditTarget,
  options: { metadata?: Record<string, unknown>; now?: Date } = {},
): AuditLogEntry {
  return recorder.record(buildAuditEntry(actor, action, target, options));
}

/**
 * In-memory recorder for tests and local development only. Production
 * backends must persist entries (append-only) behind `audit-log.read`;
 * this stub enforces the same read rule so behaviour is testable.
 */
export class InMemoryAuditLog implements AuditLogRecorder {
  readonly #entries: AuditLogEntry[] = [];

  record(entry: AuditLogEntry): AuditLogEntry {
    const stored = Object.freeze({ ...entry, metadata: Object.freeze({ ...entry.metadata }) });
    this.#entries.push(stored);
    return stored;
  }

  recordFor(
    actor: Principal,
    action: Permission,
    target: AuditTarget,
    options: { metadata?: Record<string, unknown>; now?: Date } = {},
  ): AuditLogEntry {
    return recordAudit(this, actor, action, target, options);
  }

  /** Only an MFA-verified SUPER_ADMIN may read audit logs. */
  list(actor: Principal | null | undefined): AuditLogEntry[] {
    assertAuthorized(actor, 'audit-log.read');
    return this.#entries.map((entry) => ({ ...entry, metadata: { ...entry.metadata } }));
  }

  get size(): number {
    return this.#entries.length;
  }
}
