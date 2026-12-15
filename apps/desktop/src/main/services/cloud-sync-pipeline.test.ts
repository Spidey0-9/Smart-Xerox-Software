import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobWithDetails } from '@smart-xerox/shared-types';
import {
  CloudSessionRepository,
  DatabaseManager,
  JobRepository,
  SettingsRepository,
} from '../database/index.js';
import { LiveCloudSyncService } from './cloud-sync-service.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('LiveCloudSyncService end-to-end realtime ingestion & local SQLite persistence', () => {
  it('registers desktop, connects outbound WS, receives realtime job, downloads & verifies SHA-256, saves to SQLite, and generates shop QR SVG', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'smart-xerox-e2e-'));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    const shopId = randomUUID();
    const deviceId = randomUUID();
    const deviceSecret = 'device-secret-e2e-verified-token-value';
    const jobId = randomUUID();
    const fileId = randomUUID();
    const pdfBytes = Buffer.from('%PDF-1.7\nSmart Xerox End-to-End Document\n', 'utf8');
    const pdfSha256 = createHash('sha256').update(pdfBytes).digest('hex');

    let desktopSocket: WebSocket | null = null;
    const ackedJobIds: string[] = [];

    const server: HttpServer = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accessToken: 'admin-jwt-token',
            principal: {
              userId: randomUUID(),
              email: 'owner@campus-xerox.test',
              role: 'ADMIN',
              shopId,
              accountStatus: 'active',
              mfaVerified: false,
            },
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === `/api/admin/shops/${shopId}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            shop: {
              id: shopId,
              slug: 'campus-xerox',
              name: 'Campus Xerox Station',
              status: 'active',
              updatedAt: new Date().toISOString(),
            },
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === `/api/admin/shops/${shopId}/devices`) {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            device: { id: deviceId, shopId, deviceName: 'Front Counter PC', status: 'active' },
            deviceId,
            deviceSecret,
          }),
        );
        return;
      }

      // Enforce device auth headers on all /api/desktop/* endpoints
      if (url.pathname.startsWith('/api/desktop/')) {
        if (
          req.headers['x-device-id'] !== deviceId ||
          req.headers['x-device-secret'] !== deviceSecret
        ) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unauthorized device' } }));
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/desktop/shop') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            shop: {
              id: shopId,
              slug: 'campus-xerox',
              name: 'Campus Xerox Station',
              status: 'active',
              updatedAt: new Date().toISOString(),
            },
            uploadUrl: 'https://upload.smartxerox.test/s/campus-xerox',
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/desktop/jobs') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jobs: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/api/desktop/jobs/${jobId}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            job: {
              id: jobId,
              shopId,
              jobReference: 'SX-20261215-E2E001',
              customerName: 'Rohan Mehta',
              customerPhone: '+919999988888',
              status: 'pending_review',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            files: [
              {
                id: fileId,
                jobId,
                originalFilename: 'project-report.pdf',
                mimeType: 'application/pdf',
                fileSizeBytes: pdfBytes.length,
                pageCount: 5,
                sha256Hash: pdfSha256,
                createdAt: new Date().toISOString(),
              },
            ],
            printSettings: {
              copies: 2,
              pageRange: 'all',
              colorMode: 'bw',
              duplexMode: 'double',
              paperSize: 'A4',
              targetPrinterName: null,
            },
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === `/api/desktop/jobs/${jobId}/download-url`) {
        const addr = server.address() as AddressInfo;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            fileId,
            url: `http://127.0.0.1:${addr.port}/signed-storage/${fileId}`,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === `/signed-storage/${fileId}`) {
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': String(pdfBytes.length),
        });
        res.end(pdfBytes);
        return;
      }

      if (req.method === 'POST' && url.pathname === `/api/desktop/jobs/${jobId}/ack`) {
        ackedJobIds.push(jobId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ acknowledged: true, jobId, replayed: false }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      if (
        req.url === '/ws/desktop' &&
        req.headers['x-device-id'] === deviceId &&
        req.headers['x-device-secret'] === deviceSecret
      ) {
        wss.handleUpgrade(req, socket, head, (ws) => {
          desktopSocket = ws;
          ws.send(JSON.stringify({ type: 'connected', deviceId, shopId }));
          ws.send(JSON.stringify({ type: 'pending_jobs', jobs: [] }));
        });
      } else {
        socket.destroy();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    // Initialize real local SQLite database + LiveCloudSyncService
    const dbManager = new DatabaseManager(join(tempDir, 'smart-xerox.sqlite'));
    dbManager.initialize();
    cleanups.push(() => dbManager.close());

    const jobRepository = new JobRepository(dbManager);
    const sessionRepository = new CloudSessionRepository(dbManager);
    const settingsRepository = new SettingsRepository(dbManager, {
      downloadDirectory: join(tempDir, 'downloads'),
      fileRetentionHours: 24,
      cloudApiUrl: '',
    });

    const receivedIncoming: JobWithDetails[] = [];
    let resolveIncoming: ((job: JobWithDetails) => void) | null = null;
    const incomingPromise = new Promise<JobWithDetails>((resolve) => {
      resolveIncoming = resolve;
    });

    const syncService = new LiveCloudSyncService({
      sessionRepository,
      jobRepository,
      settingsRepository,
      onIncomingJob: (job) => {
        receivedIncoming.push(job);
        resolveIncoming?.(job);
      },
    });
    cleanups.push(() => syncService.disconnect());

    // 1. Pair desktop station
    const session = await syncService.connectWithAdminCredentials({
      cloudApiUrl: baseUrl,
      email: 'owner@campus-xerox.test',
      password: 'StrongPassword123!',
      deviceName: 'Front Counter PC',
    });

    expect(session.paired).toBe(true);
    expect(session.shopId).toBe(shopId);
    expect(syncService.getConnectionInfo().state).toBe('connected');

    // 2. Verify live shop QR SVG generation
    const qr = await syncService.getShopQrCode();
    expect(qr?.uploadUrl).toBe('https://upload.smartxerox.test/s/campus-xerox');
    expect(qr?.qrSvg).toContain('<svg');

    // 3. Push realtime `job_available` from cloud server to desktop
    expect(desktopSocket).not.toBeNull();
    desktopSocket!.send(
      JSON.stringify({ type: 'job_available', jobId, status: 'pending_review' }),
    );

    const ingested = await incomingPromise;
    expect(ingested.id).toBe(jobId);
    expect(ingested.jobReference).toBe('SX-20261215-E2E001');
    expect(ingested.status).toBe('pending_review');
    expect(ingested.printConfig?.copies).toBe(2);
    expect(ingested.files).toHaveLength(1);
    expect(ingested.files[0]?.sha256Hash).toBe(pdfSha256);
    expect(ingested.files[0]?.downloadStatus).toBe('downloaded');

    // Verify file exists on disk with exact bytes and job is persisted in SQLite
    const localPath = ingested.files[0]?.localFilePath;
    expect(localPath).toBeTruthy();
    expect(existsSync(localPath!)).toBe(true);
    expect(readFileSync(localPath!).equals(pdfBytes)).toBe(true);
    expect(jobRepository.getDashboardSummary().pendingApprovals).toBe(1);
    expect(ackedJobIds).toEqual([jobId]);
    expect(receivedIncoming).toHaveLength(1);
  });
});
