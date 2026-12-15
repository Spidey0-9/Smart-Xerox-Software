import { randomBytes, randomUUID } from 'node:crypto';
import { assertAuthorized } from '@smart-xerox/authz';
import { jobStatusSchema, printConfigInputSchema } from '@smart-xerox/validation';
import express, { type Router } from 'express';
import { z } from 'zod';
import { deviceAuditPayload, recordAdminAudit } from '../audit.js';
import { authenticateDevice, hashDeviceSecret } from '../auth.js';
import type { CloudApiConfig } from '../config.js';
import { badRequest, notFound } from '../errors.js';
import type { JobService } from '../job-service.js';
import {
  presentDevice,
  presentJob,
  presentJobFile,
  presentPrintSettings,
} from '../presenters.js';
import type { CloudRepository } from '../repository.js';
import type { StorageService } from '../storage.js';
import {
  ackJobSchema,
  asyncHandler,
  completeJobSchema,
  deviceCreateSchema,
  failJobSchema,
  parseBody,
  startPrintingSchema,
} from '../validate.js';

export interface AdminDevicesDeps {
  repo: CloudRepository;
  isConnected: (deviceId: string) => boolean;
}

export function createAdminDevicesRouter(deps: AdminDevicesDeps): Router {
  const { repo } = deps;
  const router = express.Router();

  router.post(
    '/shops/:shopId/devices',
    asyncHandler(async (req, res) => {
      const principal = req.principal;
      if (!principal) throw notFound('Route');
      const shopId = req.params['shopId'] as string;
      assertAuthorized(principal, 'printer.manage', { shopId });
      const shop = await repo.getShopById(shopId);
      if (!shop) throw notFound('Shop');
      const body = parseBody(deviceCreateSchema, req.body ?? {});
      const secret = randomBytes(32).toString('base64url');
      const now = new Date().toISOString();
      const device = await repo.createDevice({
        id: randomUUID(),
        shopId,
        userAccountId: principal.userId,
        deviceName: body.deviceName,
        deviceSecretHash: hashDeviceSecret(secret),
        status: 'active',
        lastSeenAt: null,
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
      });
      await recordAdminAudit(repo, principal, 'printer.manage', {
        targetType: 'registered_device',
        targetId: device.id,
        shopId,
      }, { deviceName: body.deviceName });
      // The plaintext secret is returned exactly once, at registration.
      res.status(201).json({
        device: presentDevice(device, { connected: false }),
        deviceId: device.id,
        deviceSecret: secret,
        warning: 'Store this secret securely on the shop desktop. It will not be shown again.',
      });
    }),
  );

  router.get(
    '/shops/:shopId/devices',
    asyncHandler(async (req, res) => {
      const principal = req.principal;
      if (!principal) throw notFound('Route');
      const shopId = req.params['shopId'] as string;
      assertAuthorized(principal, 'connectivity.read', { shopId });
      const devices = await repo.listDevicesByShop(shopId);
      res.json({
        devices: devices.map((device) =>
          presentDevice(device, { connected: deps.isConnected(device.id) }),
        ),
      });
    }),
  );

  router.post(
    '/devices/:deviceId/revoke',
    asyncHandler(async (req, res) => {
      const principal = req.principal;
      if (!principal) throw notFound('Route');
      const deviceId = req.params['deviceId'] as string;
      const existing = await repo.getDeviceById(deviceId);
      if (!existing) throw notFound('Device');
      assertAuthorized(principal, 'printer.manage', { shopId: existing.shopId });
      const revoked = await repo.revokeDevice(deviceId, new Date().toISOString());
      if (!revoked) throw notFound('Device');
      await recordAdminAudit(repo, principal, 'printer.manage', {
        targetType: 'registered_device',
        targetId: revoked.id,
        shopId: revoked.shopId,
      }, { transition: 'revoke' });
      res.json({ device: presentDevice(revoked, { connected: false }) });
    }),
  );

  return router;
}

export interface DesktopRoutesDeps {
  config: CloudApiConfig;
  repo: CloudRepository;
  storage: StorageService;
  jobService: JobService;
  isConnected: (deviceId: string) => boolean;
}

/**
 * Device-authenticated desktop endpoints. The desktop connects outbound
 * (HTTPS/WebSocket client) to the cloud API; nothing listens publicly on
 * the shop desktop.
 */
export function createDesktopRouter(deps: DesktopRoutesDeps): Router {
  const { config, repo, storage, jobService } = deps;
  const router = express.Router();
  const deviceAuth = authenticateDevice(repo);

  router.post(
    '/devices/:deviceId/heartbeat',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const now = new Date().toISOString();
      await repo.updateDeviceHeartbeat(device.id, now);
      res.json({ deviceId: device.id, serverTime: now, lastSeenAt: now });
    }),
  );

  router.get(
    '/devices/:deviceId/status',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      res.json({
        device: presentDevice(device, { connected: deps.isConnected(device.id) }),
        serverTime: new Date().toISOString(),
      });
    }),
  );

  // Shop profile + customer upload URL for QR generation on the desktop.
  router.get(
    '/shop',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const shop = await repo.getShopById(device.shopId);
      if (!shop) throw notFound('Shop');
      const base = config.customerWebBaseUrl.replace(/\/+$/, '');
      res.json({
        shop: {
          id: shop.id,
          slug: shop.slug,
          name: shop.name,
          status: shop.status,
          updatedAt: shop.updatedAt,
        },
        uploadUrl: `${base}/s/${encodeURIComponent(shop.slug)}`,
      });
    }),
  );

  // Device-scoped job listing (sync/recovery pull on the desktop).
  router.get(
    '/jobs',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const statuses: Array<'uploaded' | 'pending_review' | 'approved' | 'rejected' | 'queued' | 'printing' | 'completed' | 'failed'> = [];
      const rawStatuses = req.query['status'];
      if (typeof rawStatuses === 'string' && rawStatuses.length > 0) {
        for (const value of rawStatuses.split(',').map((v) => v.trim()).filter(Boolean)) {
          const parsed = jobStatusSchema.safeParse(value);
          if (!parsed.success) throw badRequest(`Invalid job status "${value}".`);
          statuses.push(parsed.data);
        }
      }
      const limitRaw = Number.parseInt(String(req.query['limit'] ?? '100'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 100;
      const jobs = await repo.listJobs({
        shopId: device.shopId,
        statuses: statuses.length > 0 ? statuses : undefined,
        limit,
      });
      res.json({ jobs: jobs.map(presentJob) });
    }),
  );

  router.get(
    '/jobs/:jobId',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const job = await jobService.loadJobForDevice(device, req.params['jobId'] as string);
      const [files, settings] = await Promise.all([
        repo.listJobFiles(job.id),
        repo.getPrintSettings(job.id),
      ]);
      res.json({
        job: presentJob(job),
        files: files.map(presentJobFile),
        printSettings: presentPrintSettings(settings),
      });
    }),
  );

  router.get(
    '/jobs/:jobId/download-url',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const job = await jobService.loadJobForDevice(device, req.params['jobId'] as string);
      const requestedFileId = typeof req.query['fileId'] === 'string' ? (req.query['fileId'] as string) : undefined;
      let file = requestedFileId ? await repo.getJobFile(job.id, requestedFileId) : null;
      if (!requestedFileId) {
        const files = await repo.listJobFiles(job.id);
        if (files.length !== 1) {
          throw badRequest('Query parameter fileId is required when a job has multiple files.');
        }
        file = files[0] as NonNullable<typeof file>;
      }
      if (!file) throw notFound('File');
      const signed = await storage.createSignedUrl(file.storageObjectPath, config.signedUrlTtlSeconds);
      res.json({ fileId: file.id, url: signed.url, expiresAt: signed.expiresAt });
    }),
  );

  router.post(
    '/jobs/:jobId/ack',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const body = parseBody(ackJobSchema, req.body ?? {});
      const job = await jobService.loadJobForDevice(device, req.params['jobId'] as string);
      const key = body.idempotencyKey ?? `ack:${device.id}:${job.id}:${randomUUID()}`;
      const existing = await repo.findJobEventByIdempotency(job.id, key);
      if (!existing) {
        await repo.insertJobEvent({
          jobId: job.id,
          shopId: job.shopId,
          fromStatus: job.status,
          toStatus: 'acknowledged',
          actor: `device:${device.id}`,
          note: 'Desktop acknowledged job notification.',
          idempotencyKey: key,
        });
      }
      res.json({ acknowledged: true, jobId: job.id, replayed: Boolean(existing) });
    }),
  );

  // Desktop-authenticated print configuration update for own shop's reviewable job.
  router.put(
    '/jobs/:jobId/print-settings',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const job = await jobService.loadJobForDevice(device, req.params['jobId'] as string);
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
      await repo.insertAudit(
        deviceAuditPayload(device.id, job.shopId, 'print-config.update', job.id, {
          copies: body.copies,
          colorMode: body.colorMode,
          paperSize: body.paperSize,
        }),
      );
      res.json({ printSettings: presentPrintSettings(saved) });
    }),
  );

  // Desktop-authenticated review approval (pending_review -> approved).
  router.post(
    '/jobs/:jobId/approve',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const result = await jobService.approveForDevice(
        device,
        req.params['jobId'] as string,
        req.header('idempotency-key')?.trim() || null,
      );
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  // Desktop-authenticated queueing (approved -> queued).
  router.post(
    '/jobs/:jobId/queue',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const result = await jobService.queueForDevice(
        device,
        req.params['jobId'] as string,
        req.header('idempotency-key')?.trim() || null,
      );
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  const optionalRejectSchema = z
    .object({
      reason: z.string().trim().max(500).optional(),
    })
    .strict();

  // Desktop-authenticated rejection (pending_review -> rejected, optional reason).
  router.post(
    '/jobs/:jobId/reject',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const body = parseBody(optionalRejectSchema, req.body ?? {});
      const result = await jobService.rejectForDevice(
        device,
        req.params['jobId'] as string,
        body.reason ?? null,
        req.header('idempotency-key')?.trim() || null,
      );
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/jobs/:jobId/printing',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const body = parseBody(startPrintingSchema, req.body ?? {});
      const key = req.header('idempotency-key')?.trim();
      if (!key) throw badRequest('Idempotency-Key header is required to start printing.');
      const result = await jobService.startPrinting({
        device,
        jobId: req.params['jobId'] as string,
        printerName: body.printerName,
        idempotencyKey: key,
        spoolerJobId: body.spoolerJobId ?? null,
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/jobs/:jobId/complete',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const body = parseBody(completeJobSchema, req.body ?? {});
      const result = await jobService.complete({
        device,
        jobId: req.params['jobId'] as string,
        attemptId: body.attemptId ?? null,
        note: body.note ?? null,
        idempotencyKey: req.header('idempotency-key')?.trim() || null,
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  router.post(
    '/jobs/:jobId/fail',
    deviceAuth,
    asyncHandler(async (req, res) => {
      const device = req.device as NonNullable<typeof req.device>;
      const body = parseBody(failJobSchema, req.body ?? {});
      const result = await jobService.fail({
        device,
        jobId: req.params['jobId'] as string,
        reason: body.reason,
        attemptId: body.attemptId ?? null,
        idempotencyKey: req.header('idempotency-key')?.trim() || null,
      });
      res.json({ job: presentJob(result.job), replayed: result.replayed });
    }),
  );

  return router;
}
