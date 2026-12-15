export const DEFAULT_MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const SUPPORTED_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'doc', 'docx'] as const;
export type SupportedExtension = (typeof SUPPORTED_EXTENSIONS)[number];

export interface FileSignatureSpec {
  extension: SupportedExtension;
  mimeTypes: readonly string[];
  magicBytes: readonly number[];
}

const FILE_SIGNATURES: readonly FileSignatureSpec[] = [
  {
    extension: 'pdf',
    mimeTypes: ['application/pdf'],
    magicBytes: [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  },
  {
    extension: 'jpg',
    mimeTypes: ['image/jpeg'],
    magicBytes: [0xff, 0xd8, 0xff],
  },
  {
    extension: 'jpeg',
    mimeTypes: ['image/jpeg'],
    magicBytes: [0xff, 0xd8, 0xff],
  },
  {
    extension: 'png',
    mimeTypes: ['image/png'],
    magicBytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  },
  {
    extension: 'doc',
    mimeTypes: ['application/msword'],
    magicBytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], // OLE2 compound file
  },
  {
    extension: 'docx',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    magicBytes: [0x50, 0x4b, 0x03, 0x04], // ZIP archive header
  },
];

export interface FileSignatureValidationResult {
  valid: boolean;
  reason?: string;
}

export function validateFileSignature(
  headerBytes: Uint8Array,
  filename: string,
): FileSignatureValidationResult {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex === -1 || dotIndex === filename.length - 1) {
    return { valid: false, reason: 'Filename is missing a file extension.' };
  }

  const ext = filename.slice(dotIndex + 1).toLowerCase();
  const spec = FILE_SIGNATURES.find((candidate) => candidate.extension === ext);
  if (!spec) {
    return { valid: false, reason: `Unsupported file extension ".${ext}".` };
  }

  if (headerBytes.length < spec.magicBytes.length) {
    return { valid: false, reason: 'File is too small to match expected binary signature.' };
  }

  for (let i = 0; i < spec.magicBytes.length; i += 1) {
    if (headerBytes[i] !== spec.magicBytes[i]) {
      return {
        valid: false,
        reason: `File signature does not match declared ".${ext}" format.`,
      };
    }
  }

  return { valid: true };
}
