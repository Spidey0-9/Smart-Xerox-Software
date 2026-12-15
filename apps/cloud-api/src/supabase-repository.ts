import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AccountStatus,
  AuthenticatedRole,
  JobStatus,
  ShopStatus,
  SubscriptionStatus,
} from '@smart-xerox/shared-types';
import {
  JobStatusConflictError,
  type AuditRecord,
  type CloudRepository,
  type CreateSubmissionAtomicInput,
  type JobEventRecord,
  type JobFileRecord,
  type PrintAttemptRecord,
  type PrintJobRecord,
  type PrintSettingsRecord,
  type RegisteredDeviceRecord,
  type ShopRecord,
  type SubscriptionRecord,
  type TransitionJobAtomicInput,
  type UserAccountRecord,
} from './repository.js';

type Row = Record<string, unknown>;

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

function mapShop(row: Row): ShopRecord {
  return {
    id: String(row['id']),
    slug: String(row['slug']),
    name: String(row['name']),
    status: row['status'] as ShopStatus,
    config: (row['config'] as Record<string, unknown>) ?? {},
    createdAt: iso(row['created_at']),
    updatedAt: iso(row['updated_at']),
  };
}

function mapUser(row: Row): UserAccountRecord {
  return {
    id: String(row['id']),
    email: String(row['email']),
    role: row['role'] as AuthenticatedRole,
    shopId: (row['shop_id'] as string | null) ?? null,
    status: row['status'] as AccountStatus,
    mfaEnrolled: Boolean(row['mfa_enrolled']),
    createdAt: iso(row['created_at']),
    updatedAt: iso(row['updated_at']),
  };
}

function mapSubscription(row: Row): SubscriptionRecord {
  return {
    id: String(row['id']),
    shopId: String(row['shop_id']),
    status: row['status'] as SubscriptionStatus,
    currentPeriodStart: (row['current_period_start'] as string | null) ?? null,
    currentPeriodEnd: (row['current_period_end'] as string | null) ?? null,
    createdAt: iso(row['created_at']),
    updatedAt: iso(row['updated_at']),
  };
}

function mapDevice(row: Row): RegisteredDeviceRecord {
  return {
    id: String(row['id']),
    shopId: String(row['shop_id']),
    userAccountId: String(row['user_account_id']),
    deviceName: String(row['device_name']),
    deviceSecretHash: String(row['device_secret_hash']),
    status: row['status'] as 'active' | 'revoked',
    lastSeenAt: (row['last_seen_at'] as string | null) ?? null,
    createdAt: iso(row['created_at']),
    updatedAt: iso(row['updated_at']),
    revokedAt: (row['revoked_at'] as string | null) ?? null,
  };
}

function mapJob(row: Row): PrintJobRecord {
  return {
    id: String(row['id']),
    shopId: String(row['shop_id']),
    jobReference: String(row['job_reference']),
    customerName: (row['customer_name'] as string | null) ?? null,
    customerPhone: (row['customer_phone'] as string | null) ?? null,
    status: row['status'] as JobStatus,
    rejectionReason: (row['rejection_reason'] as string | null) ?? null,
    idempotencyKey: (row['idempotency_key'] as string | null) ?? null,
    version: Number(row['version'] ?? 1),
    createdAt: iso(row['created_at']),
    updatedAt: iso(row['updated_at']),
  };
}

function mapJobFile(row: Row): JobFileRecord {
  return {
    id: String(row['id']),
    jobId: String(row['job_id']),
    shopId: String(row['shop_id']),
    originalFilename: String(row['original_filename']),
    mimeType: String(row['mime_type']),
    fileSizeBytes: Number(row['file_size_bytes']),
    pageCount: (row['page_count'] as number | null) ?? null,
    sha256Hash: (row['sha256_hash'] as string | null) ?? null,
    storageObjectPath: String(row['storage_object_path']),
    createdAt: iso(row['created_at']),
  };
}

function mapSettings(row: Row): PrintSettingsRecord {
  return {
    jobId: String(row['job_id']),
    shopId: String(row['shop_id']),
    copies: Number(row['copies']),
    pageRange: String(row['page_range']),
    colorMode: row['color_mode'] as PrintSettingsRecord['colorMode'],
    duplexMode: row['duplex_mode'] as PrintSettingsRecord['duplexMode'],
    paperSize: row['paper_size'] as PrintSettingsRecord['paperSize'],
    targetPrinterName: (row['target_printer_name'] as string | null) ?? null,
    updatedAt: iso(row['updated_at']),
  };
}

function mapAttempt(row: Row): PrintAttemptRecord {
  return {
    id: String(row['id']),
    jobId: String(row['job_id']),
    shopId: String(row['shop_id']),
    attemptNumber: Number(row['attempt_number']),
    idempotencyKey: String(row['idempotency_key']),
    printerName: String(row['printer_name']),
    submissionStatus: row['submission_status'] as PrintAttemptRecord['submissionStatus'],
    spoolerJobId: (row['spooler_job_id'] as string | null) ?? null,
    spoolerStatus: (row['spooler_status'] as string | null) ?? null,
    errorMessage: (row['error_message'] as string | null) ?? null,
    submittedAt: iso(row['submitted_at']),
    confirmedCompletedAt: (row['confirmed_completed_at'] as string | null) ?? null,
  };
}

function mapEvent(row: Row): JobEventRecord {
  return {
    id: String(row['id']),
    jobId: String(row['job_id']),
    shopId: String(row['shop_id']),
    fromStatus: (row['from_status'] as JobStatus | null) ?? null,
    toStatus: row['to_status'] as JobEventRecord['toStatus'],
    actor: String(row['actor']),
    note: (row['note'] as string | null) ?? null,
    idempotencyKey: (row['idempotency_key'] as string | null) ?? null,
    createdAt: iso(row['created_at']),
  };
}

function mapAudit(row: Row): AuditRecord {
  return {
    id: String(row['id']),
    actorUserId: String(row['actor_user_id']),
    actorRole: String(row['actor_role']),
    shopId: (row['shop_id'] as string | null) ?? null,
    action: String(row['action']),
    targetType: String(row['target_type']),
    targetId: (row['target_id'] as string | null) ?? null,
    metadata: (row['metadata'] as Record<string, unknown>) ?? {},
    createdAt: iso(row['created_at']),
  };
}

function auditRpcPayload(audit: Omit<AuditRecord, 'id' | 'createdAt'> | null): Record<string, unknown> | null {
  if (!audit) return null;
  return {
    actor_user_id: audit.actorUserId,
    actor_role: audit.actorRole,
    shop_id: audit.shopId ?? '',
    action: audit.action,
    target_type: audit.targetType,
    target_id: audit.targetId ?? '',
    metadata: audit.metadata,
  };
}

/**
 * Production repository backed by Supabase PostgreSQL (service_role client,
 * server-only). Atomic multi-row operations call the RPC functions from
 * supabase/migrations/20260101000000_phase2_foundation.sql.
 */
export class SupabaseCloudRepository implements CloudRepository {
  constructor(private readonly client: SupabaseClient) {}

  private assertOk(error: { message: string } | null, context: string): void {
    if (error) {
      throw new Error(`Supabase ${context} failed: ${error.message}`);
    }
  }

  async getShopById(id: string): Promise<ShopRecord | null> {
    const { data, error } = await this.client.from('shops').select('*').eq('id', id).maybeSingle();
    this.assertOk(error, 'getShopById');
    return data ? mapShop(data as Row) : null;
  }

  async getShopBySlug(slug: string): Promise<ShopRecord | null> {
    const { data, error } = await this.client.from('shops').select('*').eq('slug', slug).maybeSingle();
    this.assertOk(error, 'getShopBySlug');
    return data ? mapShop(data as Row) : null;
  }

  async listShops(filterShopId: string | null): Promise<ShopRecord[]> {
    let query = this.client.from('shops').select('*').order('created_at', { ascending: true });
    if (filterShopId) query = query.eq('id', filterShopId);
    const { data, error } = await query;
    this.assertOk(error, 'listShops');
    return (data ?? []).map((row) => mapShop(row as Row));
  }

  async createShopAtomic(input: {
    shop: ShopRecord;
    subscription: SubscriptionRecord;
    audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
  }): Promise<ShopRecord> {
    const { data, error } = await this.client.rpc('create_shop_atomic', {
      p_shop_id: input.shop.id,
      p_slug: input.shop.slug,
      p_name: input.shop.name,
      p_config: input.shop.config,
      p_subscription_id: input.subscription.id,
      p_subscription_status: input.subscription.status,
      p_audit: auditRpcPayload(input.audit),
    });
    this.assertOk(error, 'createShopAtomic');
    return mapShop(data as Row);
  }

  async updateShop(
    id: string,
    patch: Partial<Pick<ShopRecord, 'name' | 'status'>> & { config?: Record<string, unknown> },
  ): Promise<ShopRecord | null> {
    const update: Row = {};
    if (patch.name !== undefined) update['name'] = patch.name;
    if (patch.status !== undefined) update['status'] = patch.status;
    if (patch.config !== undefined) update['config'] = patch.config;
    if (Object.keys(update).length === 0) return this.getShopById(id);
    const { data, error } = await this.client
      .from('shops')
      .update(update)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    this.assertOk(error, 'updateShop');
    return data ? mapShop(data as Row) : null;
  }

  async getUserAccountById(id: string): Promise<UserAccountRecord | null> {
    const { data, error } = await this.client
      .from('user_accounts')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    this.assertOk(error, 'getUserAccountById');
    return data ? mapUser(data as Row) : null;
  }

  async getUserAccountByEmail(email: string): Promise<UserAccountRecord | null> {
    const { data, error } = await this.client
      .from('user_accounts')
      .select('*')
      .eq('email', email.toLowerCase())
      .maybeSingle();
    this.assertOk(error, 'getUserAccountByEmail');
    return data ? mapUser(data as Row) : null;
  }

  async listUserAccounts(shopId: string | null): Promise<UserAccountRecord[]> {
    let query = this.client.from('user_accounts').select('*').order('created_at', { ascending: true });
    if (shopId) query = query.eq('shop_id', shopId);
    const { data, error } = await query;
    this.assertOk(error, 'listUserAccounts');
    return (data ?? []).map((row) => mapUser(row as Row));
  }

  async createUserAccount(account: UserAccountRecord): Promise<UserAccountRecord> {
    const { data, error } = await this.client
      .from('user_accounts')
      .insert({
        id: account.id,
        email: account.email,
        role: account.role,
        shop_id: account.shopId,
        status: account.status,
        mfa_enrolled: account.mfaEnrolled,
      })
      .select('*')
      .single();
    this.assertOk(error, 'createUserAccount');
    return mapUser(data as Row);
  }

  async updateUserAccountStatus(id: string, status: AccountStatus): Promise<UserAccountRecord | null> {
    const { data, error } = await this.client
      .from('user_accounts')
      .update({ status })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    this.assertOk(error, 'updateUserAccountStatus');
    return data ? mapUser(data as Row) : null;
  }

  async getSubscriptionByShopId(shopId: string): Promise<SubscriptionRecord | null> {
    const { data, error } = await this.client
      .from('subscriptions')
      .select('*')
      .eq('shop_id', shopId)
      .maybeSingle();
    this.assertOk(error, 'getSubscriptionByShopId');
    return data ? mapSubscription(data as Row) : null;
  }

  async upsertSubscription(subscription: SubscriptionRecord): Promise<SubscriptionRecord> {
    const { data, error } = await this.client
      .from('subscriptions')
      .upsert(
        {
          id: subscription.id,
          shop_id: subscription.shopId,
          status: subscription.status,
          current_period_start: subscription.currentPeriodStart,
          current_period_end: subscription.currentPeriodEnd,
        },
        { onConflict: 'shop_id' },
      )
      .select('*')
      .single();
    this.assertOk(error, 'upsertSubscription');
    return mapSubscription(data as Row);
  }

  async createDevice(device: RegisteredDeviceRecord): Promise<RegisteredDeviceRecord> {
    const { data, error } = await this.client
      .from('registered_devices')
      .insert({
        id: device.id,
        shop_id: device.shopId,
        user_account_id: device.userAccountId,
        device_name: device.deviceName,
        device_secret_hash: device.deviceSecretHash,
        status: device.status,
      })
      .select('*')
      .single();
    this.assertOk(error, 'createDevice');
    return mapDevice(data as Row);
  }

  async getDeviceById(id: string): Promise<RegisteredDeviceRecord | null> {
    const { data, error } = await this.client
      .from('registered_devices')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    this.assertOk(error, 'getDeviceById');
    return data ? mapDevice(data as Row) : null;
  }

  async listDevicesByShop(shopId: string): Promise<RegisteredDeviceRecord[]> {
    const { data, error } = await this.client
      .from('registered_devices')
      .select('*')
      .eq('shop_id', shopId)
      .order('created_at', { ascending: true });
    this.assertOk(error, 'listDevicesByShop');
    return (data ?? []).map((row) => mapDevice(row as Row));
  }

  async updateDeviceHeartbeat(id: string, seenAt: string): Promise<void> {
    const { error } = await this.client
      .from('registered_devices')
      .update({ last_seen_at: seenAt })
      .eq('id', id);
    this.assertOk(error, 'updateDeviceHeartbeat');
  }

  async revokeDevice(id: string, revokedAt: string): Promise<RegisteredDeviceRecord | null> {
    const { data, error } = await this.client
      .from('registered_devices')
      .update({ status: 'revoked', revoked_at: revokedAt })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    this.assertOk(error, 'revokeDevice');
    return data ? mapDevice(data as Row) : null;
  }

  async createSubmissionAtomic(
    input: CreateSubmissionAtomicInput,
  ): Promise<{ jobId: string; replayed: boolean }> {
    const { data, error } = await this.client.rpc('create_submission_atomic', {
      p_job: {
        id: input.job.id,
        shop_id: input.job.shopId,
        job_reference: input.job.jobReference,
        customer_name: input.job.customerName ?? '',
        customer_phone: input.job.customerPhone ?? '',
        status: input.job.status,
        idempotency_key: input.job.idempotencyKey ?? '',
      },
      p_files: input.files.map((file) => ({
        id: file.id,
        original_filename: file.originalFilename,
        mime_type: file.mimeType,
        file_size_bytes: file.fileSizeBytes,
        page_count: file.pageCount ?? '',
        sha256_hash: file.sha256Hash ?? '',
        storage_object_path: file.storageObjectPath,
      })),
      p_settings: {
        copies: input.settings.copies,
        page_range: input.settings.pageRange,
        color_mode: input.settings.colorMode,
        duplex_mode: input.settings.duplexMode,
        paper_size: input.settings.paperSize,
        target_printer_name: input.settings.targetPrinterName ?? '',
      },
      p_events: input.events.map((event) => ({
        from_status: event.fromStatus ?? '',
        to_status: event.toStatus,
        actor: event.actor,
        note: event.note ?? '',
        idempotency_key: event.idempotencyKey ?? '',
      })),
      p_audit: auditRpcPayload(input.audit),
    });
    if (error) {
      // Concurrent duplicate idempotency key: surface the existing job.
      if (input.job.idempotencyKey) {
        const existing = await this.findJobByIdempotency(input.job.shopId, input.job.idempotencyKey);
        if (existing) return { jobId: existing.id, replayed: true };
      }
      throw new Error(`Supabase createSubmissionAtomic failed: ${error.message}`);
    }
    const result = data as { job_id: string; replayed: boolean };
    return { jobId: result.job_id, replayed: result.replayed };
  }

  async getJobById(id: string): Promise<PrintJobRecord | null> {
    const { data, error } = await this.client.from('print_jobs').select('*').eq('id', id).maybeSingle();
    this.assertOk(error, 'getJobById');
    return data ? mapJob(data as Row) : null;
  }

  async findJobByIdempotency(shopId: string, idempotencyKey: string): Promise<PrintJobRecord | null> {
    const { data, error } = await this.client
      .from('print_jobs')
      .select('*')
      .eq('shop_id', shopId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    this.assertOk(error, 'findJobByIdempotency');
    return data ? mapJob(data as Row) : null;
  }

  async findJobByReference(reference: string): Promise<PrintJobRecord | null> {
    const { data, error } = await this.client
      .from('print_jobs')
      .select('*')
      .eq('job_reference', reference)
      .maybeSingle();
    this.assertOk(error, 'findJobByReference');
    return data ? mapJob(data as Row) : null;
  }

  async listJobs(input: {
    shopId: string | null;
    statuses?: JobStatus[];
    limit: number;
  }): Promise<PrintJobRecord[]> {
    let query = this.client
      .from('print_jobs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(input.limit);
    if (input.shopId) query = query.eq('shop_id', input.shopId);
    if (input.statuses && input.statuses.length > 0) query = query.in('status', input.statuses);
    const { data, error } = await query;
    this.assertOk(error, 'listJobs');
    return (data ?? []).map((row) => mapJob(row as Row));
  }

  async transitionJobAtomic(input: TransitionJobAtomicInput) {
    const { data, error } = await this.client.rpc('transition_job_atomic', {
      p_job_id: input.jobId,
      p_expected_status: input.expectedStatus,
      p_to_status: input.toStatus,
      p_actor: input.actor,
      p_note: input.note ?? '',
      p_idempotency_key: input.idempotencyKey,
      p_rejection_reason: input.rejectionReason,
      p_attempt: input.attempt
        ? {
            id: input.attempt.id,
            attempt_number: input.attempt.attemptNumber,
            idempotency_key: input.attempt.idempotencyKey,
            printer_name: input.attempt.printerName,
            submission_status: input.attempt.submissionStatus,
            spooler_job_id: input.attempt.spoolerJobId ?? '',
            spooler_status: input.attempt.spoolerStatus ?? '',
            error_message: input.attempt.errorMessage ?? '',
          }
        : null,
      p_complete_attempt_id: input.completeAttemptId,
      p_fail_attempt_id: input.failAttemptId,
      p_audit: auditRpcPayload(input.audit),
    });
    if (error) {
      if (error.message.includes('STATUS_CONFLICT')) {
        throw new JobStatusConflictError();
      }
      throw new Error(`Supabase transitionJobAtomic failed: ${error.message}`);
    }
    const result = data as { job: Row; replayed: boolean };
    return { job: mapJob(result.job), replayed: result.replayed };
  }

  async insertJobEvent(event: Omit<JobEventRecord, 'id' | 'createdAt'>): Promise<JobEventRecord> {
    const { data, error } = await this.client
      .from('job_events')
      .insert({
        job_id: event.jobId,
        shop_id: event.shopId,
        from_status: event.fromStatus,
        to_status: event.toStatus,
        actor: event.actor,
        note: event.note,
        idempotency_key: event.idempotencyKey,
      })
      .select('*')
      .single();
    this.assertOk(error, 'insertJobEvent');
    return mapEvent(data as Row);
  }

  async findJobEventByIdempotency(jobId: string, key: string): Promise<JobEventRecord | null> {
    const { data, error } = await this.client
      .from('job_events')
      .select('*')
      .eq('job_id', jobId)
      .eq('idempotency_key', key)
      .maybeSingle();
    this.assertOk(error, 'findJobEventByIdempotency');
    return data ? mapEvent(data as Row) : null;
  }

  async listJobEvents(jobId: string): Promise<JobEventRecord[]> {
    const { data, error } = await this.client
      .from('job_events')
      .select('*')
      .eq('job_id', jobId)
      .order('created_at', { ascending: true });
    this.assertOk(error, 'listJobEvents');
    return (data ?? []).map((row) => mapEvent(row as Row));
  }

  async listJobFiles(jobId: string): Promise<JobFileRecord[]> {
    const { data, error } = await this.client
      .from('job_files')
      .select('*')
      .eq('job_id', jobId)
      .order('created_at', { ascending: true });
    this.assertOk(error, 'listJobFiles');
    return (data ?? []).map((row) => mapJobFile(row as Row));
  }

  async getJobFile(jobId: string, fileId: string): Promise<JobFileRecord | null> {
    const { data, error } = await this.client
      .from('job_files')
      .select('*')
      .eq('job_id', jobId)
      .eq('id', fileId)
      .maybeSingle();
    this.assertOk(error, 'getJobFile');
    return data ? mapJobFile(data as Row) : null;
  }

  async getPrintSettings(jobId: string): Promise<PrintSettingsRecord | null> {
    const { data, error } = await this.client
      .from('print_settings')
      .select('*')
      .eq('job_id', jobId)
      .maybeSingle();
    this.assertOk(error, 'getPrintSettings');
    return data ? mapSettings(data as Row) : null;
  }

  async upsertPrintSettings(settings: PrintSettingsRecord): Promise<PrintSettingsRecord> {
    const { data, error } = await this.client
      .from('print_settings')
      .upsert({
        job_id: settings.jobId,
        shop_id: settings.shopId,
        copies: settings.copies,
        page_range: settings.pageRange,
        color_mode: settings.colorMode,
        duplex_mode: settings.duplexMode,
        paper_size: settings.paperSize,
        target_printer_name: settings.targetPrinterName,
      })
      .select('*')
      .single();
    this.assertOk(error, 'upsertPrintSettings');
    return mapSettings(data as Row);
  }

  async listPrintAttempts(jobId: string): Promise<PrintAttemptRecord[]> {
    const { data, error } = await this.client
      .from('print_attempts')
      .select('*')
      .eq('job_id', jobId)
      .order('attempt_number', { ascending: true });
    this.assertOk(error, 'listPrintAttempts');
    return (data ?? []).map((row) => mapAttempt(row as Row));
  }

  async getPrintAttemptByIdempotency(key: string): Promise<PrintAttemptRecord | null> {
    const { data, error } = await this.client
      .from('print_attempts')
      .select('*')
      .eq('idempotency_key', key)
      .maybeSingle();
    this.assertOk(error, 'getPrintAttemptByIdempotency');
    return data ? mapAttempt(data as Row) : null;
  }

  async insertAudit(audit: Omit<AuditRecord, 'id' | 'createdAt'>): Promise<AuditRecord> {
    const { data, error } = await this.client
      .from('audit_logs')
      .insert({
        actor_user_id: audit.actorUserId,
        actor_role: audit.actorRole,
        shop_id: audit.shopId,
        action: audit.action,
        target_type: audit.targetType,
        target_id: audit.targetId,
        metadata: audit.metadata,
      })
      .select('*')
      .single();
    this.assertOk(error, 'insertAudit');
    return mapAudit(data as Row);
  }

  async listAudit(input: { shopId: string | null; limit: number }): Promise<AuditRecord[]> {
    let query = this.client
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(input.limit);
    if (input.shopId) query = query.eq('shop_id', input.shopId);
    const { data, error } = await query;
    this.assertOk(error, 'listAudit');
    return (data ?? []).map((row) => mapAudit(row as Row));
  }
}
