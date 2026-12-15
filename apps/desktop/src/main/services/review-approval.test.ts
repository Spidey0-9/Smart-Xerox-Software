import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { InvalidJobStatusTransitionError } from '@smart-xerox/shared-types';
import {
  CloudSessionRepository,
  DatabaseManager,
  JobRepository,
  SettingsRepository,
} from '../database/index.js';
import { LiveCloudSyncService } from './cloud-sync-service.js';
import { loadJobFilePreview } from './document-preview.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function createSamplePdfBytes(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    doc.addPage([595, 842]);
  }
  const saved = await doc.save();
  return Buffer.from(saved);
}

// Valid minimal 1x1 PNG file bytes
const SAMPLE_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

// Valid ZIP magic header for .docx
const SAMPLE_DOCX_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

describe('Phase 3: Document Preview, Approval, Rejection, Queue Persistence & Cloud Sync', () => {
  it('previews multi-page PDF, PNG image, and safely blocks macro execution on DOCX in a multi-document submission', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'smart-xerox-preview-'));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    const dbManager = new DatabaseManager(join(tempDir, 'smart-xerox.sqlite'));
    dbManager.initialize();
    cleanups.push(() => dbManager.close());
    const jobs = new JobRepository(dbManager);

    const pdfBytes = await createSamplePdfBytes(3);
    const pdfPath = join(tempDir, 'multi-page.pdf');
    const pngPath = join(tempDir, 'id-card.png');
    const docxPath = join(tempDir, 'letter.docx');
    writeFileSync(pdfPath, pdfBytes);
    writeFileSync(pngPath, SAMPLE_PNG_BYTES);
    writeFileSync(docxPath, SAMPLE_DOCX_BYTES);

    const jobId = randomUUID();
    const pdfFileId = randomUUID();
    const pngFileId = randomUUID();
    const docxFileId = randomUUID();

    jobs.createJob({
      id: jobId,
      shopId: randomUUID(),
      jobReference: 'SX-20261215-MULTI1',
      customerName: 'Kavya Nair',
      initialStatus: 'pending_review',
      files: [
        {
          id: pdfFileId,
          originalFilename: 'notes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: pdfBytes.length,
          sha256Hash: createHash('sha256').update(pdfBytes).digest('hex'),
          localFilePath: pdfPath,
          downloadStatus: 'downloaded',
        },
        {
          id: pngFileId,
          originalFilename: 'id-card.png',
          mimeType: 'image/png',
          fileSizeBytes: SAMPLE_PNG_BYTES.length,
          sha256Hash: createHash('sha256').update(SAMPLE_PNG_BYTES).digest('hex'),
          localFilePath: pngPath,
          downloadStatus: 'downloaded',
        },
        {
          id: docxFileId,
          originalFilename: 'letter.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          fileSizeBytes: SAMPLE_DOCX_BYTES.length,
          sha256Hash: createHash('sha256').update(SAMPLE_DOCX_BYTES).digest('hex'),
          localFilePath: docxPath,
          downloadStatus: 'downloaded',
        },
      ],
    });

    // 1. PDF preview detects all 3 pages and returns base64 bytes
    const pdfPreview = await loadJobFilePreview(jobs, jobId, pdfFileId);
    expect(pdfPreview.kind).toBe('pdf');
    expect(pdfPreview.pageCount).toBe(3);
    expect(Buffer.from(pdfPreview.base64Data!, 'base64').equals(pdfBytes)).toBe(true);

    // 2. Image preview returns kind='image' and pageCount=1
    const pngPreview = await loadJobFilePreview(jobs, jobId, pngFileId);
    expect(pngPreview.kind).toBe('image');
    expect(pngPreview.pageCount).toBe(1);
    expect(Buffer.from(pngPreview.base64Data!, 'base64').equals(SAMPLE_PNG_BYTES)).toBe(true);

    // 3. DOCX never executes or returns raw runnable payload
    const docxPreview = await loadJobFilePreview(jobs, jobId, docxFileId);
    expect(docxPreview.kind).toBe('unsupported');
    expect(docxPreview.base64Data).toBeNull();

    // Verify discovered page counts were persisted back to SQLite
    const hydrated = jobs.getJobById(jobId);
    expect(hydrated?.files.find((f) => f.id === pdfFileId)?.pageCount).toBe(3);
    expect(hydrated?.files.find((f) => f.id === pngFileId)?.pageCount).toBe(1);
  });

  it('enforces approval/rejection state transitions, prevents duplicate approvals, and preserves queue across application restart', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'smart-xerox-queue-'));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));
    const dbPath = join(tempDir, 'smart-xerox.sqlite');

    const dbManager = new DatabaseManager(dbPath);
    dbManager.initialize();
    const jobs = new JobRepository(dbManager);

    const shopId = randomUUID();
    const job1Id = randomUUID();
    const job2Id = randomUUID();
    const job3Id = randomUUID();

    for (const [id, ref] of [
      [job1Id, 'SX-20261215-Q001'],
      [job2Id, 'SX-20261215-Q002'],
      [job3Id, 'SX-20261215-R003'],
    ] as const) {
      jobs.createJob({
        id,
        shopId,
        jobReference: ref,
        initialStatus: 'pending_review',
        files: [
          {
            id: randomUUID(),
            originalFilename: `${ref}.pdf`,
            mimeType: 'application/pdf',
            fileSizeBytes: 1024,
            pageCount: 4,
            downloadStatus: 'downloaded',
          },
        ],
      });
    }

    // Approve Job 1 (pending_review -> approved -> queued)
    const approved1 = jobs.approveAndQueueJob({
      jobId: job1Id,
      printConfig: {
        copies: 3,
        pageRange: '1-3',
        colorMode: 'color',
        duplexMode: 'double',
        paperSize: 'A4',
        targetPrinterName: 'Canon IR 2525',
      },
      idempotencyKey: 'approve-job-1',
    });
    expect(approved1.replayed).toBe(false);
    expect(approved1.job.status).toBe('queued');
    expect(approved1.job.printConfig?.copies).toBe(3);
    expect(approved1.job.printConfig?.colorMode).toBe('color');
    expect(approved1.job.statusEvents.map((e) => e.toStatus)).toEqual([
      'pending_review',
      'approved',
      'queued',
    ]);

    // Retrying with the SAME idempotencyKey replays cleanly with no duplicate queue entry
    const replay1 = jobs.approveAndQueueJob({
      jobId: job1Id,
      printConfig: {
        copies: 3,
        pageRange: '1-3',
        colorMode: 'color',
        duplexMode: 'double',
        paperSize: 'A4',
        targetPrinterName: 'Canon IR 2525',
      },
      idempotencyKey: 'approve-job-1',
    });
    expect(replay1.replayed).toBe(true);
    expect(jobs.listPrintQueue()).toHaveLength(1);

    // Duplicate approval with a DIFFERENT key throws InvalidJobStatusTransitionError
    expect(() =>
      jobs.approveAndQueueJob({
        jobId: job1Id,
        printConfig: {
          copies: 5,
          pageRange: 'all',
          colorMode: 'bw',
          duplexMode: 'single',
          paperSize: 'A4',
          targetPrinterName: null,
        },
        idempotencyKey: 'different-key',
      }),
    ).toThrow(InvalidJobStatusTransitionError);

    // Approve Job 2 -> Queue position #2
    jobs.approveAndQueueJob({
      jobId: job2Id,
      printConfig: {
        copies: 1,
        pageRange: 'all',
        colorMode: 'bw',
        duplexMode: 'single',
        paperSize: 'A3',
        targetPrinterName: null,
      },
    });

    // Reject Job 3 with optional reason -> must NEVER enter print_queue
    const rejected3 = jobs.rejectJob({ jobId: job3Id, reason: 'Unreadable photo scan' });
    expect(rejected3.job.status).toBe('rejected');
    expect(rejected3.job.rejectionReason).toBe('Unreadable photo scan');

    // Invalid transition: cannot approve a rejected job, cannot reject a queued job
    expect(() =>
      jobs.approveAndQueueJob({
        jobId: job3Id,
        printConfig: {
          copies: 1,
          pageRange: 'all',
          colorMode: 'bw',
          duplexMode: 'single',
          paperSize: 'A4',
          targetPrinterName: null,
        },
      }),
    ).toThrow(InvalidJobStatusTransitionError);
    expect(() => jobs.rejectJob({ jobId: job1Id, reason: 'Too late' })).toThrow(
      InvalidJobStatusTransitionError,
    );

    // Simulate full application restart: close SQLite and reopen from disk
    dbManager.close();
    const restartedDb = new DatabaseManager(dbPath);
    restartedDb.initialize();
    cleanups.push(() => restartedDb.close());
    const restartedJobs = new JobRepository(restartedDb);

    const persistedQueue = restartedJobs.listPrintQueue();
    expect(persistedQueue).toHaveLength(2);
    expect(persistedQueue[0]?.queuePosition).toBe(1);
    expect(persistedQueue[0]?.job.id).toBe(job1Id);
    expect(persistedQueue[0]?.job.printConfig?.copies).toBe(3);
    expect(persistedQueue[0]?.job.printConfig?.targetPrinterName).toBe('Canon IR 2525');
    expect(persistedQueue[1]?.queuePosition).toBe(2);
    expect(persistedQueue[1]?.job.id).toBe(job2Id);
    expect(restartedJobs.getJobById(job3Id)?.status).toBe('rejected');
  });

  it('synchronizes approvals and rejections with Cloud API and recovers via SQLite sync_queue when cloud is temporarily offline', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'smart-xerox-sync-review-'));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    const shopId = randomUUID();
    const deviceId = randomUUID();
    const deviceSecret = 'device-secret-phase3-sync-test';
    const jobApproveId = randomUUID();
    const jobRejectId = randomUUID();

    let cloudAvailable = true;
    const syncedCalls: string[] = [];

    const server: HttpServer = createServer((req, res) => {
      if (!cloudAvailable) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Temporary outage' } }));
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.headers['x-device-id'] !== deviceId || req.headers['x-device-secret'] !== deviceSecret) {
        res.writeHead(401);
        res.end();
        return;
      }

      syncedCalls.push(`${req.method} ${url.pathname}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, job: { id: jobApproveId }, replayed: false }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    cleanups.push(async () => new Promise<void>((resolve) => server.close(() => resolve())));

    const dbManager = new DatabaseManager(join(tempDir, 'smart-xerox.sqlite'));
    dbManager.initialize();
    cleanups.push(() => dbManager.close());

    const jobRepository = new JobRepository(dbManager);
    const sessionRepository = new CloudSessionRepository(dbManager);
    const settingsRepository = new SettingsRepository(dbManager, {
      downloadDirectory: join(tempDir, 'downloads'),
      fileRetentionHours: 24,
      cloudApiUrl: baseUrl,
    });

    sessionRepository.saveSession({
      cloudApiUrl: baseUrl,
      shopId,
      shopName: 'Sync Test Shop',
      shopSlug: 'sync-test-shop',
      uploadUrl: 'https://upload.test/s/sync-test-shop',
      deviceId,
      deviceName: 'Counter PC',
      deviceSecret,
      adminEmail: 'owner@test.local',
      lastSyncedAt: null,
    });

    jobRepository.createJob({
      id: jobApproveId,
      shopId,
      jobReference: 'SX-20261215-SYNC1',
      initialStatus: 'pending_review',
      files: [],
    });
    jobRepository.createJob({
      id: jobRejectId,
      shopId,
      jobReference: 'SX-20261215-SYNC2',
      initialStatus: 'pending_review',
      files: [],
    });

    const syncService = new LiveCloudSyncService({
      sessionRepository,
      jobRepository,
      settingsRepository,
    });

    // 1. Online approval syncs print-settings, approve, and queue to Cloud API immediately
    const approveResult = await syncService.approveAndSyncJob({
      jobId: jobApproveId,
      printConfig: {
        copies: 2,
        pageRange: '1-5',
        colorMode: 'bw',
        duplexMode: 'double',
        paperSize: 'A4',
        targetPrinterName: 'HP LaserJet',
      },
    });
    expect(approveResult.cloudSynced).toBe(true);
    expect(approveResult.job.syncStatus).toBe('synced');
    expect(syncedCalls).toEqual([
      `PUT /api/desktop/jobs/${jobApproveId}/print-settings`,
      `POST /api/desktop/jobs/${jobApproveId}/approve`,
      `POST /api/desktop/jobs/${jobApproveId}/queue`,
    ]);

    // 2. Offline rejection saves locally, queues sync_queue entry, then succeeds on reconnect flush
    cloudAvailable = false;
    const rejectResult = await syncService.rejectAndSyncJob({
      jobId: jobRejectId,
      reason: 'Customer cancelled',
    });
    expect(rejectResult.cloudSynced).toBe(false);
    expect(rejectResult.job.status).toBe('rejected');
    expect(jobRepository.listPendingSyncOperations()).toHaveLength(1);

    cloudAvailable = true;
    const flushed = await syncService.flushSyncQueue();
    expect(flushed).toEqual({ flushed: 1, failed: 0 });
    expect(jobRepository.listPendingSyncOperations()).toHaveLength(0);
    expect(jobRepository.getJobById(jobRejectId)?.syncStatus).toBe('synced');
    expect(syncedCalls).toContain(`POST /api/desktop/jobs/${jobRejectId}/reject`);
  });
});
