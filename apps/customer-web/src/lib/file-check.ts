import {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  MAX_FILES_PER_SUBMISSION,
  SUPPORTED_EXTENSIONS,
  validateFileSignature,
} from '@smart-xerox/validation';

export interface ValidatedCustomerFile {
  id: string;
  file: File;
  extension: string;
}

export interface FileCheckError {
  filename: string;
  reason: string;
}

export function extractExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1 || dot === filename.length - 1) return '';
  return filename.slice(dot + 1).toLowerCase();
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function validateSelectedFiles(
  incoming: File[],
  existingCount: number,
  options?: { maxFileSizeBytes?: number; maxFiles?: number },
): Promise<{ accepted: ValidatedCustomerFile[]; errors: FileCheckError[] }> {
  const maxFileSizeBytes = options?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
  const maxFiles = options?.maxFiles ?? MAX_FILES_PER_SUBMISSION;

  const accepted: ValidatedCustomerFile[] = [];
  const errors: FileCheckError[] = [];

  for (const file of incoming) {
    if (existingCount + accepted.length >= maxFiles) {
      errors.push({
        filename: file.name,
        reason: `Maximum of ${maxFiles} files per submission reached.`,
      });
      continue;
    }

    if (file.size === 0) {
      errors.push({ filename: file.name, reason: 'File is empty (0 bytes).' });
      continue;
    }

    if (file.size > maxFileSizeBytes) {
      errors.push({
        filename: file.name,
        reason: `File exceeds the ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB size limit.`,
      });
      continue;
    }

    const extension = extractExtension(file.name);
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(extension)) {
      errors.push({
        filename: file.name,
        reason: `Unsupported file type. Allowed: ${SUPPORTED_EXTENSIONS.join(', ').toUpperCase()}.`,
      });
      continue;
    }

    try {
      const slice = file.slice(0, 16);
      const buffer = await slice.arrayBuffer();
      const sigResult = validateFileSignature(new Uint8Array(buffer), file.name);
      if (!sigResult.valid) {
        errors.push({
          filename: file.name,
          reason: sigResult.reason ?? 'File content does not match its file extension.',
        });
        continue;
      }
    } catch {
      errors.push({
        filename: file.name,
        reason: 'Could not read file header for validation.',
      });
      continue;
    }

    accepted.push({
      id: `${file.name}:${file.size}:${file.lastModified}:${Math.random().toString(36).slice(2, 8)}`,
      file,
      extension,
    });
  }

  return { accepted, errors };
}
