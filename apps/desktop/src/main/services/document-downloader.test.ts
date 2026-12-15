import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DocumentIntegrityError,
  downloadAndVerifyDocument,
} from './document-downloader.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'smart-xerox-dl-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('downloadAndVerifyDocument', () => {
  it('downloads, verifies SHA-256 and PDF signature, and sanitizes local path against traversal', async () => {
    const baseDir = createTempDir();
    const pdfBytes = Buffer.from('%PDF-1.7\n%verified-document-body\n', 'utf8');
    const sha256 = createHash('sha256').update(pdfBytes).digest('hex');
    const jobId = randomUUID();
    const fileId = randomUUID();

    const fakeFetch: typeof fetch = async () =>
      new Response(pdfBytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-length': String(pdfBytes.length) },
      });

    const result = await downloadAndVerifyDocument({
      downloadUrl: 'https://storage.local/signed/doc',
      baseDownloadDir: baseDir,
      jobId,
      fileId,
      originalFilename: '../../evil-path-traversal.pdf',
      expectedSha256: sha256,
      fetchImpl: fakeFetch,
    });

    expect(result.sha256Hash).toBe(sha256);
    expect(result.localFilePath).toBe(join(baseDir, jobId, `${fileId}.pdf`));
    expect(existsSync(result.localFilePath)).toBe(true);
    expect(readFileSync(result.localFilePath).equals(pdfBytes)).toBe(true);
  });

  it('rejects document when SHA-256 does not match expected cloud digest', async () => {
    const baseDir = createTempDir();
    const pdfBytes = Buffer.from('%PDF-1.7\ntampered\n', 'utf8');
    const wrongHash = '0'.repeat(64);

    const fakeFetch: typeof fetch = async () => new Response(pdfBytes, { status: 200 });

    await expect(
      downloadAndVerifyDocument({
        downloadUrl: 'https://storage.local/signed/doc',
        baseDownloadDir: baseDir,
        jobId: randomUUID(),
        fileId: randomUUID(),
        originalFilename: 'notes.pdf',
        expectedSha256: wrongHash,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(DocumentIntegrityError);
  });

  it('rejects spoofed files whose binary header does not match extension', async () => {
    const baseDir = createTempDir();
    const exeBytes = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    const sha256 = createHash('sha256').update(exeBytes).digest('hex');

    const fakeFetch: typeof fetch = async () => new Response(exeBytes, { status: 200 });

    await expect(
      downloadAndVerifyDocument({
        downloadUrl: 'https://storage.local/signed/doc',
        baseDownloadDir: baseDir,
        jobId: randomUUID(),
        fileId: randomUUID(),
        originalFilename: 'invoice.pdf',
        expectedSha256: sha256,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/Signature verification failed/);
  });
});
