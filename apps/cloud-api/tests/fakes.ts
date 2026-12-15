import { randomUUID } from 'node:crypto';
import { unauthorized } from '../src/errors.js';
import type {
  AdminAuthService,
  SignInResult,
  UserProvisioningService,
  VerifiedAccessToken,
} from '../src/auth.js';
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
} from '../src/repository.js';
import type { StorageService } from '../src/storage.js';

/**
 * TEST DOUBLES ONLY. These in-memory implementations exist so unit tests
 * can exercise the API without a live Supabase project. They are never
 * wired into the production bootstrap (src/index.ts), which always uses
 * SupabaseCloudRepository + SupabaseStorageService.
 */

function nowIso(): string {
  return new Date().toISOString();
}

export class FakeCloudRepository implements CloudRepository {
  shops = new Map<string, ShopRecord>();
  accounts = new Map<string, UserAccountRecord>();
  subscriptionsByShop = new Map<string, SubscriptionRecord>();
  devices = new Map<string, RegisteredDeviceRecord>();
  jobs = new Map<string, PrintJobRecord>();
  jobFiles = new Map<string, JobFileRecord[]>();
  printSettings = new Map<string, PrintSettingsRecord>();
  printAttempts: PrintAttemptRecord[] = [];
  jobEvents: JobEventRecord[] = [];
  audit: AuditRecord[] = [];

  async getShopById(id: string): Promise<ShopRecord | null> {
    return this.shops.get(id) ?? null;
  }
  async getShopBySlug(slug: string): Promise<ShopRecord | null> {
    return [...this.shops.values()].find((shop) => shop.slug === slug) ?? null;
  }
  async listShops(filterShopId: string | null): Promise<ShopRecord[]> {
    return [...this.shops.values()].filter((shop) => !filterShopId || shop.id === filterShopId);
  }
  async createShopAtomic(input: {
    shop: ShopRecord;
    subscription: SubscriptionRecord;
    audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
  }): Promise<ShopRecord> {
    this.shops.set(input.shop.id, { ...input.shop });
    this.subscriptionsByShop.set(input.subscription.shopId, { ...input.subscription });
    if (input.audit) await this.insertAudit(input.audit);
    return input.shop;
  }
  async updateShop(
    id: string,
    patch: Partial<Pick<ShopRecord, 'name' | 'status'>> & { config?: Record<string, unknown> },
  ): Promise<ShopRecord | null> {
    const shop = this.shops.get(id);
    if (!shop) return null;
    const updated: ShopRecord = {
      ...shop,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.config !== undefined ? { config: patch.config } : {}),
      updatedAt: nowIso(),
    };
    this.shops.set(id, updated);
    return updated;
  }

  async getUserAccountById(id: string): Promise<UserAccountRecord | null> {
    return this.accounts.get(id) ?? null;
  }
  async getUserAccountByEmail(email: string): Promise<UserAccountRecord | null> {
    return [...this.accounts.values()].find((a) => a.email === email.toLowerCase()) ?? null;
  }
  async listUserAccounts(shopId: string | null): Promise<UserAccountRecord[]> {
    return [...this.accounts.values()].filter((a) => !shopId || a.shopId === shopId);
  }
  async createUserAccount(account: UserAccountRecord): Promise<UserAccountRecord> {
    this.accounts.set(account.id, { ...account });
    return account;
  }
  async updateUserAccountStatus(
    id: string,
    status: UserAccountRecord['status'],
  ): Promise<UserAccountRecord | null> {
    const account = this.accounts.get(id);
    if (!account) return null;
    const updated = { ...account, status, updatedAt: nowIso() };
    this.accounts.set(id, updated);
    return updated;
  }

  async getSubscriptionByShopId(shopId: string): Promise<SubscriptionRecord | null> {
    return this.subscriptionsByShop.get(shopId) ?? null;
  }
  async upsertSubscription(subscription: SubscriptionRecord): Promise<SubscriptionRecord> {
    this.subscriptionsByShop.set(subscription.shopId, { ...subscription });
    return subscription;
  }

  async createDevice(device: RegisteredDeviceRecord): Promise<RegisteredDeviceRecord> {
    this.devices.set(device.id, { ...device });
    return device;
  }
  async getDeviceById(id: string): Promise<RegisteredDeviceRecord | null> {
    return this.devices.get(id) ?? null;
  }
  async listDevicesByShop(shopId: string): Promise<RegisteredDeviceRecord[]> {
    return [...this.devices.values()].filter((d) => d.shopId === shopId);
  }
  async updateDeviceHeartbeat(id: string, seenAt: string): Promise<void> {
    const device = this.devices.get(id);
    if (device) this.devices.set(id, { ...device, lastSeenAt: seenAt, updatedAt: seenAt });
  }
  async revokeDevice(id: string, revokedAt: string): Promise<RegisteredDeviceRecord | null> {
    const device = this.devices.get(id);
    if (!device) return null;
    const updated = { ...device, status: 'revoked' as const, revokedAt, updatedAt: revokedAt };
    this.devices.set(id, updated);
    return updated;
  }

  async createSubmissionAtomic(
    input: CreateSubmissionAtomicInput,
  ): Promise<{ jobId: string; replayed: boolean }> {
    if (input.job.idempotencyKey) {
      const existing = await this.findJobByIdempotency(input.job.shopId, input.job.idempotencyKey);
      if (existing) return { jobId: existing.id, replayed: true };
    }
    this.jobs.set(input.job.id, { ...input.job });
    this.jobFiles.set(input.job.id, input.files.map((f) => ({ ...f })));
    this.printSettings.set(input.job.id, {
      ...input.settings,
      updatedAt: input.settings.updatedAt ?? nowIso(),
    });
    for (const event of input.events) {
      this.jobEvents.push({ ...event, id: randomUUID(), createdAt: nowIso() });
    }
    if (input.audit) await this.insertAudit(input.audit);
    return { jobId: input.job.id, replayed: false };
  }
  async getJobById(id: string): Promise<PrintJobRecord | null> {
    return this.jobs.get(id) ?? null;
  }
  async findJobByIdempotency(shopId: string, key: string): Promise<PrintJobRecord | null> {
    return [...this.jobs.values()].find((j) => j.shopId === shopId && j.idempotencyKey === key) ?? null;
  }
  async findJobByReference(reference: string): Promise<PrintJobRecord | null> {
    return [...this.jobs.values()].find((j) => j.jobReference === reference) ?? null;
  }
  async listJobs(input: {
    shopId: string | null;
    statuses?: PrintJobRecord['status'][];
    limit: number;
  }): Promise<PrintJobRecord[]> {
    let jobs = [...this.jobs.values()];
    if (input.shopId) jobs = jobs.filter((j) => j.shopId === input.shopId);
    if (input.statuses && input.statuses.length > 0) {
      jobs = jobs.filter((j) => input.statuses?.includes(j.status));
    }
    return jobs.slice(0, input.limit);
  }
  async transitionJobAtomic(
    input: TransitionJobAtomicInput,
  ): Promise<{ job: PrintJobRecord; replayed: boolean }> {
    if (input.idempotencyKey) {
      const existing = await this.findJobEventByIdempotency(input.jobId, input.idempotencyKey);
      if (existing) {
        const job = this.jobs.get(input.jobId);
        if (!job) throw new Error('JOB_NOT_FOUND');
        return { job, replayed: true };
      }
    }
    const job = this.jobs.get(input.jobId);
    if (!job) throw new Error('JOB_NOT_FOUND');
    if (job.status !== input.expectedStatus) throw new JobStatusConflictError();
    const updated: PrintJobRecord = {
      ...job,
      status: input.toStatus,
      rejectionReason:
        input.toStatus === 'rejected'
          ? input.rejectionReason
          : ['approved', 'queued', 'printing', 'completed'].includes(input.toStatus)
            ? null
            : job.rejectionReason,
      version: job.version + 1,
      updatedAt: nowIso(),
    };
    this.jobs.set(job.id, updated);
    this.jobEvents.push({
      id: randomUUID(),
      jobId: job.id,
      shopId: job.shopId,
      fromStatus: input.expectedStatus,
      toStatus: input.toStatus,
      actor: input.actor,
      note: input.note,
      idempotencyKey: input.idempotencyKey,
      createdAt: nowIso(),
    });
    if (input.attempt) {
      this.printAttempts.push({
        ...input.attempt,
        shopId: job.shopId,
        submittedAt: nowIso(),
        confirmedCompletedAt: null,
      });
    }
    if (input.completeAttemptId) {
      const attempt = this.printAttempts.find((a) => a.id === input.completeAttemptId);
      if (attempt) {
        attempt.submissionStatus = 'confirmed_completed';
        attempt.confirmedCompletedAt = nowIso();
      }
    }
    if (input.failAttemptId) {
      const attempt = this.printAttempts.find((a) => a.id === input.failAttemptId);
      if (attempt) {
        attempt.submissionStatus = 'failed';
        attempt.errorMessage = input.note ?? attempt.errorMessage;
      }
    }
    if (input.audit) await this.insertAudit(input.audit);
    return { job: updated, replayed: false };
  }
  async insertJobEvent(event: Omit<JobEventRecord, 'id' | 'createdAt'>): Promise<JobEventRecord> {
    const stored: JobEventRecord = { ...event, id: randomUUID(), createdAt: nowIso() };
    this.jobEvents.push(stored);
    return stored;
  }
  async findJobEventByIdempotency(jobId: string, key: string): Promise<JobEventRecord | null> {
    return this.jobEvents.find((e) => e.jobId === jobId && e.idempotencyKey === key) ?? null;
  }
  async listJobEvents(jobId: string): Promise<JobEventRecord[]> {
    return this.jobEvents.filter((e) => e.jobId === jobId);
  }

  async listJobFiles(jobId: string): Promise<JobFileRecord[]> {
    return this.jobFiles.get(jobId) ?? [];
  }
  async getJobFile(jobId: string, fileId: string): Promise<JobFileRecord | null> {
    return (this.jobFiles.get(jobId) ?? []).find((f) => f.id === fileId) ?? null;
  }
  async getPrintSettings(jobId: string): Promise<PrintSettingsRecord | null> {
    return this.printSettings.get(jobId) ?? null;
  }
  async upsertPrintSettings(settings: PrintSettingsRecord): Promise<PrintSettingsRecord> {
    this.printSettings.set(settings.jobId, { ...settings });
    return settings;
  }
  async listPrintAttempts(jobId: string): Promise<PrintAttemptRecord[]> {
    return this.printAttempts.filter((a) => a.jobId === jobId);
  }
  async getPrintAttemptByIdempotency(key: string): Promise<PrintAttemptRecord | null> {
    return this.printAttempts.find((a) => a.idempotencyKey === key) ?? null;
  }

  async insertAudit(audit: Omit<AuditRecord, 'id' | 'createdAt'>): Promise<AuditRecord> {
    const stored: AuditRecord = { ...audit, id: randomUUID(), createdAt: nowIso() };
    this.audit.push(stored);
    return stored;
  }
  async listAudit(input: { shopId: string | null; limit: number }): Promise<AuditRecord[]> {
    let entries = [...this.audit].reverse();
    if (input.shopId) entries = entries.filter((e) => e.shopId === input.shopId);
    return entries.slice(0, input.limit);
  }
}

export class FakeStorageService implements StorageService {
  objects = new Map<string, { body: Buffer; contentType: string }>();

  async upload(input: { path: string; body: Buffer; contentType: string }): Promise<void> {
    this.objects.set(input.path, { body: input.body, contentType: input.contentType });
  }
  async createSignedUrl(
    path: string,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt: string }> {
    if (!this.objects.has(path)) {
      throw new Error(`Object not found: ${path}`);
    }
    return {
      url: `https://fake-storage.test/${path}?signed=1&ttl=${ttlSeconds}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }
  async delete(paths: string[]): Promise<void> {
    for (const path of paths) this.objects.delete(path);
  }
}

interface FakeUser {
  id: string;
  email: string;
  password: string;
}

/** Fake Supabase Auth + provisioning. Tokens are registered explicitly by
 *  the test helper; unknown tokens are rejected like a real JWT failure. */
export class FakeAuthService implements AdminAuthService, UserProvisioningService {
  private tokens = new Map<string, { userId: string; email: string; mfaVerified: boolean }>();
  private usersByEmail = new Map<string, FakeUser>();

  registerUser(input: FakeUser): void {
    this.usersByEmail.set(input.email.toLowerCase(), input);
  }

  registerToken(token: string, userId: string, email: string, mfaVerified: boolean): void {
    this.tokens.set(token, { userId, email, mfaVerified });
  }

  tokenFor(userId: string, mfaVerified: boolean): string {
    return `fake-token-${userId}-${mfaVerified ? 'mfa' : 'plain'}`;
  }

  async createUser(input: { email: string; password: string }): Promise<{ id: string; email: string }> {
    const id = randomUUID();
    this.registerUser({ id, email: input.email, password: input.password });
    this.registerToken(this.tokenFor(id, false), id, input.email, false);
    this.registerToken(this.tokenFor(id, true), id, input.email, true);
    return { id, email: input.email };
  }

  async verifyAccessToken(token: string): Promise<VerifiedAccessToken> {
    const found = this.tokens.get(token);
    if (!found) throw unauthorized('Access token is invalid or expired.');
    const now = Math.floor(Date.now() / 1000);
    return {
      userId: found.userId,
      email: found.email,
      mfaVerified: found.mfaVerified,
      expiresAtSeconds: now + 3600,
      issuedAtSeconds: now,
    };
  }

  async signInWithPassword(email: string, password: string): Promise<SignInResult> {
    const user = this.usersByEmail.get(email.toLowerCase());
    if (!user || user.password !== password) {
      throw unauthorized('Invalid email or password.');
    }
    const token = this.tokenFor(user.id, false);
    this.registerToken(token, user.id, user.email, false);
    return {
      accessToken: token,
      tokenType: 'bearer',
      expiresInSeconds: 3600,
      userId: user.id,
      email: user.email,
      role: null,
      shopId: null,
      mfaVerified: false,
    };
  }
}
