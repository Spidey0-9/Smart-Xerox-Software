import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { adminFetch, createJobViaApi, createTestWorld, type TestWorld } from './helpers.js';

let world: TestWorld;

beforeAll(async () => {
  world = await createTestWorld();
});
afterAll(async () => {
  await world.close();
});

interface DeviceRegistration {
  deviceId: string;
  deviceSecret: string;
}

async function registerDevice(): Promise<DeviceRegistration> {
  const res = await adminFetch(world, `/api/admin/shops/${world.shopAId}/devices`, {
    token: world.adminAToken,
    method: 'POST',
    body: { deviceName: 'Counter PC 1' },
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as DeviceRegistration & { device: { id: string } };
  return { deviceId: body.deviceId, deviceSecret: body.deviceSecret };
}

function connectDevice(reg: DeviceRegistration): WebSocket {
  return new WebSocket(`ws://127.0.0.1:${world.port}/ws/desktop`, {
    headers: {
      'x-device-id': reg.deviceId,
      'x-device-secret': reg.deviceSecret,
    },
  });
}

/**
 * Buffers every message from socket creation. The server sends
 * `connected` and `pending_jobs` back-to-back, so attaching a fresh
 * listener after awaiting the first message would race and miss the
 * second one.
 */
class MessageLog {
  private messages: Array<Record<string, unknown>> = [];
  private waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean;
    fromIndex: number;
    resolve: (msg: Record<string, unknown>) => void;
  }> = [];

  constructor(socket: WebSocket) {
    socket.on('message', (data) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      const index = this.messages.length;
      this.messages.push(parsed);
      this.waiters = this.waiters.filter((waiter) => {
        if (index >= waiter.fromIndex && waiter.predicate(parsed)) {
          waiter.resolve(parsed);
          return false;
        }
        return true;
      });
    });
  }

  get length(): number {
    return this.messages.length;
  }

  waitFor(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
    fromIndex = 0,
  ): Promise<Record<string, unknown>> {
    const existing = this.messages.slice(fromIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== resolve);
        reject(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      this.waiters.push({
        predicate,
        fromIndex,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }
}

async function openSocket(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
}

describe('desktop device registration and REST channel', () => {
  it('registers a device, returning the secret once and storing only its hash', async () => {
    const reg = await registerDevice();
    expect(reg.deviceSecret.length).toBeGreaterThanOrEqual(32);
    const stored = await world.repo.getDeviceById(reg.deviceId);
    expect(stored).toBeTruthy();
    expect(stored?.deviceSecretHash).not.toBe(reg.deviceSecret);
    expect(stored?.shopId).toBe(world.shopAId);
  });

  it('accepts heartbeats and signed downloads with valid device credentials only', async () => {
    const reg = await registerDevice();
    const job = await createJobViaApi(world);

    const heartbeat = await fetch(`${world.baseUrl}/api/desktop/devices/${reg.deviceId}/heartbeat`, {
      method: 'POST',
      headers: { 'x-device-id': reg.deviceId, 'x-device-secret': reg.deviceSecret },
    });
    expect(heartbeat.status).toBe(200);

    const wrongSecret = await fetch(`${world.baseUrl}/api/desktop/devices/${reg.deviceId}/heartbeat`, {
      method: 'POST',
      headers: { 'x-device-id': reg.deviceId, 'x-device-secret': 'wrong-secret' },
    });
    expect(wrongSecret.status).toBe(401);

    const download = await fetch(`${world.baseUrl}/api/desktop/jobs/${job.submissionId}/download-url`, {
      headers: { 'x-device-id': reg.deviceId, 'x-device-secret': reg.deviceSecret },
    });
    expect(download.status).toBe(200);
    const downloadBody = (await download.json()) as { url: string };
    expect(downloadBody.url).toContain('fake-storage.test');
  });

  it('serves shop profile, device job list and job detail to registered devices', async () => {
    const reg = await registerDevice();
    const job = await createJobViaApi(world);
    const headers = { 'x-device-id': reg.deviceId, 'x-device-secret': reg.deviceSecret };

    const shopRes = await fetch(`${world.baseUrl}/api/desktop/shop`, { headers });
    expect(shopRes.status).toBe(200);
    const shopBody = (await shopRes.json()) as { shop: { slug: string; id: string }; uploadUrl: string };
    expect(shopBody.shop.id).toBe(world.shopAId);
    expect(shopBody.shop.slug).toBe('shop-a');
    expect(shopBody.uploadUrl.endsWith('/s/shop-a')).toBe(true);

    const listRes = await fetch(`${world.baseUrl}/api/desktop/jobs?status=pending_review&limit=100`, { headers });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { jobs: Array<{ id: string; shopId: string }> };
    expect(listBody.jobs.some((j) => j.id === job.submissionId)).toBe(true);
    expect(listBody.jobs.every((j) => j.shopId === world.shopAId)).toBe(true);

    const detailRes = await fetch(`${world.baseUrl}/api/desktop/jobs/${job.submissionId}`, { headers });
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      job: { id: string };
      files: Array<{ id: string }>;
      printSettings: { copies: number } | null;
    };
    expect(detailBody.job.id).toBe(job.submissionId);
    expect(detailBody.files.length).toBeGreaterThanOrEqual(1);
    expect(detailBody.printSettings?.copies).toBe(1);
  });

  it('revoked devices can no longer authenticate', async () => {
    const reg = await registerDevice();
    const revoke = await adminFetch(world, `/api/admin/devices/${reg.deviceId}/revoke`, {
      token: world.adminAToken,
      method: 'POST',
      body: {},
    });
    expect(revoke.status).toBe(200);

    const heartbeat = await fetch(`${world.baseUrl}/api/desktop/devices/${reg.deviceId}/heartbeat`, {
      method: 'POST',
      headers: { 'x-device-id': reg.deviceId, 'x-device-secret': reg.deviceSecret },
    });
    expect(heartbeat.status).toBe(401);
  });
});

describe('desktop WebSocket channel', () => {
  it('connects, replays pending jobs, handles heartbeat and ack', async () => {
    const reg = await registerDevice();
    const job = await createJobViaApi(world);
    const socket = connectDevice(reg);
    const log = new MessageLog(socket);
    try {
      await openSocket(socket);
      const connected = await log.waitFor((m) => m['type'] === 'connected');
      expect(connected['deviceId']).toBe(reg.deviceId);

      const pending = await log.waitFor((m) => m['type'] === 'pending_jobs');
      const jobs = pending['jobs'] as Array<{ jobId: string; status: string }>;
      expect(jobs.some((j) => j.jobId === job.submissionId && j.status === 'pending_review')).toBe(true);

      const pongPromise = log.waitFor((m) => m['type'] === 'pong', 5000, log.length);
      socket.send(JSON.stringify({ type: 'heartbeat' }));
      await pongPromise;
      const stored = await world.repo.getDeviceById(reg.deviceId);
      expect(stored?.lastSeenAt).toBeTruthy();

      const ackPromise = log.waitFor((m) => m['type'] === 'ack_received', 5000, log.length);
      socket.send(
        JSON.stringify({ type: 'ack', jobId: job.submissionId, idempotencyKey: `ack-test-${job.submissionId}` }),
      );
      await ackPromise;
      const events = await world.repo.listJobEvents(job.submissionId);
      expect(events.some((e) => e.toStatus === 'acknowledged')).toBe(true);
    } finally {
      socket.close();
    }
  });

  it('accepts device job_status printing/completed and rejects other statuses', async () => {
    const reg = await registerDevice();
    const job = await createJobViaApi(world);
    // Move job to queued via admin API first.
    await adminFetch(world, `/api/admin/jobs/${job.submissionId}/approve`, {
      token: world.adminAToken,
      method: 'POST',
      body: {},
      headers: { 'idempotency-key': `ws-approve-${job.submissionId}` },
    });
    await adminFetch(world, `/api/admin/jobs/${job.submissionId}/queue`, {
      token: world.adminAToken,
      method: 'POST',
      body: {},
      headers: { 'idempotency-key': `ws-queue-${job.submissionId}` },
    });

    const socket = connectDevice(reg);
    const log = new MessageLog(socket);
    try {
      await openSocket(socket);
      await log.waitFor((m) => m['type'] === 'pending_jobs');

      const updatedPromise = log.waitFor((m) => m['type'] === 'job_updated', 5000, log.length);
      socket.send(
        JSON.stringify({
          type: 'job_status',
          jobId: job.submissionId,
          status: 'printing',
          printerName: 'HP LaserJet',
          idempotencyKey: `ws-print-${job.submissionId}`,
        }),
      );
      await updatedPromise;
      const printingJob = await world.repo.getJobById(job.submissionId);
      expect(printingJob?.status).toBe('printing');

      const completedPromise = log.waitFor((m) => m['type'] === 'job_updated', 5000, log.length);
      socket.send(
        JSON.stringify({
          type: 'job_status',
          jobId: job.submissionId,
          status: 'completed',
          idempotencyKey: `ws-complete-${job.submissionId}`,
        }),
      );
      await completedPromise;
      const completedJob = await world.repo.getJobById(job.submissionId);
      expect(completedJob?.status).toBe('completed');

      const errorPromise = log.waitFor((m) => m['type'] === 'error', 5000, log.length);
      socket.send(
        JSON.stringify({ type: 'job_status', jobId: job.submissionId, status: 'approved' }),
      );
      const errorMsg = await errorPromise;
      expect(String(errorMsg['message'])).toContain('may only report');
    } finally {
      socket.close();
    }
  });

  it('replays jobs created while the desktop was offline on reconnect', async () => {
    const reg = await registerDevice();
    const socket = connectDevice(reg);
    const log1 = new MessageLog(socket);
    await openSocket(socket);
    await log1.waitFor((m) => m['type'] === 'pending_jobs');
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 150));

    const offlineJob = await createJobViaApi(world);

    const reconnected = connectDevice(reg);
    const log2 = new MessageLog(reconnected);
    try {
      await openSocket(reconnected);
      const pending = await log2.waitFor((m) => m['type'] === 'pending_jobs');
      const jobs = pending['jobs'] as Array<{ jobId: string }>;
      expect(jobs.some((j) => j.jobId === offlineJob.submissionId)).toBe(true);
    } finally {
      reconnected.close();
    }
  });

  it('rejects WebSocket connections with invalid device credentials', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${world.port}/ws/desktop`, {
      headers: { 'x-device-id': 'no-such-device', 'x-device-secret': 'bogus' },
    });
    const outcome = await new Promise<string>((resolve) => {
      socket.once('open', () => resolve('open'));
      socket.once('error', () => resolve('error'));
      socket.once('unexpected-response', (_req, res) => resolve(`http-${res.statusCode}`));
    });
    expect(outcome).not.toBe('open');
    socket.terminate();
  });
});
