import type {
  AccountStatus,
  AuthenticatedRole,
  ColorMode,
  DuplexMode,
  ISODateString,
  JobStatus,
  PaperSize,
  PrintConfig,
  PrintSubmissionStatus,
  ShopStatus,
  SubscriptionStatus,
  UUID,
} from '@smart-xerox/shared-types';

/**
 * Persistence boundary for the cloud API.
 *
 * Production implementation: SupabaseCloudRepository (PostgreSQL via
 * @supabase/supabase-js, service_role, server-only). Multi-row writes that
 * must be atomic (submission creation, job transitions, shop creation) go
 * through PostgreSQL RPC functions defined in
 * supabase/migrations/20260101000000_phase2_foundation.sql so they run in a
 * single database transaction. Unit/integration tests inject a fake
 * implementing this same interface — the fake is a test double only and is
 * never wired into the production bootstrap.
 */

export interface ShopRecord {
  id: UUID;
  slug: string;
  name: string;
  status: ShopStatus;
  config: Readonly<Record<string, unknown>>;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface UserAccountRecord {
  id: UUID;
  email: string;
  role: AuthenticatedRole;
  shopId: UUID | null;
  status: AccountStatus;
  mfaEnrolled: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface SubscriptionRecord {
  id: UUID;
  shopId: UUID;
  status: SubscriptionStatus;
  currentPeriodStart: ISODateString | null;
  currentPeriodEnd: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface RegisteredDeviceRecord {
  id: UUID;
  shopId: UUID;
  userAccountId: UUID;
  deviceName: string;
  deviceSecretHash: string;
  status: 'active' | 'revoked';
  lastSeenAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  revokedAt: ISODateString | null;
}

export interface PrintJobRecord {
  id: UUID;
  shopId: UUID;
  jobReference: string;
  customerName: string | null;
  customerPhone: string | null;
  status: JobStatus;
  rejectionReason: string | null;
  idempotencyKey: string | null;
  version: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface JobFileRecord {
  id: UUID;
  jobId: UUID;
  shopId: UUID;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number | null;
  sha256Hash: string | null;
  storageObjectPath: string;
  createdAt: ISODateString;
}

export interface PrintSettingsRecord extends PrintConfig {
  shopId: UUID;
}

export interface PrintAttemptRecord {
  id: UUID;
  jobId: UUID;
  shopId: UUID;
  attemptNumber: number;
  idempotencyKey: string;
  printerName: string;
  submissionStatus: PrintSubmissionStatus;
  spoolerJobId: string | null;
  spoolerStatus: string | null;
  errorMessage: string | null;
  submittedAt: ISODateString;
  confirmedCompletedAt: ISODateString | null;
}

export interface JobEventRecord {
  id: UUID;
  jobId: UUID;
  shopId: UUID;
  fromStatus: JobStatus | null;
  /** 'acknowledged' is a desktop receipt marker, not a lifecycle status. */
  toStatus: JobStatus | 'acknowledged';
  actor: string;
  note: string | null;
  idempotencyKey: string | null;
  createdAt: ISODateString;
}

/** Broader than shared-types AuditLogEntry: anonymous/device actors exist. */
export interface AuditRecord {
  id: UUID;
  actorUserId: string;
  actorRole: string;
  shopId: UUID | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Readonly<Record<string, unknown>>;
  createdAt: ISODateString;
}

export interface CreateSubmissionAtomicInput {
  job: PrintJobRecord;
  files: JobFileRecord[];
  settings: Omit<PrintSettingsRecord, 'updatedAt'> & { updatedAt?: ISODateString };
  events: Array<Omit<JobEventRecord, 'id' | 'createdAt'>>;
  audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
}

export interface TransitionJobAtomicInput {
  jobId: UUID;
  expectedStatus: JobStatus;
  toStatus: JobStatus;
  actor: string;
  note: string | null;
  idempotencyKey: string | null;
  rejectionReason: string | null;
  attempt: Omit<PrintAttemptRecord, 'shopId' | 'submittedAt' | 'confirmedCompletedAt'> | null;
  completeAttemptId: UUID | null;
  failAttemptId: UUID | null;
  audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
}

export interface TransitionJobAtomicResult {
  job: PrintJobRecord;
  replayed: boolean;
}

export class JobStatusConflictError extends Error {
  constructor(message = 'Job status changed concurrently; reload and retry.') {
    super(message);
    this.name = 'JobStatusConflictError';
  }
}

export interface CloudRepository {
  // Shops
  getShopById(id: UUID): Promise<ShopRecord | null>;
  getShopBySlug(slug: string): Promise<ShopRecord | null>;
  listShops(filterShopId: string | null): Promise<ShopRecord[]>;
  createShopAtomic(input: {
    shop: ShopRecord;
    subscription: SubscriptionRecord;
    audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
  }): Promise<ShopRecord>;
  updateShop(
    id: UUID,
    patch: Partial<Pick<ShopRecord, 'name' | 'status'>> & { config?: Record<string, unknown> },
  ): Promise<ShopRecord | null>;

  // User accounts
  getUserAccountById(id: UUID): Promise<UserAccountRecord | null>;
  getUserAccountByEmail(email: string): Promise<UserAccountRecord | null>;
  listUserAccounts(shopId: UUID | null): Promise<UserAccountRecord[]>;
  createUserAccount(account: UserAccountRecord): Promise<UserAccountRecord>;
  updateUserAccountStatus(id: UUID, status: AccountStatus): Promise<UserAccountRecord | null>;

  // Subscriptions
  getSubscriptionByShopId(shopId: UUID): Promise<SubscriptionRecord | null>;
  upsertSubscription(subscription: SubscriptionRecord): Promise<SubscriptionRecord>;

  // Devices
  createDevice(device: RegisteredDeviceRecord): Promise<RegisteredDeviceRecord>;
  getDeviceById(id: UUID): Promise<RegisteredDeviceRecord | null>;
  listDevicesByShop(shopId: UUID): Promise<RegisteredDeviceRecord[]>;
  updateDeviceHeartbeat(id: UUID, seenAt: ISODateString): Promise<void>;
  revokeDevice(id: UUID, revokedAt: ISODateString): Promise<RegisteredDeviceRecord | null>;

  // Jobs
  createSubmissionAtomic(
    input: CreateSubmissionAtomicInput,
  ): Promise<{ jobId: UUID; replayed: boolean }>;
  getJobById(id: UUID): Promise<PrintJobRecord | null>;
  findJobByIdempotency(shopId: UUID, idempotencyKey: string): Promise<PrintJobRecord | null>;
  findJobByReference(reference: string): Promise<PrintJobRecord | null>;
  listJobs(input: {
    shopId: string | null;
    statuses?: JobStatus[];
    limit: number;
  }): Promise<PrintJobRecord[]>;
  transitionJobAtomic(input: TransitionJobAtomicInput): Promise<TransitionJobAtomicResult>;
  insertJobEvent(event: Omit<JobEventRecord, 'id' | 'createdAt'>): Promise<JobEventRecord>;
  findJobEventByIdempotency(jobId: UUID, key: string): Promise<JobEventRecord | null>;
  listJobEvents(jobId: UUID): Promise<JobEventRecord[]>;

  // Files / settings / attempts
  listJobFiles(jobId: UUID): Promise<JobFileRecord[]>;
  getJobFile(jobId: UUID, fileId: UUID): Promise<JobFileRecord | null>;
  getPrintSettings(jobId: UUID): Promise<PrintSettingsRecord | null>;
  upsertPrintSettings(settings: PrintSettingsRecord): Promise<PrintSettingsRecord>;
  listPrintAttempts(jobId: UUID): Promise<PrintAttemptRecord[]>;
  getPrintAttemptByIdempotency(key: string): Promise<PrintAttemptRecord | null>;

  // Audit
  insertAudit(audit: Omit<AuditRecord, 'id' | 'createdAt'>): Promise<AuditRecord>;
  listAudit(input: { shopId: string | null; limit: number }): Promise<AuditRecord[]>;
}

export type { ColorMode, DuplexMode, PaperSize };
