import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { JobFilePreviewPayload, PreviewFileKind, UUID } from '@smart-xerox/shared-types';
import { DEFAULT_MAX_FILE_SIZE_BYTES, validateFileSignature } from '@smart-xerox/validation';
import type { JobRepository } from '../database/index.js';
import { detectDocumentPageCount } from './document-metadata.js';

function resolvePreviewKind(mimeType: string, filename: string): PreviewFileKind {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = filename.toLowerCase();

  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  if (
    lowerMime === 'image/jpeg' ||
    lowerMime === 'image/png' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.png')
  ) {
    return 'image';
  }
  return 'unsupported';
}

/**
 * Loads a locally stored, verified customer document from SQLite metadata for safe
 * read-only preview inside the sandboxed renderer. Never executes files or allows
 * arbitrary renderer filesystem reads.
 */
export async function loadJobFilePreview(
  jobRepository: JobRepository,
  jobId: UUID,
  fileId: UUID,
  downloadDirectory?: string,
): Promise<JobFilePreviewPayload> {
  const job = jobRepository.getJobById(jobId);
  if (!job) {
    throw new Error('Job not found in local database.');
  }

  const file = job.files.find((item) => item.id === fileId);
  if (!file) {
    throw new Error('Document not found in this job.');
  }

  const kind = resolvePreviewKind(file.mimeType, file.originalFilename);

  if (!file.localFilePath || !existsSync(file.localFilePath)) {
    throw new Error(
      `Local file for "${file.originalFilename}" is missing on disk. Sync from cloud to re-download.`,
    );
  }

  // Containment: only ever read inside the configured download directory.
  const resolvedPath = resolve(file.localFilePath);
  if (downloadDirectory) {
    const resolvedBase = resolve(downloadDirectory);
    if (resolvedPath !== resolvedBase && !resolvedPath.startsWith(resolvedBase + sep)) {
      throw new Error(
        `Blocked preview for "${file.originalFilename}": stored path is outside the download directory.`,
      );
    }
  }
  if (statSync(resolvedPath).size > DEFAULT_MAX_FILE_SIZE_BYTES) {
    throw new Error(`Blocked preview for "${file.originalFilename}": file exceeds preview size limit.`);
  }

  const bytes = readFileSync(resolvedPath);
  const sigCheck = validateFileSignature(bytes, file.originalFilename);
  if (!sigCheck.valid) {
    throw new Error(
      `Blocked preview for "${file.originalFilename}": ${sigCheck.reason ?? 'invalid binary signature'}.`,
    );
  }

  let pageCount = file.pageCount;
  if (pageCount === null) {
    const detected = await detectDocumentPageCount(bytes, file.mimeType, file.originalFilename);
    if (detected !== null) {
      pageCount = detected;
      jobRepository.updateFilePageCount(file.id, detected);
    }
  }

  return {
    fileId: file.id,
    jobId: job.id,
    originalFilename: file.originalFilename,
    mimeType: file.mimeType,
    fileSizeBytes: bytes.length,
    pageCount,
    kind,
    base64Data: kind === 'unsupported' ? null : bytes.toString('base64'),
  };
}
