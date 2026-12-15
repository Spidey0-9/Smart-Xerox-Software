import { z } from 'zod';
import { JOB_STATUSES } from '@smart-xerox/shared-types';

export const uuidSchema = z.string().uuid();

export const jobStatusSchema = z.enum(JOB_STATUSES);

export const colorModeSchema = z.enum(['bw', 'color']);
export const duplexModeSchema = z.enum(['single', 'double']);
export const paperSizeSchema = z.enum(['A4', 'A3', 'Letter', 'Legal']);

export const printConfigInputSchema = z.object({
  copies: z.number().int().min(1).max(999),
  pageRange: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^(all|\d+(-\d+)?(,\s*\d+(-\d+)?)*)$/i, 'Invalid page range format (e.g. "all" or "1-3, 5")'),
  colorMode: colorModeSchema,
  duplexMode: duplexModeSchema,
  paperSize: paperSizeSchema,
  targetPrinterName: z.string().trim().min(1).max(255).nullable(),
});

export const listJobsQuerySchema = z
  .object({
    statuses: z.array(jobStatusSchema).min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .optional();

export const updateSettingsInputSchema = z
  .object({
    shopName: z.string().trim().min(1).max(120).optional(),
    shopId: z.string().trim().max(120).optional(),
    defaultPrinterName: z.string().trim().max(255).optional(),
    downloadDirectory: z.string().trim().min(1).max(500).optional(),
    fileRetentionHours: z.number().int().min(1).max(720).optional(),
    cloudApiUrl: z
      .string()
      .trim()
      .refine((value) => value === '' || /^https?:\/\/.+/.test(value), {
        message: 'Cloud API URL must be empty or start with http:// or https://',
      })
      .optional(),
  })
  .strict();

export const filePreviewRequestSchema = z
  .object({
    jobId: uuidSchema,
    fileId: uuidSchema,
  })
  .strict();

export const approveJobInputSchema = z
  .object({
    jobId: uuidSchema,
    printConfig: printConfigInputSchema,
    idempotencyKey: z.string().trim().min(4).max(200).optional(),
  })
  .strict();

export const rejectJobInputSchema = z
  .object({
    jobId: uuidSchema,
    reason: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().trim().min(4).max(200).optional(),
  })
  .strict();

export type PrintConfigInput = z.infer<typeof printConfigInputSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>;
export type ApproveJobInputValidated = z.infer<typeof approveJobInputSchema>;
export type RejectJobInputValidated = z.infer<typeof rejectJobInputSchema>;
