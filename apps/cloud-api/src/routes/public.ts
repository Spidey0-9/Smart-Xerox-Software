import { createHash, randomUUID } from 'node:crypto';
import {
  assertAuthorized,
  issueAnonymousUploadToken,
  principalFromAnonymousUploadToken,
} from '@smart-xerox/authz';
import { printConfigInputSchema } from '@smart-xerox/validation';
import express, { type Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { anonymousAuditPayload } from '../audit.js';
import type { CloudApiConfig } from '../config.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { presentJob, presentPublicShop } from '../presenters.js';
import type { CloudRepository, ShopRecord } from '../repository.js';
import type { StorageService } from '../storage.js';
import {
  asyncHandler,
  sanitizeFilenameForStorage,
  validateUploadFile,
} from '../validate.js';

export interface PublicRoutesDeps {
  config: CloudApiConfig;
  repo: CloudRepository;
  storage: StorageService;
  onSubmissionCreated?: (shopId: string, jobId: string) => void;
}

const BLOCKING_SUBSCRIPTION_STATUSES = new Set(['suspended', 'cancelled', 'expired']);

async function resolveShopBySlug(repo: CloudRepository, slug: string): Promise<ShopRecord> {
  const shop = await repo.getShopBySlug(slug);
  if (!shop) throw notFound('Shop');
  return shop;
}

async function assertShopAcceptingSubmissions(
  repo: CloudRepository,
  shop: ShopRecord,
): Promise<void> {
  if (shop.status !== 'active') {
    throw new HttpError(403, 'SHOP_NOT_ACTIVE', 'This shop is not currently accepting submissions.');
  }
  const subscription = await repo.getSubscriptionByShopId(shop.id);
  if (subscription && BLOCKING_SUBSCRIPTION_STATUSES.has(subscription.status)) {
    throw new HttpError(403, 'SHOP_SUBSCRIPTION_INACTIVE', 'This shop subscription does not allow submissions.');
  }
}

function readAnonymousToken(req: express.Request): string {
  const headerToken = req.header('x-anonymous-upload-token');
  if (headerToken) return headerToken;
  const auth = /^Bearer\s+(.+)$/i.exec((req.header('authorization') ?? '').trim());
  if (auth?.[1]) return auth[1];
  throw badRequest('An anonymous upload token is required (X-Anonymous-Upload-Token header).');
}

function generateJobReference(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `SX-${datePart}-${randomPart}`;
}

const submissionFieldsSchema = z.object({
  customerName: z.string().trim().max(120).optional(),
  customerPhone: z.string().trim().max(40).optional(),
});

export function createPublicRouter(deps: PublicRoutesDeps): Router {
  const { config, repo, storage } = deps;
  const router = express.Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: config.maxFilesPerSubmission,
      fileSize: config.maxUploadFileSizeBytes,
    },
  });

  // Public shop resolution (used by the QR landing page).
  router.get(
    '/shops/:shopSlug',
    asyncHandler(async (req, res) => {
      const shop = await resolveShopBySlug(repo, req.params['shopSlug'] as string);
      if (shop.status !== 'active') throw notFound('Shop');
      res.json({ shop: presentPublicShop(shop) });
    }),
  );

  // Issue a short-lived upload token for an active shop. The token is
  // bound to exactly one shop and expires within the authz hard cap.
  router.post(
    '/shops/:shopSlug/upload-token',
    asyncHandler(async (req, res) => {
      const shop = await resolveShopBySlug(repo, req.params['shopSlug'] as string);
      await assertShopAcceptingSubmissions(repo, shop);
      const token = issueAnonymousUploadToken(config.anonymousUploadTokenSecret, {
        shopId: shop.id,
        ttlSeconds: config.anonymousUploadTokenTtlSeconds,
      });
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1] as string, 'base64url').toString('utf8'),
      ) as { exp: number };
      res.status(201).json({
        uploadToken: token,
        tokenType: 'anonymous-upload',
        expiresAtSeconds: payload.exp,
      });
    }),
  );

  // Anonymous multi-file submission. No customer account or login.
  router.post(
    '/shops/:shopSlug/submissions',
    upload.array('files', config.maxFilesPerSubmission),
    asyncHandler(async (req, res) => {
      const shop = await resolveShopBySlug(repo, req.params['shopSlug'] as string);
      const rawToken = readAnonymousToken(req);
      const principal = principalFromAnonymousUploadToken(rawToken, config.anonymousUploadTokenSecret, {
        expectedShopId: shop.id,
      });
      assertAuthorized(principal, 'anonymous-upload.create', { shopId: shop.id });
      await assertShopAcceptingSubmissions(repo, shop);

      const idempotencyKey = req.header('idempotency-key')?.trim() || null;
      if (idempotencyKey && idempotencyKey.length > 200) {
        throw badRequest('Idempotency-Key is too long.');
      }
      if (idempotencyKey) {
        const existing = await repo.findJobByIdempotency(shop.id, idempotencyKey);
        if (existing) {
          const statusToken = issueAnonymousUploadToken(config.anonymousUploadTokenSecret, {
            shopId: shop.id,
            submissionId: existing.id,
            ttlSeconds: config.anonymousUploadTokenTtlSeconds,
          });
          res.status(200).json({
            submission: presentJob(existing),
            submissionId: existing.id,
            jobReference: existing.jobReference,
            status: existing.status,
            statusToken,
            replayed: true,
          });
          return;
        }
      }

      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        throw badRequest('At least one file is required (field name "files").');
      }

      const fields = submissionFieldsSchema.safeParse({
        customerName: req.body?.['customerName'],
        customerPhone: req.body?.['customerPhone'],
      });
      if (!fields.success) {
        throw badRequest('Submission fields are invalid.', fields.error.flatten());
      }

      let printSettings: {
        copies: number;
        pageRange: string;
        colorMode: 'bw' | 'color';
        duplexMode: 'single' | 'double';
        paperSize: 'A4' | 'A3' | 'Letter' | 'Legal';
        targetPrinterName: string | null;
      } = {
        copies: 1,
        pageRange: 'all',
        colorMode: 'bw',
        duplexMode: 'single',
        paperSize: 'A4',
        targetPrinterName: null,
      };
      const rawSettings = req.body?.['printSettings'];
      if (typeof rawSettings === 'string' && rawSettings.trim().length > 0) {
        let parsedSettings: unknown;
        try {
          parsedSettings = JSON.parse(rawSettings);
        } catch {
          throw badRequest('printSettings must be valid JSON.');
        }
        const parsed = printConfigInputSchema.safeParse(parsedSettings);
        if (!parsed.success) {
          throw badRequest('printSettings are invalid.', parsed.error.flatten());
        }
        printSettings = parsed.data;
      }

      // Validate every file (size, extension, MIME, binary signature)
      // before anything is persisted.
      const validated = files.map((file) => {
        const { mimeType } = validateUploadFile(
          { originalname: file.originalname, mimetype: file.mimetype, size: file.size, buffer: file.buffer },
          config.maxUploadFileSizeBytes,
        );
        return { file, mimeType, sha256: createHash('sha256').update(file.buffer).digest('hex') };
      });

      const jobId = randomUUID();
      let jobReference = generateJobReference();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const clash = await repo.findJobByReference(jobReference);
        if (!clash) break;
        jobReference = generateJobReference();
        if (attempt === 4) throw new Error('Failed to allocate a unique job reference.');
      }
      const now = new Date().toISOString();

      const fileRecords = validated.map(({ file, mimeType, sha256 }) => {
        const fileId = randomUUID();
        return {
          record: {
            id: fileId,
            jobId,
            shopId: shop.id,
            originalFilename: file.originalname,
            mimeType,
            fileSizeBytes: file.size,
            pageCount: null,
            sha256Hash: sha256,
            storageObjectPath: `${shop.id}/${jobId}/${fileId}/${sanitizeFilenameForStorage(file.originalname)}`,
            createdAt: now,
          },
          buffer: file.buffer,
          contentType: mimeType,
        };
      });

      // Store objects first (private bucket), then metadata in one atomic
      // DB operation; compensate by deleting objects if the DB write fails.
      const uploadedPaths: string[] = [];
      try {
        for (const item of fileRecords) {
          await storage.upload({
            path: item.record.storageObjectPath,
            body: item.buffer,
            contentType: item.contentType,
          });
          uploadedPaths.push(item.record.storageObjectPath);
        }
      } catch (error) {
        await storage.delete(uploadedPaths).catch(() => undefined);
        throw error;
      }

      let created: { jobId: string; replayed: boolean };
      try {
        created = await repo.createSubmissionAtomic({
          job: {
            id: jobId,
            shopId: shop.id,
            jobReference,
            customerName: fields.data.customerName || null,
            customerPhone: fields.data.customerPhone || null,
            status: 'pending_review',
            rejectionReason: null,
            idempotencyKey,
            version: 1,
            createdAt: now,
            updatedAt: now,
          },
          files: fileRecords.map((item) => item.record),
          settings: {
            jobId,
            shopId: shop.id,
            copies: printSettings.copies,
            pageRange: printSettings.pageRange,
            colorMode: printSettings.colorMode,
            duplexMode: printSettings.duplexMode,
            paperSize: printSettings.paperSize,
            targetPrinterName: printSettings.targetPrinterName,
          },
          events: [
            {
              jobId,
              shopId: shop.id,
              fromStatus: null,
              toStatus: 'uploaded',
              actor: 'anonymous',
              note: 'Submission received.',
              idempotencyKey: null,
            },
            {
              jobId,
              shopId: shop.id,
              fromStatus: 'uploaded',
              toStatus: 'pending_review',
              actor: 'anonymous',
              note: 'Awaiting shop review.',
              idempotencyKey: null,
            },
          ],
          audit: anonymousAuditPayload(shop.id, 'anonymous-upload.create', jobId, {
            tokenId: principal.tokenId,
            fileCount: files.length,
            idempotencyKey,
            replayed: false,
          }),
        });
      } catch (error) {
        await storage.delete(uploadedPaths).catch(() => undefined);
        throw error;
      }

      if (created.replayed) {
        // Lost an idempotency race: clean up our objects, return the winner.
        await storage.delete(uploadedPaths).catch(() => undefined);
        const existing = await repo.getJobById(created.jobId);
        if (existing) {
          const statusToken = issueAnonymousUploadToken(config.anonymousUploadTokenSecret, {
            shopId: shop.id,
            submissionId: existing.id,
            ttlSeconds: config.anonymousUploadTokenTtlSeconds,
          });
          res.status(200).json({
            submission: presentJob(existing),
            submissionId: existing.id,
            jobReference: existing.jobReference,
            status: existing.status,
            statusToken,
            replayed: true,
          });
          return;
        }
      }

      const job = await repo.getJobById(jobId);
      const statusToken = issueAnonymousUploadToken(config.anonymousUploadTokenSecret, {
        shopId: shop.id,
        submissionId: jobId,
        ttlSeconds: config.anonymousUploadTokenTtlSeconds,
      });
      deps.onSubmissionCreated?.(shop.id, jobId);
      res.status(201).json({
        submission: job ? presentJob(job) : null,
        submissionId: jobId,
        jobReference,
        status: 'pending_review',
        statusToken,
        replayed: false,
      });
    }),
  );

  // Anonymous status read, bound to the token's submission.
  router.get(
    '/submissions/:submissionId/status',
    asyncHandler(async (req, res) => {
      const submissionId = req.params['submissionId'] as string;
      const job = await repo.getJobById(submissionId);
      if (!job) throw notFound('Submission');
      const rawToken = readAnonymousToken(req);
      const principal = principalFromAnonymousUploadToken(rawToken, config.anonymousUploadTokenSecret, {
        expectedShopId: job.shopId,
        expectedSubmissionId: job.id,
      });
      assertAuthorized(principal, 'anonymous-submission.read-status', {
        shopId: job.shopId,
        submissionId: job.id,
      });
      res.json({
        submissionId: job.id,
        jobReference: job.jobReference,
        status: job.status,
        rejectionReason: job.status === 'rejected' ? job.rejectionReason : undefined,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      });
    }),
  );

  return router;
}
