import { hostname } from 'node:os';
import QRCode from 'qrcode';
import WebSocket from 'ws';
import type {
  ApproveJobInput,
  CloudConnectionInfo,
  CloudSyncTriggerResult,
  ColorMode,
  ConnectionState,
  DesktopCloudConnectInput,
  DesktopCloudSessionInfo,
  DuplexMode,
  JobStatus,
  JobWithDetails,
  PaperSize,
  PrintConfigDraft,
  RejectJobInput,
  ReviewActionResult,
  ShopQrCodePayload,
} from '@smart-xerox/shared-types';
import type {
  CloudSessionRepository,
  JobRepository,
  SettingsRepository,
  StoredCloudSession,
} from '../database/index.js';
import type { CloudSyncService } from './contracts.js';
import { downloadAndVerifyDocument } from './document-downloader.js';

interface CloudLoginApiResponse {
  accessToken: string;
  principal: {
    userId: string;
    email: string;
    role: 'SUPER_ADMIN' | 'ADMIN';
    shopId: string | null;
    accountStatus: string;
    mfaVerified: boolean;
  };
}

interface CloudShopApiResponse {
  shop: {
    id: string;
    slug: string;
    name: string;
    status: string;
    updatedAt: string;
  };
  uploadUrl?: string;
}

interface CloudDeviceRegistrationResponse {
  device: {
    id: string;
    shopId: string;
    deviceName: string;
    status: string;
  };
  deviceId: string;
  deviceSecret: string;
}

interface CloudDesktopJobDetailResponse {
  job: {
    id: string;
    shopId: string;
    jobReference: string;
    customerName: string | null;
    customerPhone: string | null;
    status: JobStatus;
    createdAt: string;
    updatedAt: string;
  };
  files: Array<{
    id: string;
    jobId: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    pageCount: number | null;
    sha256Hash: string | null;
    createdAt: string;
  }>;
  printSettings: {
    copies: number;
    pageRange: string;
    colorMode: ColorMode;
    duplexMode: DuplexMode;
    paperSize: PaperSize;
    targetPrinterName: string | null;
  } | null;
}

interface CloudDownloadUrlResponse {
  fileId: string;
  url: string;
  expiresAt: string;
}

interface ServerWsMessage {
  type: 'connected' | 'pending_jobs' | 'job_available' | 'job_updated' | 'ping' | 'pong' | 'ack_received' | 'error';
  jobId?: string;
  status?: string;
  jobs?: Array<{ jobId: string; jobReference: string; status: string; createdAt: string }>;
  message?: string;
}

export interface LiveCloudSyncDeps {
  sessionRepository: CloudSessionRepository;
  jobRepository: JobRepository;
  settingsRepository: SettingsRepository;
  onIncomingJob?: (job: JobWithDetails) => void;
  onStatusChange?: (status: CloudConnectionInfo) => void;
  fetchImpl?: typeof fetch;
  heartbeatIntervalMs?: number;
  reconnectBaseDelayMs?: number;
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function toWebSocketUrl(httpBaseUrl: string): string {
  const normalized = normalizeBaseUrl(httpBaseUrl);
  if (normalized.startsWith('https://')) {
    return `wss://${normalized.slice('https://'.length)}/ws/desktop`;
  }
  if (normalized.startsWith('http://')) {
    return `ws://${normalized.slice('http://'.length)}/ws/desktop`;
  }
  throw new Error('Cloud API URL must start with http:// or https://.');
}

async function parseJsonOrError<T>(response: Response, context: string): Promise<T> {
  const payload = (await response.json().catch(() => null)) as
    | ({ error?: { message?: string } } & T)
    | null;
  if (!response.ok || !payload) {
    const serverMsg = payload?.error?.message;
    throw new Error(serverMsg ? `${context}: ${serverMsg}` : `${context} (HTTP ${response.status}).`);
  }
  return payload;
}

/**
 * Production CloudSyncService implementation for the Electron main process.
 * Maintains an outbound-only WebSocket to apps/cloud-api (`/ws/desktop`),
 * pulls pending jobs on reconnect, downloads private files via short-lived
 * signed URLs, verifies SHA-256 + magic bytes locally, persists jobs in SQLite,
 * and never triggers automatic printing.
 */
export class LiveCloudSyncService implements CloudSyncService {
  private readonly deps: LiveCloudSyncDeps;
  private readonly fetchFn: typeof fetch;
  private readonly inFlightJobs = new Set<string>();
  private socket: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manuallyDisconnected = false;
  /** Set when the cloud rejects device credentials (401/403): retrying
   *  the same secret cannot succeed, so reconnect must stop and the
   *  operator must re-pair instead of looping forever. */
  private sessionRejected = false;

  private connectionState: ConnectionState = 'not_configured';
  private statusMessage = 'Connect a shop admin account in Settings to enable cloud sync.';
  private lastCheckedAt = new Date().toISOString();

  constructor(deps: LiveCloudSyncDeps) {
    this.deps = deps;
    this.fetchFn = deps.fetchImpl ?? fetch;

    const existing = this.deps.sessionRepository.getSession();
    if (existing) {
      this.connectionState = 'disconnected';
      this.statusMessage = `Paired with "${existing.shopName}". Connecting to cloud...`;
    }
  }

  public getConnectionInfo(): CloudConnectionInfo {
    const session = this.deps.sessionRepository.getSession();
    return {
      state: session ? this.connectionState : 'not_configured',
      endpoint: session?.cloudApiUrl ?? (this.deps.settingsRepository.getSettings().cloudApiUrl || null),
      message: session
        ? this.statusMessage
        : 'Station not paired with Cloud API. Sign in under Settings to receive QR submissions.',
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  public getSessionInfo(): DesktopCloudSessionInfo {
    return this.deps.sessionRepository.getPublicSessionInfo();
  }

  public async connectWithAdminCredentials(
    input: DesktopCloudConnectInput,
  ): Promise<DesktopCloudSessionInfo> {
    const cloudApiUrl = normalizeBaseUrl(input.cloudApiUrl);

    // 1. Authenticate shop admin via Cloud API (Supabase Auth server-side)
    const loginRes = await this.fetchFn(`${cloudApiUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: input.email, password: input.password }),
    });
    const loginData = await parseJsonOrError<CloudLoginApiResponse>(loginRes, 'Cloud sign-in failed');

    if (!loginData.principal.shopId) {
      throw new Error(
        'This account is not bound to a specific shop. Please sign in with a shop ADMIN account.',
      );
    }

    const shopId = loginData.principal.shopId;
    const authHeaders = {
      Authorization: `Bearer ${loginData.accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    // 2. Load shop metadata
    const shopRes = await this.fetchFn(`${cloudApiUrl}/api/admin/shops/${encodeURIComponent(shopId)}`, {
      method: 'GET',
      headers: authHeaders,
    });
    const shopData = await parseJsonOrError<CloudShopApiResponse>(
      shopRes,
      'Failed to load shop profile',
    );

    // 3. Register this desktop station with the shop
    const deviceName = input.deviceName?.trim() || `${hostname()} Desktop`;
    const regRes = await this.fetchFn(
      `${cloudApiUrl}/api/admin/shops/${encodeURIComponent(shopId)}/devices`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ deviceName }),
      },
    );
    const regData = await parseJsonOrError<CloudDeviceRegistrationResponse>(
      regRes,
      'Desktop device registration failed',
    );

    // 4. Verify device credentials and obtain authoritative customer QR upload URL
    const deviceShopRes = await this.fetchFn(`${cloudApiUrl}/api/desktop/shop`, {
      method: 'GET',
      headers: this.deviceHeaders(regData.deviceId, regData.deviceSecret),
    });
    const deviceShopData = await parseJsonOrError<CloudShopApiResponse>(
      deviceShopRes,
      'Failed to verify registered desktop device',
    );

    const uploadUrl =
      deviceShopData.uploadUrl ?? `http://localhost:5174/s/${encodeURIComponent(shopData.shop.slug)}`;

    // 5. Persist pairing securely in SQLite & align local settings
    await this.disconnect();
    this.deps.sessionRepository.saveSession({
      cloudApiUrl,
      shopId: shopData.shop.id,
      shopName: shopData.shop.name,
      shopSlug: shopData.shop.slug,
      uploadUrl,
      deviceId: regData.deviceId,
      deviceName: regData.device.deviceName,
      deviceSecret: regData.deviceSecret,
      adminEmail: loginData.principal.email,
      lastSyncedAt: null,
    });

    this.deps.settingsRepository.updateSettings({
      shopName: shopData.shop.name,
      shopId: shopData.shop.id,
      cloudApiUrl,
    });

    // 6. Start persistent outbound WebSocket + pull any pending jobs
    await this.connect();
    await this.syncPendingJobs();

    return this.getSessionInfo();
  }

  public async connect(): Promise<void> {
    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      this.setStatus('not_configured', 'No paired cloud session found.');
      return;
    }

    this.manuallyDisconnected = false;
    this.sessionRejected = false;
    this.clearTimers();
    this.closeSocketOnly();

    const wsUrl = toWebSocketUrl(session.cloudApiUrl);
    this.setStatus('degraded', `Connecting outbound realtime channel to ${session.cloudApiUrl}...`);

    await new Promise<void>((resolve) => {
      let settled = false;
      const finishOnce = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const ws = new WebSocket(wsUrl, {
        headers: this.deviceHeaders(session.deviceId, session.deviceSecret),
      });
      this.socket = ws;

      const connectTimeout = setTimeout(() => {
        finishOnce();
      }, 5000);

      ws.on('open', () => {
        this.reconnectAttempt = 0;
        this.startHeartbeat();
      });

      ws.on('message', (raw) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(raw.toString('utf8')) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === 'connected') {
          clearTimeout(connectTimeout);
          this.setStatus(
            'connected',
            `Connected to "${session.shopName}" via outbound realtime channel.`,
          );
          void this.flushSyncQueue().catch((error) => {
            console.error('[Smart Xerox] Failed to flush sync queue on connect:', error);
          });
          finishOnce();
          return;
        }

        if (msg.type === 'pending_jobs' && Array.isArray(msg.jobs)) {
          for (const item of msg.jobs) {
            if (item.jobId) {
              void this.ingestJobById(item.jobId).catch((error) => {
                console.error(`[Smart Xerox] Failed to ingest pending job ${item.jobId}:`, error);
              });
            }
          }
          return;
        }

        if (msg.type === 'job_available' && msg.jobId) {
          void this.ingestJobById(msg.jobId).catch((error) => {
            console.error(`[Smart Xerox] Failed to ingest incoming job ${msg.jobId}:`, error);
          });
        }
      });

      ws.on('unexpected-response', (_request, response) => {
        if (response.statusCode === 401 || response.statusCode === 403) {
          this.sessionRejected = true;
          clearTimeout(connectTimeout);
          this.setStatus(
            'degraded',
            'Cloud session is no longer valid (device revoked, shop suspended, or credentials changed). Unpair and re-pair this station in Settings.',
          );
          finishOnce();
        }
      });

      ws.on('error', (error) => {
        clearTimeout(connectTimeout);
        this.setStatus('degraded', `Realtime connection error: ${error.message}`);
        finishOnce();
      });

      ws.on('close', () => {
        clearTimeout(connectTimeout);
        this.stopHeartbeat();
        if (this.socket === ws) {
          this.socket = null;
        }
        finishOnce();

        if (this.sessionRejected) {
          // Status already explains the re-pair action; stop retrying.
          return;
        }
        if (!this.manuallyDisconnected && this.deps.sessionRepository.getSession()) {
          this.setStatus('disconnected', 'Cloud realtime channel disconnected. Reconnecting...');
          this.scheduleReconnect();
        }
      });
    });
  }

  public async disconnect(): Promise<void> {
    this.manuallyDisconnected = true;
    this.clearTimers();
    this.closeSocketOnly();
    const session = this.deps.sessionRepository.getSession();
    this.setStatus(
      session ? 'disconnected' : 'not_configured',
      session ? 'Disconnected from cloud realtime channel.' : 'Station not paired with cloud.',
    );
  }

  public async unpair(): Promise<DesktopCloudSessionInfo> {
    await this.disconnect();
    this.deps.sessionRepository.clearSession();
    this.setStatus('not_configured', 'Station unpaired from Cloud API.');
    return this.getSessionInfo();
  }

  public async syncPendingJobs(): Promise<CloudSyncTriggerResult> {
    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      throw new Error('Desktop station is not paired with Cloud API.');
    }

    const listRes = await this.fetchFn(
      `${session.cloudApiUrl}/api/desktop/jobs?status=pending_review,approved,queued&limit=100`,
      {
        method: 'GET',
        headers: this.deviceHeaders(session.deviceId, session.deviceSecret),
      },
    );
    const listData = await parseJsonOrError<{ jobs: Array<{ id: string }> }>(
      listRes,
      'Failed to list pending cloud jobs',
    );

    let syncedCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];

    for (const item of listData.jobs) {
      try {
        const ingested = await this.ingestJobById(item.id);
        if (ingested) {
          syncedCount += 1;
        } else {
          skippedCount += 1;
        }
      } catch (error) {
        errors.push(
          `Job ${item.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    this.deps.sessionRepository.updateSyncTimestamp(new Date().toISOString());
    await this.flushSyncQueue();
    return { syncedCount, skippedCount, errors };
  }

  /**
   * Approves and queues a job locally in SQLite (pending_review -> approved -> queued),
   * then synchronizes print settings and transitions to the cloud API. If offline or
   * cloud is unreachable, records the sync item in SQLite `sync_queue` for automatic retry.
   */
  public async approveAndSyncJob(input: ApproveJobInput): Promise<ReviewActionResult> {
    const localResult = this.deps.jobRepository.approveAndQueueJob({
      jobId: input.jobId,
      printConfig: input.printConfig,
      idempotencyKey: input.idempotencyKey,
      actor: 'owner',
    });

    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      return {
        job: localResult.job,
        replayed: localResult.replayed,
        cloudSynced: false,
        cloudSyncError: 'Station is not paired with Cloud API; approval saved locally in SQLite.',
      };
    }

    try {
      await this.pushApprovalToCloud(session, input.jobId, input.printConfig);
      this.deps.jobRepository.markJobSyncStatus(input.jobId, 'synced');
      const syncedJob = this.deps.jobRepository.getJobById(input.jobId) ?? localResult.job;
      return {
        job: syncedJob,
        replayed: localResult.replayed,
        cloudSynced: true,
        cloudSyncError: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.jobRepository.markJobSyncStatus(input.jobId, 'failed');
      this.deps.jobRepository.enqueueSyncOperation({
        entityType: 'job',
        entityId: input.jobId,
        operation: 'approve_and_queue',
        payload: { printConfig: input.printConfig },
      });
      const failedSyncJob = this.deps.jobRepository.getJobById(input.jobId) ?? localResult.job;
      return {
        job: failedSyncJob,
        replayed: localResult.replayed,
        cloudSynced: false,
        cloudSyncError: `Saved locally & queued, but cloud sync will retry: ${message}`,
      };
    }
  }

  /**
   * Rejects a job locally in SQLite (pending_review -> rejected) with an optional reason,
   * never adding it to `print_queue`, then synchronizes the rejection with Cloud API.
   */
  public async rejectAndSyncJob(input: RejectJobInput): Promise<ReviewActionResult> {
    const localResult = this.deps.jobRepository.rejectJob({
      jobId: input.jobId,
      reason: input.reason,
      actor: 'owner',
    });

    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      return {
        job: localResult.job,
        replayed: localResult.replayed,
        cloudSynced: false,
        cloudSyncError: 'Station is not paired with Cloud API; rejection saved locally in SQLite.',
      };
    }

    try {
      await this.pushRejectionToCloud(session, input.jobId, input.reason);
      this.deps.jobRepository.markJobSyncStatus(input.jobId, 'synced');
      const syncedJob = this.deps.jobRepository.getJobById(input.jobId) ?? localResult.job;
      return {
        job: syncedJob,
        replayed: localResult.replayed,
        cloudSynced: true,
        cloudSyncError: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.jobRepository.markJobSyncStatus(input.jobId, 'failed');
      this.deps.jobRepository.enqueueSyncOperation({
        entityType: 'job',
        entityId: input.jobId,
        operation: 'reject',
        payload: { reason: input.reason ?? '' },
      });
      const failedSyncJob = this.deps.jobRepository.getJobById(input.jobId) ?? localResult.job;
      return {
        job: failedSyncJob,
        replayed: localResult.replayed,
        cloudSynced: false,
        cloudSyncError: `Rejected locally, but cloud sync will retry: ${message}`,
      };
    }
  }

  public async flushSyncQueue(): Promise<{ flushed: number; failed: number }> {
    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      return { flushed: 0, failed: 0 };
    }

    const pending = this.deps.jobRepository.listPendingSyncOperations();
    let flushed = 0;
    let failed = 0;

    for (const item of pending) {
      try {
        const parsed = JSON.parse(item.payloadJson) as Record<string, unknown>;
        if (item.operation === 'approve_and_queue') {
          await this.pushApprovalToCloud(
            session,
            item.entityId,
            parsed['printConfig'] as PrintConfigDraft,
          );
        } else if (item.operation === 'reject') {
          await this.pushRejectionToCloud(
            session,
            item.entityId,
            typeof parsed['reason'] === 'string' ? parsed['reason'] : undefined,
          );
        }
        this.deps.jobRepository.markJobSyncStatus(item.entityId, 'synced');
        this.deps.jobRepository.removeSyncOperation(item.id);
        flushed += 1;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.deps.jobRepository.recordSyncOperationError(item.id, msg);
        failed += 1;
      }
    }

    return { flushed, failed };
  }

  private async pushApprovalToCloud(
    session: StoredCloudSession,
    jobId: string,
    printConfig: PrintConfigDraft,
  ): Promise<void> {
    const baseHeaders = {
      ...this.deviceHeaders(session.deviceId, session.deviceSecret),
      'Content-Type': 'application/json',
    };

    const settingsRes = await this.fetchFn(
      `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}/print-settings`,
      {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify(printConfig),
      },
    );
    await parseJsonOrError(settingsRes, 'Failed to sync print settings');

    const approveRes = await this.fetchFn(
      `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}/approve`,
      {
        method: 'POST',
        headers: { ...baseHeaders, 'Idempotency-Key': `desktop-approve:${session.deviceId}:${jobId}` },
        body: JSON.stringify({}),
      },
    );
    await parseJsonOrError(approveRes, 'Failed to sync job approval');

    const queueRes = await this.fetchFn(
      `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}/queue`,
      {
        method: 'POST',
        headers: { ...baseHeaders, 'Idempotency-Key': `desktop-queue:${session.deviceId}:${jobId}` },
        body: JSON.stringify({}),
      },
    );
    await parseJsonOrError(queueRes, 'Failed to sync job queue transition');
  }

  private async pushRejectionToCloud(
    session: StoredCloudSession,
    jobId: string,
    reason?: string,
  ): Promise<void> {
    const rejectRes = await this.fetchFn(
      `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}/reject`,
      {
        method: 'POST',
        headers: {
          ...this.deviceHeaders(session.deviceId, session.deviceSecret),
          'Content-Type': 'application/json',
          'Idempotency-Key': `desktop-reject:${session.deviceId}:${jobId}`,
        },
        body: JSON.stringify(reason && reason.trim().length > 0 ? { reason: reason.trim() } : {}),
      },
    );
    await parseJsonOrError(rejectRes, 'Failed to sync job rejection');
  }

  public async ingestJobById(jobId: string): Promise<JobWithDetails | null> {
    const session = this.deps.sessionRepository.getSession();
    if (!session) {
      return null;
    }

    // Deduplicate against already-persisted local jobs & concurrent notifications
    if (this.deps.jobRepository.getJobById(jobId) || this.inFlightJobs.has(jobId)) {
      return null;
    }
    this.inFlightJobs.add(jobId);

    try {
      const headers = this.deviceHeaders(session.deviceId, session.deviceSecret);
      const detailRes = await this.fetchFn(
        `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}`,
        { method: 'GET', headers },
      );
      const detail = await parseJsonOrError<CloudDesktopJobDetailResponse>(
        detailRes,
        `Failed to fetch job ${jobId}`,
      );

      // Tenant safety check on desktop side as well
      if (detail.job.shopId !== session.shopId) {
        throw new Error('Received job belonging to a different shop; refusing ingestion.');
      }

      const downloadDir = this.deps.settingsRepository.getSettings().downloadDirectory;
      const verifiedFiles: Array<{
        id: string;
        originalFilename: string;
        mimeType: string;
        fileSizeBytes: number;
        pageCount: number | null;
        sha256Hash: string;
        storageObjectPath: string | null;
        localFilePath: string;
        downloadStatus: 'downloaded';
      }> = [];

      for (const file of detail.files) {
        const signedRes = await this.fetchFn(
          `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(jobId)}/download-url?fileId=${encodeURIComponent(file.id)}`,
          { method: 'GET', headers },
        );
        const signed = await parseJsonOrError<CloudDownloadUrlResponse>(
          signedRes,
          `Failed to obtain signed download URL for ${file.originalFilename}`,
        );

        const localDoc = await downloadAndVerifyDocument({
          downloadUrl: signed.url,
          baseDownloadDir: downloadDir,
          jobId: detail.job.id,
          fileId: file.id,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          expectedSha256: file.sha256Hash,
          fetchImpl: this.fetchFn,
        });

        verifiedFiles.push({
          id: file.id,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          fileSizeBytes: localDoc.fileSizeBytes,
          pageCount: localDoc.pageCount ?? file.pageCount,
          sha256Hash: localDoc.sha256Hash,
          storageObjectPath: null,
          localFilePath: localDoc.localFilePath,
          downloadStatus: 'downloaded',
        });
      }

      // Persist job in SQLite — NEVER auto-print!
      const persisted = this.deps.jobRepository.createJob({
        id: detail.job.id,
        shopId: detail.job.shopId,
        jobReference: detail.job.jobReference,
        customerName: detail.job.customerName,
        customerPhone: detail.job.customerPhone,
        initialStatus: detail.job.status,
        createdAt: detail.job.createdAt,
        printConfig: detail.printSettings ?? undefined,
        files: verifiedFiles,
        actor: 'cloud-sync',
      });

      this.deps.sessionRepository.updateSyncTimestamp(new Date().toISOString());

      // Acknowledge receipt to Cloud API (HTTP + WS)
      const ackKey = `ack:${session.deviceId}:${detail.job.id}`;
      await this.fetchFn(
        `${session.cloudApiUrl}/api/desktop/jobs/${encodeURIComponent(detail.job.id)}/ack`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ idempotencyKey: ackKey }),
        },
      ).catch(() => undefined);

      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(
          JSON.stringify({ type: 'ack', jobId: detail.job.id, idempotencyKey: ackKey }),
        );
      }

      this.deps.onIncomingJob?.(persisted);
      return persisted;
    } finally {
      this.inFlightJobs.delete(jobId);
    }
  }

  public async getShopQrCode(): Promise<ShopQrCodePayload | null> {
    let session: StoredCloudSession | null = this.deps.sessionRepository.getSession();
    if (!session) {
      return null;
    }

    // Attempt live refresh of shop slug / upload URL from Cloud API
    try {
      const res = await this.fetchFn(`${session.cloudApiUrl}/api/desktop/shop`, {
        method: 'GET',
        headers: this.deviceHeaders(session.deviceId, session.deviceSecret),
      });
      if (res.ok) {
        const data = (await res.json()) as CloudShopApiResponse;
        if (data.shop && data.uploadUrl) {
          this.deps.sessionRepository.updateShopMetadata(
            data.shop.name,
            data.shop.slug,
            data.uploadUrl,
          );
          session = this.deps.sessionRepository.getSession() ?? session;
        }
      }
    } catch {
      // Fall back to cached session metadata if temporarily offline
    }

    const qrSvg = await QRCode.toString(session.uploadUrl, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 280,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });

    return {
      shopId: session.shopId,
      shopName: session.shopName,
      qrSlug: session.shopSlug,
      uploadUrl: session.uploadUrl,
      qrActive: true,
      updatedAt: session.updatedAt,
      qrSvg,
    };
  }

  private deviceHeaders(deviceId: string, deviceSecret: string): Record<string, string> {
    return {
      'X-Device-Id': deviceId,
      'X-Device-Secret': deviceSecret,
      Accept: 'application/json',
    };
  }

  private setStatus(state: ConnectionState, message: string): void {
    this.connectionState = state;
    this.statusMessage = message;
    this.lastCheckedAt = new Date().toISOString();
    this.deps.onStatusChange?.(this.getConnectionInfo());
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.deps.heartbeatIntervalMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ type: 'heartbeat' }));
      }
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manuallyDisconnected) return;
    const base = this.deps.reconnectBaseDelayMs ?? 1500;
    const delay = Math.min(30_000, base * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocketOnly(): void {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // already closed
      }
      this.socket = null;
    }
  }
}
