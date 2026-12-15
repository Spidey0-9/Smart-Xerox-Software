import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  SUPPORTED_EXTENSIONS,
  validateFileSignature,
} from '@smart-xerox/validation';
import { detectDocumentPageCount } from './document-metadata.js';

export class DocumentIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentIntegrityError';
  }
}

export interface DownloadAndVerifyInput {
  downloadUrl: string;
  baseDownloadDir: string;
  jobId: string;
  fileId: string;
  originalFilename: string;
  mimeType?: string;
  expectedSha256: string | null;
  maxFileSizeBytes?: number;
  fetchImpl?: typeof fetch;
}

export interface VerifiedLocalDocument {
  localFilePath: string;
  sha256Hash: string;
  fileSizeBytes: number;
  pageCount: number | null;
}

function safeUuidSegment(value: string, label: string): string {
  if (!/^[0-9a-fA-F-]{8,64}$/.test(value)) {
    throw new DocumentIntegrityError(`Unsafe ${label} path segment.`);
  }
  return value;
}

function safeWhitelistedExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1 || dot === filename.length - 1) {
    throw new DocumentIntegrityError(`File "${filename}" is missing a valid extension.`);
  }
  const ext = filename.slice(dot + 1).toLowerCase();
  if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new DocumentIntegrityError(`File extension ".${ext}" is not permitted.`);
  }
  return ext;
}

/**
 * Downloads an untrusted customer document from a short-lived signed URL into a
 * protected per-job directory, verifies its SHA-256 hash and binary file signature,
 * and writes it atomically without ever executing it or trusting raw customer filenames
 * in filesystem path construction.
 */
export async function downloadAndVerifyDocument(
  input: DownloadAndVerifyInput,
): Promise<VerifiedLocalDocument> {
  const fetchFn = input.fetchImpl ?? fetch;
  const maxBytes = input.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;

  const safeJobDir = safeUuidSegment(input.jobId, 'jobId');
  const safeFileId = safeUuidSegment(input.fileId, 'fileId');
  const ext = safeWhitelistedExtension(input.originalFilename);

  const response = await fetchFn(input.downloadUrl, { method: 'GET' });
  if (!response.ok) {
    throw new DocumentIntegrityError(
      `Failed to download document "${input.originalFilename}" (HTTP ${response.status}).`,
    );
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new DocumentIntegrityError(
        `Document "${input.originalFilename}" exceeds max size limit (${maxBytes} bytes).`,
      );
    }
  }

  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);

  if (bytes.length === 0) {
    throw new DocumentIntegrityError(`Document "${input.originalFilename}" is empty (0 bytes).`);
  }
  if (bytes.length > maxBytes) {
    throw new DocumentIntegrityError(
      `Document "${input.originalFilename}" exceeds max size limit (${maxBytes} bytes).`,
    );
  }

  // 1. Verify binary file signature locally (defense-in-depth on desktop)
  const signatureCheck = validateFileSignature(bytes, input.originalFilename);
  if (!signatureCheck.valid) {
    throw new DocumentIntegrityError(
      `Signature verification failed for "${input.originalFilename}": ${signatureCheck.reason ?? 'invalid header'}`,
    );
  }

  // 2. Verify SHA-256 hash matches cloud-computed digest
  const actualSha256 = createHash('sha256').update(bytes).digest('hex');
  if (input.expectedSha256 && actualSha256 !== input.expectedSha256.toLowerCase()) {
    throw new DocumentIntegrityError(
      `SHA-256 mismatch for "${input.originalFilename}": expected ${input.expectedSha256}, got ${actualSha256}.`,
    );
  }

  // 3. Persist atomically inside protected baseDownloadDir/<jobId>/<fileId>.<ext>
  const resolvedBase = resolve(input.baseDownloadDir);
  const jobFolder = resolve(resolvedBase, safeJobDir);
  if (!jobFolder.startsWith(resolvedBase)) {
    throw new DocumentIntegrityError('Resolved local storage directory escaped base folder.');
  }

  mkdirSync(jobFolder, { recursive: true });
  const finalPath = join(jobFolder, `${safeFileId}.${ext}`);
  const tempPath = `${finalPath}.part`;

  try {
    writeFileSync(tempPath, bytes);
    renameSync(tempPath, finalPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }

  const pageCount = await detectDocumentPageCount(
    bytes,
    input.mimeType ?? response.headers.get('content-type') ?? '',
    input.originalFilename,
  );

  return {
    localFilePath: finalPath,
    sha256Hash: actualSha256,
    fileSizeBytes: bytes.length,
    pageCount,
  };
}
