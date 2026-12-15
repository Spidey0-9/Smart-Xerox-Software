import { randomUUID } from 'node:crypto';
import {
  assertValidJobStatusTransition,
  type ColorMode,
  type DashboardSummary,
  type DownloadStatus,
  type DuplexMode,
  type JobFile,
  type JobStatus,
  type JobStatusEvent,
  type JobWithDetails,
  type ListJobsQuery,
  type PaperSize,
  type PrintAttempt,
  type PrintConfig,
  type PrintConfigDraft,
  type PrintJob,
  type PrintQueueItem,
  type PrintSubmissionStatus,
  type SyncStatus,
  type UUID,
} from '@smart-xerox/shared-types';
import type { DatabaseManager } from '../database-manager.js';

interface JobRow {
  id: string;
  shop_id: string;
  job_reference: string;
  customer_name: string | null;
  customer_phone: string | null;
  status: JobStatus;
  rejection_reason: string | null;
  sync_status: SyncStatus;
  cloud_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

interface JobFileRow {
  id: string;
  job_id: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  page_count: number | null;
  sha256_hash: string | null;
  storage_object_path: string | null;
  local_file_path: string | null;
  download_status: DownloadStatus;
  created_at: string;
}

interface PrintConfigRow {
  job_id: string;
  copies: number;
  page_range: string;
  color_mode: ColorMode;
  duplex_mode: DuplexMode;
  paper_size: PaperSize;
  target_printer_name: string | null;
  updated_at: string;
}

interface PrintAttemptRow {
  id: string;
  job_id: string;
  attempt_number: number;
  idempotency_key: string;
  printer_name: string;
  submission_status: PrintSubmissionStatus;
  spooler_job_id: string | null;
  spooler_status: string | null;
  error_message: string | null;
  submitted_at: string;
  confirmed_completed_at: string | null;
}

interface JobStatusEventRow {
  id: string;
  job_id: string;
  from_status: JobStatus | null;
  to_status: JobStatus;
  actor: string;
  note: string | null;
  created_at: string;
}

interface PrintQueueRow {
  job_id: string;
  queue_position: number;
  approved_at: string;
  queued_at: string;
  approval_idempotency_key: string;
}

export interface SyncQueueItem {
  id: UUID;
  entityType: string;
  entityId: UUID;
  operation: 'approve_and_queue' | 'reject';
  payloadJson: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SyncQueueRow {
  id: string;
  entity_type: string;
  entity_id: string;
  operation: 'approve_and_queue' | 'reject';
  payload_json: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface LocalReviewTransitionResult {
  job: JobWithDetails;
  replayed: boolean;
}

export interface CreateLocalJobInput {
  id: UUID;
  shopId: UUID;
  jobReference: string;
  customerName?: string | null;
  customerPhone?: string | null;
  initialStatus?: JobStatus;
  createdAt?: string;
  printConfig?: {
    copies?: number;
    pageRange?: string;
    colorMode?: ColorMode;
    duplexMode?: DuplexMode;
    paperSize?: PaperSize;
    targetPrinterName?: string | null;
  };
  files: Array<{
    id: UUID;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    pageCount?: number | null;
    sha256Hash?: string | null;
    storageObjectPath?: string | null;
    localFilePath?: string | null;
    downloadStatus?: DownloadStatus;
  }>;
  actor?: string;
}

export class JobRepository {
  private readonly dbManager: DatabaseManager;

  constructor(dbManager: DatabaseManager) {
    this.dbManager = dbManager;
  }

  public createJob(input: CreateLocalJobInput): JobWithDetails {
    const now = new Date().toISOString();
    const createdAt = input.createdAt ?? now;
    const initialStatus: JobStatus = input.initialStatus ?? 'uploaded';
    const actor = input.actor ?? 'system';
    const cfg = input.printConfig;

    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();

      conn
        .prepare(
          `INSERT INTO jobs (
            id, shop_id, job_reference, customer_name, customer_phone,
            status, rejection_reason, sync_status, cloud_updated_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'synced', ?, ?, ?)`,
        )
        .run(
          input.id,
          input.shopId,
          input.jobReference,
          input.customerName ?? null,
          input.customerPhone ?? null,
          initialStatus,
          now,
          createdAt,
          now,
        );

      const insertFile = conn.prepare(
        `INSERT INTO job_files (
          id, job_id, original_filename, mime_type, file_size_bytes,
          page_count, sha256_hash, storage_object_path, local_file_path,
          download_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const file of input.files) {
        insertFile.run(
          file.id,
          input.id,
          file.originalFilename,
          file.mimeType,
          file.fileSizeBytes,
          file.pageCount ?? null,
          file.sha256Hash ?? null,
          file.storageObjectPath ?? null,
          file.localFilePath ?? null,
          file.downloadStatus ?? 'pending',
          createdAt,
        );
      }

      conn
        .prepare(
          `INSERT INTO print_configs (
            job_id, copies, page_range, color_mode, duplex_mode, paper_size, target_printer_name, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          cfg?.copies ?? 1,
          cfg?.pageRange ?? 'all',
          cfg?.colorMode ?? 'bw',
          cfg?.duplexMode ?? 'single',
          cfg?.paperSize ?? 'A4',
          cfg?.targetPrinterName ?? null,
          now,
        );

      conn
        .prepare(
          `INSERT INTO job_status_events (
            id, job_id, from_status, to_status, actor, note, created_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), input.id, initialStatus, actor, 'Job received locally', now);
    });

    const created = this.getJobById(input.id);
    if (!created) {
      throw new Error(`Created job ${input.id} could not be retrieved.`);
    }
    return created;
  }

  public transitionJobStatus(
    jobId: UUID,
    nextStatus: JobStatus,
    options?: { actor?: string; note?: string | null; rejectionReason?: string | null },
  ): JobWithDetails {
    const now = new Date().toISOString();
    const actor = options?.actor ?? 'owner';

    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();
      const existing = conn
        .prepare('SELECT id, status FROM jobs WHERE id = ?')
        .get<{ id: string; status: JobStatus }>(jobId);

      if (!existing) {
        throw new Error(`Job "${jobId}" not found.`);
      }

      assertValidJobStatusTransition(existing.status, nextStatus);

      conn
        .prepare(
          `UPDATE jobs
           SET status = ?,
               rejection_reason = COALESCE(?, rejection_reason),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(nextStatus, options?.rejectionReason ?? null, now, jobId);

      conn
        .prepare(
          `INSERT INTO job_status_events (
            id, job_id, from_status, to_status, actor, note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), jobId, existing.status, nextStatus, actor, options?.note ?? null, now);
    });

    const updated = this.getJobById(jobId);
    if (!updated) {
      throw new Error(`Updated job "${jobId}" could not be retrieved.`);
    }
    return updated;
  }

  public updatePrintConfig(jobId: UUID, config: PrintConfigDraft): JobWithDetails {
    const now = new Date().toISOString();

    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();
      const existing = conn
        .prepare('SELECT id, status FROM jobs WHERE id = ?')
        .get<{ id: string; status: JobStatus }>(jobId);

      if (!existing) {
        throw new Error(`Job "${jobId}" not found.`);
      }
      if (existing.status !== 'pending_review' && existing.status !== 'uploaded') {
        throw new Error(
          `Print settings can only be edited while awaiting review (current status: "${existing.status}").`,
        );
      }

      conn
        .prepare(
          `INSERT INTO print_configs (
            job_id, copies, page_range, color_mode, duplex_mode, paper_size, target_printer_name, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(job_id) DO UPDATE SET
            copies = excluded.copies,
            page_range = excluded.page_range,
            color_mode = excluded.color_mode,
            duplex_mode = excluded.duplex_mode,
            paper_size = excluded.paper_size,
            target_printer_name = excluded.target_printer_name,
            updated_at = excluded.updated_at`,
        )
        .run(
          jobId,
          config.copies,
          config.pageRange,
          config.colorMode,
          config.duplexMode,
          config.paperSize,
          config.targetPrinterName,
          now,
        );

      conn.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?').run(now, jobId);
    });

    const updated = this.getJobById(jobId);
    if (!updated) {
      throw new Error(`Updated job "${jobId}" could not be retrieved.`);
    }
    return updated;
  }

  /**
   * Atomically executes `pending_review -> approved -> queued`, saves final print
   * settings, inserts both audit events, and appends exactly one entry to `print_queue`.
   * Prevents duplicate approvals and duplicate queue creation via SQLite constraints
   * and idempotency key checks.
   */
  public approveAndQueueJob(input: {
    jobId: UUID;
    printConfig: PrintConfigDraft;
    idempotencyKey?: string;
    actor?: string;
  }): LocalReviewTransitionResult {
    const now = new Date().toISOString();
    const actor = input.actor ?? 'owner';
    const approvalKey = input.idempotencyKey?.trim() || `approve:${input.jobId}`;
    let replayed = false;

    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();
      const existing = conn
        .prepare('SELECT id, status FROM jobs WHERE id = ?')
        .get<{ id: string; status: JobStatus }>(input.jobId);

      if (!existing) {
        throw new Error(`Job "${input.jobId}" not found.`);
      }

      const existingQueueRow = conn
        .prepare('SELECT * FROM print_queue WHERE job_id = ?')
        .get<PrintQueueRow>(input.jobId);

      // Idempotent replay ONLY when caller explicitly retries the same idempotency key
      if (
        existingQueueRow &&
        input.idempotencyKey &&
        existingQueueRow.approval_idempotency_key === approvalKey
      ) {
        replayed = true;
        return;
      }

      // Enforce validated state transitions: pending_review -> approved -> queued
      assertValidJobStatusTransition(existing.status, 'approved');
      assertValidJobStatusTransition('approved', 'queued');

      if (existingQueueRow) {
        throw new Error(`Job "${input.jobId}" is already in the printing queue.`);
      }

      conn
        .prepare(
          `INSERT INTO print_configs (
            job_id, copies, page_range, color_mode, duplex_mode, paper_size, target_printer_name, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(job_id) DO UPDATE SET
            copies = excluded.copies,
            page_range = excluded.page_range,
            color_mode = excluded.color_mode,
            duplex_mode = excluded.duplex_mode,
            paper_size = excluded.paper_size,
            target_printer_name = excluded.target_printer_name,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.jobId,
          input.printConfig.copies,
          input.printConfig.pageRange,
          input.printConfig.colorMode,
          input.printConfig.duplexMode,
          input.printConfig.paperSize,
          input.printConfig.targetPrinterName,
          now,
        );

      conn
        .prepare(`UPDATE jobs SET status = 'queued', sync_status = 'pending', updated_at = ? WHERE id = ?`)
        .run(now, input.jobId);

      const insertEvent = conn.prepare(
        `INSERT INTO job_status_events (
          id, job_id, from_status, to_status, actor, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insertEvent.run(
        randomUUID(),
        input.jobId,
        existing.status,
        'approved',
        actor,
        `Approved (${input.printConfig.copies}x ${input.printConfig.colorMode.toUpperCase()} ${input.printConfig.paperSize})`,
        now,
      );
      insertEvent.run(
        randomUUID(),
        input.jobId,
        'approved',
        'queued',
        actor,
        'Added to local printing queue',
        now,
      );

      const nextPosRow = conn
        .prepare('SELECT COALESCE(MAX(queue_position), 0) + 1 AS nextPos FROM print_queue')
        .get<{ nextPos: number }>();
      const nextPos = Number(nextPosRow?.nextPos ?? 1);

      conn
        .prepare(
          `INSERT INTO print_queue (
            job_id, queue_position, approved_at, queued_at, approval_idempotency_key
          ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(input.jobId, nextPos, now, now, approvalKey);
    });

    const updated = this.getJobById(input.jobId);
    if (!updated) {
      throw new Error(`Approved job "${input.jobId}" could not be retrieved.`);
    }
    return { job: updated, replayed };
  }

  /**
   * Atomically transitions `pending_review -> rejected` with an optional reason.
   * Rejected jobs never enter `print_queue`.
   */
  public rejectJob(input: {
    jobId: UUID;
    reason?: string;
    actor?: string;
  }): LocalReviewTransitionResult {
    const now = new Date().toISOString();
    const actor = input.actor ?? 'owner';
    const trimmedReason = input.reason?.trim() || null;

    this.dbManager.transaction(() => {
      const conn = this.dbManager.getConnection();
      const existing = conn
        .prepare('SELECT id, status FROM jobs WHERE id = ?')
        .get<{ id: string; status: JobStatus }>(input.jobId);

      if (!existing) {
        throw new Error(`Job "${input.jobId}" not found.`);
      }

      assertValidJobStatusTransition(existing.status, 'rejected');

      conn
        .prepare(
          `UPDATE jobs
           SET status = 'rejected',
               rejection_reason = ?,
               sync_status = 'pending',
               updated_at = ?
           WHERE id = ?`,
        )
        .run(trimmedReason, now, input.jobId);

      conn
        .prepare(
          `INSERT INTO job_status_events (
            id, job_id, from_status, to_status, actor, note, created_at
          ) VALUES (?, ?, ?, 'rejected', ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          input.jobId,
          existing.status,
          actor,
          trimmedReason ?? 'Rejected by shop operator',
          now,
        );
    });

    const updated = this.getJobById(input.jobId);
    if (!updated) {
      throw new Error(`Rejected job "${input.jobId}" could not be retrieved.`);
    }
    return { job: updated, replayed: false };
  }

  public listPrintQueue(): PrintQueueItem[] {
    const conn = this.dbManager.getConnection();
    const rows = conn
      .prepare('SELECT * FROM print_queue ORDER BY queue_position ASC')
      .all<PrintQueueRow>();

    const items: PrintQueueItem[] = [];
    for (const row of rows) {
      const job = this.getJobById(row.job_id);
      if (job) {
        items.push({
          queuePosition: Number(row.queue_position),
          approvedAt: row.approved_at,
          queuedAt: row.queued_at,
          job,
        });
      }
    }
    return items;
  }

  public updateFilePageCount(fileId: UUID, pageCount: number): void {
    const conn = this.dbManager.getConnection();
    conn.prepare('UPDATE job_files SET page_count = ? WHERE id = ?').run(pageCount, fileId);
  }

  public markJobSyncStatus(jobId: UUID, syncStatus: SyncStatus): void {
    const now = new Date().toISOString();
    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        `UPDATE jobs
         SET sync_status = ?,
             cloud_updated_at = CASE WHEN ? = 'synced' THEN ? ELSE cloud_updated_at END,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(syncStatus, syncStatus, now, now, jobId);
  }

  public enqueueSyncOperation(input: {
    entityType: string;
    entityId: UUID;
    operation: 'approve_and_queue' | 'reject';
    payload: Record<string, unknown>;
  }): SyncQueueItem {
    const now = new Date().toISOString();
    const id = randomUUID();
    const payloadJson = JSON.stringify(input.payload);
    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        `INSERT INTO sync_queue (
          id, entity_type, entity_id, operation, payload_json, attempts, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(id, input.entityType, input.entityId, input.operation, payloadJson, now, now);

    return {
      id,
      entityType: input.entityType,
      entityId: input.entityId,
      operation: input.operation,
      payloadJson,
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  public listPendingSyncOperations(): SyncQueueItem[] {
    const conn = this.dbManager.getConnection();
    const rows = conn
      .prepare('SELECT * FROM sync_queue ORDER BY created_at ASC')
      .all<SyncQueueRow>();

    return rows.map((row) => ({
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      operation: row.operation,
      payloadJson: row.payload_json,
      attempts: Number(row.attempts),
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  public removeSyncOperation(id: UUID): void {
    const conn = this.dbManager.getConnection();
    conn.prepare('DELETE FROM sync_queue WHERE id = ?').run(id);
  }

  public recordSyncOperationError(id: UUID, errorMessage: string): void {
    const now = new Date().toISOString();
    const conn = this.dbManager.getConnection();
    conn
      .prepare(
        'UPDATE sync_queue SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?',
      )
      .run(errorMessage, now, id);
  }

  public listJobs(query?: ListJobsQuery): JobWithDetails[] {
    const conn = this.dbManager.getConnection();
    const limit = query?.limit ?? 100;

    let jobRows: JobRow[];
    if (query?.statuses && query.statuses.length > 0) {
      const placeholders = query.statuses.map(() => '?').join(', ');
      jobRows = conn
        .prepare(
          `SELECT * FROM jobs WHERE status IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`,
        )
        .all<JobRow>(...query.statuses, limit);
    } else {
      jobRows = conn
        .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?')
        .all<JobRow>(limit);
    }

    return jobRows.map((row) => this.hydrateJob(row));
  }

  public getJobById(jobId: UUID): JobWithDetails | null {
    const conn = this.dbManager.getConnection();
    const row = conn.prepare('SELECT * FROM jobs WHERE id = ?').get<JobRow>(jobId);
    if (!row) {
      return null;
    }
    return this.hydrateJob(row);
  }

  public getDashboardSummary(referenceDate: Date = new Date()): DashboardSummary {
    const conn = this.dbManager.getConnection();
    const startOfTodayUtc = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate(),
        0,
        0,
        0,
        0,
      ),
    ).toISOString();

    const todayRow = conn
      .prepare('SELECT COUNT(*) AS count FROM jobs WHERE created_at >= ?')
      .get<{ count: number }>(startOfTodayUtc);

    const statusRows = conn
      .prepare('SELECT status, COUNT(*) AS count FROM jobs GROUP BY status')
      .all<{ status: JobStatus; count: number }>();

    const counts = new Map<JobStatus, number>();
    for (const row of statusRows) {
      counts.set(row.status, Number(row.count));
    }

    return {
      totalSubmissionsToday: Number(todayRow?.count ?? 0),
      pendingApprovals: (counts.get('uploaded') ?? 0) + (counts.get('pending_review') ?? 0),
      jobsPrinting: counts.get('printing') ?? 0,
      completedJobs: counts.get('completed') ?? 0,
      failedJobs: counts.get('failed') ?? 0,
      queuedJobs: (counts.get('approved') ?? 0) + (counts.get('queued') ?? 0),
      rejectedJobs: counts.get('rejected') ?? 0,
    };
  }

  private hydrateJob(row: JobRow): JobWithDetails {
    const conn = this.dbManager.getConnection();

    const fileRows = conn
      .prepare('SELECT * FROM job_files WHERE job_id = ? ORDER BY created_at ASC')
      .all<JobFileRow>(row.id);

    const configRow = conn
      .prepare('SELECT * FROM print_configs WHERE job_id = ?')
      .get<PrintConfigRow>(row.id);

    const attemptRows = conn
      .prepare('SELECT * FROM print_attempts WHERE job_id = ? ORDER BY attempt_number ASC')
      .all<PrintAttemptRow>(row.id);

    const eventRows = conn
      .prepare('SELECT * FROM job_status_events WHERE job_id = ? ORDER BY created_at ASC')
      .all<JobStatusEventRow>(row.id);

    const job: PrintJob = {
      id: row.id,
      shopId: row.shop_id,
      jobReference: row.job_reference,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      status: row.status,
      rejectionReason: row.rejection_reason,
      syncStatus: row.sync_status,
      cloudUpdatedAt: row.cloud_updated_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    const files: JobFile[] = fileRows.map((file) => ({
      id: file.id,
      jobId: file.job_id,
      originalFilename: file.original_filename,
      mimeType: file.mime_type,
      fileSizeBytes: Number(file.file_size_bytes),
      pageCount: file.page_count === null ? null : Number(file.page_count),
      sha256Hash: file.sha256_hash,
      storageObjectPath: file.storage_object_path,
      localFilePath: file.local_file_path,
      downloadStatus: file.download_status,
      createdAt: file.created_at,
    }));

    const printConfig: PrintConfig | null = configRow
      ? {
          jobId: configRow.job_id,
          copies: Number(configRow.copies),
          pageRange: configRow.page_range,
          colorMode: configRow.color_mode,
          duplexMode: configRow.duplex_mode,
          paperSize: configRow.paper_size,
          targetPrinterName: configRow.target_printer_name,
          updatedAt: configRow.updated_at,
        }
      : null;

    const printAttempts: PrintAttempt[] = attemptRows.map((attempt) => ({
      id: attempt.id,
      jobId: attempt.job_id,
      attemptNumber: Number(attempt.attempt_number),
      idempotencyKey: attempt.idempotency_key,
      printerName: attempt.printer_name,
      submissionStatus: attempt.submission_status,
      spoolerJobId: attempt.spooler_job_id,
      spoolerStatus: attempt.spooler_status,
      errorMessage: attempt.error_message,
      submittedAt: attempt.submitted_at,
      confirmedCompletedAt: attempt.confirmed_completed_at,
    }));

    const statusEvents: JobStatusEvent[] = eventRows.map((event) => ({
      id: event.id,
      jobId: event.job_id,
      fromStatus: event.from_status,
      toStatus: event.to_status,
      actor: event.actor,
      note: event.note,
      createdAt: event.created_at,
    }));

    return {
      ...job,
      files,
      printConfig,
      printAttempts,
      statusEvents,
    };
  }
}
