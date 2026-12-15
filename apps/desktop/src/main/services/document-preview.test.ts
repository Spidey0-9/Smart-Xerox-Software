import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobWithDetails } from '@smart-xerox/shared-types';
import { loadJobFilePreview } from './document-preview.js';
import type { JobRepository } from '../database/index.js';

const JOB_ID = '11111111-1111-4111-8111-111111111111';
const FILE_ID = '22222222-2222-4222-8222-222222222222';
const PDF_BYTES = Buffer.from('%PDF-1.7\npreview test body\n');
const DOCX_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

let tempDir: string;
let downloadDir: string;

function fakeRepo(job: Partial<JobWithDetails> | null): JobRepository {
  return {
    getJobById: () => job as JobWithDetails | null,
    updateFilePageCount: () => undefined,
  } as unknown as JobRepository;
}

function makeJob(overrides: Record<string, unknown> = {}): JobWithDetails {
  return {
    id: JOB_ID,
    shopId: 'shop-1',
    jobReference: 'SX-TEST-001',
    customerName: 'Test Customer',
    customerPhone: null,
    status: 'pending_review',
    rejectionReason: null,
    syncStatus: 'synced',
    cloudUpdatedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    files: [
      {
        id: FILE_ID,
        jobId: JOB_ID,
        originalFilename: 'doc.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: PDF_BYTES.length,
        pageCount: 3,
        sha256Hash: 'a'.repeat(64),
        storageObjectPath: null,
        localFilePath: join(downloadDir, JOB_ID, `${FILE_ID}.pdf`),
        downloadStatus: 'downloaded',
        createdAt: new Date().toISOString(),
      },
    ],
    printConfig: null,
    printAttempts: [],
    statusEvents: [],
    ...overrides,
  } as JobWithDetails;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'sx-preview-test-'));
  downloadDir = join(tempDir, 'downloads');
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('document preview', () => {
  it('returns base64 pdf content for a downloaded verified file inside the download dir', async () => {
    const { mkdirSync } = await import('node:fs');
    const path = join(downloadDir, JOB_ID, `${FILE_ID}.pdf`);
    mkdirSync(join(downloadDir, JOB_ID), { recursive: true });
    writeFileSync(path, PDF_BYTES);

    const payload = await loadJobFilePreview(fakeRepo(makeJob()), JOB_ID, FILE_ID, downloadDir);
    expect(payload.kind).toBe('pdf');
    expect(payload.pageCount).toBe(3);
    expect(Buffer.from(payload.base64Data ?? '', 'base64').equals(PDF_BYTES)).toBe(true);
  });

  it('blocks files whose stored path escapes the download directory', async () => {
    const { mkdirSync } = await import('node:fs');
    const outside = join(tempDir, 'outside.pdf');
    mkdirSync(downloadDir, { recursive: true });
    writeFileSync(outside, PDF_BYTES);
    const job = makeJob();
    (job.files[0] as NonNullable<(typeof job.files)[number]>).localFilePath = outside;

    await expect(loadJobFilePreview(fakeRepo(job), JOB_ID, FILE_ID, downloadDir)).rejects.toThrow(
      /outside the download directory/,
    );
  });

  it('returns unsupported kind without content for DOCX', async () => {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(downloadDir, JOB_ID), { recursive: true });
    const docxPath = join(downloadDir, JOB_ID, `${FILE_ID}.docx`);
    writeFileSync(docxPath, DOCX_BYTES);
    const job = makeJob();
    const file = job.files[0] as NonNullable<(typeof job.files)[number]>;
    file.originalFilename = 'letter.docx';
    file.mimeType =
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    file.localFilePath = docxPath;

    const payload = await loadJobFilePreview(fakeRepo(job), JOB_ID, FILE_ID, downloadDir);
    expect(payload.kind).toBe('unsupported');
    expect(payload.base64Data).toBeNull();
  });

  it('rejects missing jobs and missing local files', async () => {
    await expect(loadJobFilePreview(fakeRepo(null), JOB_ID, FILE_ID, downloadDir)).rejects.toThrow(
      /not found/,
    );
    await expect(
      loadJobFilePreview(fakeRepo(makeJob()), JOB_ID, FILE_ID, downloadDir),
    ).rejects.toThrow(/missing on disk/);
  });

  it('blocks preview when the local bytes fail signature validation', async () => {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(downloadDir, JOB_ID), { recursive: true });
    writeFileSync(join(downloadDir, JOB_ID, `${FILE_ID}.pdf`), Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    await expect(
      loadJobFilePreview(fakeRepo(makeJob()), JOB_ID, FILE_ID, downloadDir),
    ).rejects.toThrow(/Blocked preview/);
  });
});
