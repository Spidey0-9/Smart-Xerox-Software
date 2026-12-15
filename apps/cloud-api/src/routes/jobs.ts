import { assertAuthorized, effectiveShopFilter } from '@smart-xerox/authz';
import { jobStatusSchema, printConfigInputSchema } from '@smart-xerox/validation';
import express, { type Router } from 'express';
import { recordAdminAudit } from '../audit.js';
import type { CloudApiConfig } from '../config.js';
import { badRequest, notFound } from '../errors.js';
import type { JobService } from '../job-service.js';
import {
  presentAttempt,
  presentJob,
  presentJobEvent,
  presentJobFile,
  presentPrintSettings,
} from '../presenters.js';
import type { CloudRepository } from '../repository.js';
import type { StorageService } from '../storage.js';
import {
  asyncHandler,
  completeJobSchema,
  failJobSchema,
  parseBody,
  rejectJobSchema,
  startPrintingSchema,
} from '../validate.js';

export interface JobsRoutesDeps {
  config: CloudApiConfig;
  repo: CloudRepository;
  storage: StorageService;
  jobService: JobService;
}

function idempotencyKeyOf(req: express.Request): string | null {
  return req.header('idempotency-key')?.trim() || null;
}

function requiredIdempotencyKey(req: express.Request): string {
  const key = idempotencyKeyOf(req);
  if (!key) {
    throw badRequest('Idempotency-Key header is required for this operation.');
  }
  if (key.length > 200) throw badRequest('Idempotency-Key is too long.');
  return key;
}

function principalOf(req: express.Request) {
  if (!req.principal) throw notFound('Route');
  return req.principal;
}

export function createJobsRouter(deps: JobsRoutesDeps): Router {
  const { config, repo, storage, jobService } = deps;
  const router = express.Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      assertAuthorized(principal, 'submission.read');
      const requestedShop = typeof req.query['shopId'] === 'string' ? (req.query['shopId'] as string) : undefined;
      const shopFilter = effectiveShopFilter(principal, requestedShop);
      let statuses: Parameters<typeof jobStatusSchema.parse>[] = [];
      const rawStatuses = req.query['status'];
      if (typeof rawStatuses === 'string' && rawStatuses.length > 0) {
        const list = rawStatuses.split(',').map((value) => value.trim()).filter(Boolean);
        for (const value of list) {
          const parsed = jobStatusSchema.safeParse(value);
          if (!parsed.success) throw badRequest(`Invalid job status "${value}".`);
          statuses.push(parsed.data as never);
        }
      }
      const limitRaw = Number.parseInt(String(req.query['limit'] ?? '50'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;
      const jobs = await repo.listJobs({
        shopId: shopFilter,
        statuses: (statuses as unknown as string[]).length > 0 ? (statuses as unknown as never[]) : undefined,
        limit,
      });
      res.json({ jobs: jobs.map(presentJob) });
    }),
  );

  router.get(
    '/:jobId',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const jobId = req.params['jobId'] as string;
      const job = await jobService.loadJobForPrincipal(principal, jobId);
      assertAuthorized(principal, 'submission.read', { shopId: job.shopId, submissionId: job.id });
      const [files, settings, attempts, events] = await Promise.all([
        repo.listJobFiles(job.id),
        repo.getPrintSettings(job.id),
        repo.listPrintAttempts(job.id),
        repo.listJobEvents(job.id),
      ]);
      res.json({
        job: presentJob(job),
        files: files.map(presentJobFile),
        printSettings: presentPrintSettings(settings),
        printAttempts: attempts.map(presentAttempt),
        statusEvents: events.map(presentJobEvent),
      });
    }),
  );

  router.post(
    '/:jobId/approve',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const result = await jobService.approve(principal, req.params['jobId'] as string, idempotencyKeyOf(req));
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/:jobId/reject',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const body = parseBody(rejectJobSchema, req.body ?? {});
      const result = await jobService.reject(principal, req.params['jobId'] as string, body.reason, idempotencyKeyOf(req));
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/:jobId/queue',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const result = await jobService.queue(principal, req.params['jobId'] as string, idempotencyKeyOf(req));
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/:jobId/printing',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const body = parseBody(startPrintingSchema, req.body ?? {});
      const result = await jobService.startPrinting({
        principal,
        jobId: req.params['jobId'] as string,
        printerName: body.printerName,
        idempotencyKey: requiredIdempotencyKey(req),
        spoolerJobId: body.spoolerJobId ?? null,
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/:jobId/complete',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const body = parseBody(completeJobSchema, req.body ?? {});
      const result = await jobService.complete({
        principal,
        jobId: req.params['jobId'] as string,
        attemptId: body.attemptId ?? null,
        note: body.note ?? null,
        idempotencyKey: idempotencyKeyOf(req),
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/:jobId/fail',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const body = parseBody(failJobSchema, req.body ?? {});
      const result = await jobService.fail({
        principal,
        jobId: req.params['jobId'] as string,
        reason: body.reason,
        attemptId: body.attemptId ?? null,
        idempotencyKey: idempotencyKeyOf(req),
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.put(
    '/:jobId/print-settings',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const jobId = req.params['jobId'] as string;
      const job = await jobService.loadJobForPrincipal(principal, jobId);
      assertAuthorized(principal, 'print-config.update', { shopId: job.shopId, submissionId: job.id });
      jobService.assertSettingsEditable(job);
      const body = parseBody(printConfigInputSchema, req.body ?? {});
      const saved = await repo.upsertPrintSettings({
        jobId: job.id,
        shopId: job.shopId,
        copies: body.copies,
        pageRange: body.pageRange,
        colorMode: body.colorMode,
        duplexMode: body.duplexMode,
        paperSize: body.paperSize,
        targetPrinterName: body.targetPrinterName,
        updatedAt: new Date().toISOString(),
      });
      await recordAdminAudit(repo, principal, 'print-config.update', {
        targetType: 'print_job',
        targetId: job.id,
        shopId: job.shopId,
      }, { copies: body.copies, colorMode: body.colorMode });
      res.json({ printSettings: presentPrintSettings(saved) });
    }),
  );

  router.get(
    '/:jobId/files/:fileId/download-url',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const jobId = req.params['jobId'] as string;
      const fileId = req.params['fileId'] as string;
      const job = await jobService.loadJobForPrincipal(principal, jobId);
      assertAuthorized(principal, 'submission.preview', { shopId: job.shopId, submissionId: job.id });
      const file = await repo.getJobFile(job.id, fileId);
      if (!file) throw notFound('File');
      const signed = await storage.createSignedUrl(file.storageObjectPath, config.signedUrlTtlSeconds);
      res.json({ fileId: file.id, url: signed.url, expiresAt: signed.expiresAt });
    }),
  );

  router.get(
    '/:jobId/print-attempts',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const job = await jobService.loadJobForPrincipal(principal, req.params['jobId'] as string);
      assertAuthorized(principal, 'print-history.read', { shopId: job.shopId, submissionId: job.id });
      const attempts = await repo.listPrintAttempts(job.id);
      res.json({ printAttempts: attempts.map(presentAttempt) });
    }),
  );

  router.get(
    '/:jobId/events',
    asyncHandler(async (req, res) => {
      const principal = principalOf(req);
      const job = await jobService.loadJobForPrincipal(principal, req.params['jobId'] as string);
      assertAuthorized(principal, 'submission.read', { shopId: job.shopId, submissionId: job.id });
      const events = await repo.listJobEvents(job.id);
      res.json({ events: events.map(presentJobEvent) });
    }),
  );

  return router;
}
