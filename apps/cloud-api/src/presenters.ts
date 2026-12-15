import type {
  JobEventRecord,
  JobFileRecord,
  PrintAttemptRecord,
  PrintJobRecord,
  PrintSettingsRecord,
  RegisteredDeviceRecord,
  ShopRecord,
  SubscriptionRecord,
  UserAccountRecord,
} from './repository.js';

/** Response shaping. Secret hashes and storage internals are never exposed. */

export function presentShop(shop: ShopRecord) {
  return {
    id: shop.id,
    slug: shop.slug,
    name: shop.name,
    status: shop.status,
    config: shop.config,
    createdAt: shop.createdAt,
    updatedAt: shop.updatedAt,
  };
}

export function presentPublicShop(shop: ShopRecord) {
  return { slug: shop.slug, name: shop.name };
}

export function presentAccount(account: UserAccountRecord) {
  return {
    id: account.id,
    email: account.email,
    role: account.role,
    shopId: account.shopId,
    status: account.status,
    mfaEnrolled: account.mfaEnrolled,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

export function presentSubscription(subscription: SubscriptionRecord | null) {
  if (!subscription) return null;
  return {
    id: subscription.id,
    shopId: subscription.shopId,
    status: subscription.status,
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    createdAt: subscription.createdAt,
    updatedAt: subscription.updatedAt,
  };
}

export function presentJob(job: PrintJobRecord) {
  return {
    id: job.id,
    shopId: job.shopId,
    jobReference: job.jobReference,
    customerName: job.customerName,
    customerPhone: job.customerPhone,
    status: job.status,
    rejectionReason: job.rejectionReason,
    version: job.version,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function presentJobFile(file: JobFileRecord) {
  return {
    id: file.id,
    jobId: file.jobId,
    originalFilename: file.originalFilename,
    mimeType: file.mimeType,
    fileSizeBytes: file.fileSizeBytes,
    pageCount: file.pageCount,
    sha256Hash: file.sha256Hash,
    createdAt: file.createdAt,
  };
}

export function presentPrintSettings(settings: PrintSettingsRecord | null) {
  if (!settings) return null;
  return {
    jobId: settings.jobId,
    copies: settings.copies,
    pageRange: settings.pageRange,
    colorMode: settings.colorMode,
    duplexMode: settings.duplexMode,
    paperSize: settings.paperSize,
    targetPrinterName: settings.targetPrinterName,
    updatedAt: settings.updatedAt,
  };
}

export function presentAttempt(attempt: PrintAttemptRecord) {
  return {
    id: attempt.id,
    jobId: attempt.jobId,
    attemptNumber: attempt.attemptNumber,
    printerName: attempt.printerName,
    submissionStatus: attempt.submissionStatus,
    spoolerJobId: attempt.spoolerJobId,
    spoolerStatus: attempt.spoolerStatus,
    errorMessage: attempt.errorMessage,
    submittedAt: attempt.submittedAt,
    confirmedCompletedAt: attempt.confirmedCompletedAt,
  };
}

export function presentJobEvent(event: JobEventRecord) {
  return {
    id: event.id,
    jobId: event.jobId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actor: event.actor,
    note: event.note,
    createdAt: event.createdAt,
  };
}

export function presentDevice(
  device: RegisteredDeviceRecord,
  opts: { connected?: boolean } = {},
) {
  const lastSeenMs = device.lastSeenAt ? Date.parse(device.lastSeenAt) : NaN;
  const recentlySeen = Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs < 90_000;
  return {
    id: device.id,
    shopId: device.shopId,
    userAccountId: device.userAccountId,
    deviceName: device.deviceName,
    status: device.status,
    connected: opts.connected ?? false,
    // Derived liveness: live socket wins, otherwise a fresh heartbeat.
    online: (opts.connected ?? false) || recentlySeen,
    lastSeenAt: device.lastSeenAt,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
    revokedAt: device.revokedAt,
  };
}
