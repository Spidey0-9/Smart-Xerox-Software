import { z } from 'zod';

export const MAX_FILES_PER_SUBMISSION = 20;

export const qrSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{3,63}$/,
    'QR slug must be 4-64 lowercase alphanumeric characters or hyphens.',
  );

export const sha256HexSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-f0-9]{64}$/, 'Must be a valid 64-character lowercase SHA-256 hex digest.');

export const createShopInputSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    qrSlug: qrSlugSchema.optional(),
    fileRetentionHours: z.number().int().min(1).max(720).optional(),
  })
  .strict();

export const createShopAdminInputSchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(12).max(128),
    role: z.literal('ADMIN').optional(),
  })
  .strict();

export const loginInputSchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();

export const customerSubmissionFieldsSchema = z.object({
  customerName: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  customerPhone: z
    .string()
    .trim()
    .max(30)
    .regex(/^$|^[+0-9()\-\s]{6,30}$/, 'Phone number contains unsupported characters.')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  idempotencyKey: z
    .string()
    .trim()
    .min(8)
    .max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/)
    .optional(),
});

export const registerDesktopDeviceInputSchema = z
  .object({
    deviceName: z.string().trim().min(1).max(120),
    platform: z.string().trim().min(1).max(60),
    appVersion: z.string().trim().min(1).max(40),
  })
  .strict();

export const desktopCloudConnectInputSchema = z
  .object({
    cloudApiUrl: z
      .string()
      .trim()
      .url('Cloud API URL must be a valid http:// or https:// URL.')
      .refine((v) => /^https?:\/\//.test(v), 'Cloud API URL must use http:// or https://.'),
    email: z.string().trim().email('Enter a valid shop admin email address.'),
    password: z.string().min(1, 'Password is required.').max(128),
    deviceName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type CreateShopInput = z.infer<typeof createShopInputSchema>;
export type CreateShopAdminInput = z.infer<typeof createShopAdminInputSchema>;
export type LoginInput = z.infer<typeof loginInputSchema>;
export type CustomerSubmissionFields = z.infer<typeof customerSubmissionFieldsSchema>;
export type RegisterDesktopDeviceInput = z.infer<typeof registerDesktopDeviceInputSchema>;
export type DesktopCloudConnectInputValidated = z.infer<typeof desktopCloudConnectInputSchema>;
