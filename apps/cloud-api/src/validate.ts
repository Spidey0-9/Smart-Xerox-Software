import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  jobStatusSchema,
  printConfigInputSchema,
  SUPPORTED_EXTENSIONS,
  validateFileSignature,
  type SupportedExtension,
} from '@smart-xerox/validation';
import { badRequest } from './errors.js';

/** Wraps async handlers so rejected promises reach the error middleware. */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw badRequest('Request validation failed.', result.error.flatten());
  }
  return result.data;
}

// Reused schemas from @smart-xerox/validation (single source of truth).
export { jobStatusSchema, printConfigInputSchema };

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase letters, digits and hyphens.');

export function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug.length >= 2 ? slug : 'shop';
}

export const shopCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: slugSchema.optional(),
    config: z.record(z.unknown()).optional(),
  })
  .strict();

export const shopUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    config: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one field is required.' });

export const shopConfigPatchSchema = z
  .object({
    config: z.record(z.unknown()),
  })
  .strict();

export const shopAdminCreateSchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(8).max(200),
  })
  .strict();

export const subscriptionUpsertSchema = z
  .object({
    status: z.enum(['trial', 'active', 'past_due', 'suspended', 'cancelled', 'expired']),
    currentPeriodStart: z.string().datetime().nullable().optional(),
    currentPeriodEnd: z.string().datetime().nullable().optional(),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().email(),
    password: z.string().min(1).max(200),
  })
  .strict();

export const deviceCreateSchema = z
  .object({
    deviceName: z.string().trim().min(1).max(120),
  })
  .strict();

export const rejectJobSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const failJobSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    printerName: z.string().trim().min(1).max(255).optional(),
    attemptId: z.string().uuid().optional(),
  })
  .strict();

export const startPrintingSchema = z
  .object({
    printerName: z.string().trim().min(1).max(255),
    spoolerJobId: z.string().trim().max(255).nullable().optional(),
  })
  .strict();

export const completeJobSchema = z
  .object({
    attemptId: z.string().uuid().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const ackJobSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Upload file validation (magic bytes via @smart-xerox/validation + MIME)
// ---------------------------------------------------------------------------

/** Extension -> accepted MIME types. Mirrors FILE_SIGNATURES in
 *  @smart-xerox/validation (that table is not exported); signature bytes
 *  remain the authoritative check via validateFileSignature. */
export const MIME_BY_EXTENSION: Readonly<Record<SupportedExtension, readonly string[]>> = {
  pdf: ['application/pdf'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
};

export interface UploadCandidate {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export function validateUploadFile(
  file: UploadCandidate,
  maxSizeBytes: number,
): { extension: SupportedExtension; mimeType: string } {
  if (file.size <= 0) {
    throw badRequest(`File "${file.originalname}" is empty.`);
  }
  if (file.size > maxSizeBytes) {
    throw badRequest(
      `File "${file.originalname}" exceeds the maximum size of ${Math.round(maxSizeBytes / (1024 * 1024))} MB.`,
    );
  }
  const dotIndex = file.originalname.lastIndexOf('.');
  const ext = dotIndex >= 0 ? file.originalname.slice(dotIndex + 1).toLowerCase() : '';
  if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
    throw badRequest(`Unsupported file type "${file.originalname}". Allowed: ${SUPPORTED_EXTENSIONS.join(', ')}.`);
  }
  const extension = ext as SupportedExtension;
  const allowedMime = MIME_BY_EXTENSION[extension];
  // Multer's mimetype is client-declared; it must agree with the extension,
  // and the binary signature below is authoritative regardless.
  if (!allowedMime.includes(file.mimetype)) {
    throw badRequest(
      `File "${file.originalname}" declares MIME type "${file.mimetype}", which does not match ".${extension}".`,
    );
  }
  const header = file.buffer.subarray(0, 16);
  const signature = validateFileSignature(header, file.originalname);
  if (!signature.valid) {
    throw badRequest(`File "${file.originalname}" failed validation: ${signature.reason ?? 'invalid signature.'}`);
  }
  return { extension, mimeType: allowedMime[0] as string };
}

export function sanitizeFilenameForStorage(filename: string): string {
  const base = filename.replace(/[/\\]+/g, '_').replace(/[^\w.\-]+/g, '_');
  return base.length > 0 ? base.slice(0, 180) : 'file';
}
