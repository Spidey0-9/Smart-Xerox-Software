import type { Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { deviceSecretMatches } from './auth.js';
import type { CloudRepository, RegisteredDeviceRecord } from './repository.js';

export type DesktopMessage =
  | { type: 'heartbeat' }
  | { type: 'ack'; jobId: string; idempotencyKey?: string }
  | { type: 'job_status'; jobId: string; status: string; printerName?: string; idempotencyKey?: string; reason?: string }
  | { type: 'pong' };

export type ServerMessage = {
  type: 'connected' | 'pending_jobs' | 'job_available' | 'job_updated' | 'ping' | 'ack_received' | 'error';
  [key: string]: unknown;
};

interface DesktopConnection {
  device: RegisteredDeviceRecord;
  socket: WebSocket;
}

const LIVE_STATUSES = ['pending_review', 'approved', 'queued'] as const;

/**
 * Persistent outbound desktop connections.
 *
 * The desktop (Electron main process) initiates a WebSocket client
 * connection to this server and keeps it open; the server never dials or
 * exposes a port on the shop desktop. On (re)connect the server verifies
 * the registered device credentials, marks the device seen, and replays
 * currently actionable jobs (pending_review / approved / queued) so a
 * reconnecting desktop does not miss notifications sent while it was
 * offline. Job acknowledgements are persisted as job_events rows with
 * to_status='acknowledged'.
 */
export class DeviceHub {
  readonly #connections = new Map<string, DesktopConnection>();
  #wss: WebSocketServer | null = null;

  constructor(
    private readonly repo: CloudRepository,
    private readonly onDesktopJobStatus: (input: {
      device: RegisteredDeviceRecord;
      jobId: string;
      status: string;
      printerName?: string;
      idempotencyKey?: string;
      reason?: string;
    }) => Promise<void>,
  ) {}

  attach(server: HttpServer): void {
    const wss = new WebSocketServer({ noServer: true });
    this.#wss = wss;
    server.on('upgrade', (request, socket, head) => {
      void this.handleUpgrade(request, socket, head);
    });
  }

  isConnected(deviceId: string): boolean {
    return this.#connections.has(deviceId);
  }

  connectedDeviceCount(): number {
    return this.#connections.size;
  }

  /** Notify all connected devices of a shop that a job is actionable. */
  notifyShop(shopId: string, message: ServerMessage): void {
    for (const conn of this.#connections.values()) {
      if (conn.device.shopId === shopId && conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.send(JSON.stringify(message));
      }
    }
  }

  notifyJobAvailable(shopId: string, jobId: string, status: string): void {
    this.notifyShop(shopId, { type: 'job_available', jobId, status });
  }

  notifyJobUpdated(shopId: string, jobId: string, status: string): void {
    this.notifyShop(shopId, { type: 'job_updated', jobId, status });
  }

  async close(): Promise<void> {
    for (const conn of this.#connections.values()) {
      try {
        conn.socket.close();
      } catch {
        /* already closed */
      }
    }
    this.#connections.clear();
    await new Promise<void>((resolve) => {
      if (!this.#wss) return resolve();
      this.#wss.close(() => resolve());
    });
    this.#wss = null;
  }

  private async handleUpgrade(
    request: import('node:http').IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): Promise<void> {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws/desktop') {
        socket.destroy();
        return;
      }
      const deviceId =
        request.headers['x-device-id'] ??
        url.searchParams.get('deviceId') ??
        undefined;
      const authHeader = request.headers['authorization'];
      const bearer = typeof authHeader === 'string' ? /^Bearer\s+(.+)$/i.exec(authHeader)?.[1] : undefined;
      const secret =
        (typeof request.headers['x-device-secret'] === 'string'
          ? (request.headers['x-device-secret'] as string)
          : undefined) ??
        bearer ??
        url.searchParams.get('secret') ??
        undefined;
      if (!deviceId || !secret || typeof deviceId !== 'string') {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const device = await this.repo.getDeviceById(deviceId);
      if (!device || device.status !== 'active' || !deviceSecretMatches(secret, device.deviceSecretHash)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const shop = await this.repo.getShopById(device.shopId);
      if (!shop || shop.status !== 'active') {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!this.#wss) {
        socket.destroy();
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => {
        void this.onConnection(ws, device);
      });
    } catch {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  private async onConnection(ws: WebSocket, device: RegisteredDeviceRecord): Promise<void> {
    const existing = this.#connections.get(device.id);
    if (existing && existing.socket !== ws) {
      try {
        existing.socket.close(4000, 'Replaced by a newer desktop connection.');
      } catch {
        /* ignore */
      }
    }
    this.#connections.set(device.id, { device, socket: ws });
    await this.repo.updateDeviceHeartbeat(device.id, new Date().toISOString()).catch(() => undefined);

    const send = (message: ServerMessage): void => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    };
    send({ type: 'connected', deviceId: device.id, shopId: device.shopId });

    // Replay actionable jobs so reconnects do not miss notifications.
    try {
      const pending = await this.repo.listJobs({
        shopId: device.shopId,
        statuses: [...LIVE_STATUSES],
        limit: 100,
      });
      send({
        type: 'pending_jobs',
        jobs: pending.map((job) => ({
          jobId: job.id,
          jobReference: job.jobReference,
          status: job.status,
          createdAt: job.createdAt,
        })),
      });
    } catch {
      send({ type: 'error', message: 'Failed to load pending jobs.' });
    }

    ws.on('message', (data) => {
      void this.onMessage(ws, device, data.toString('utf8'), send);
    });
    ws.on('close', () => {
      if (this.#connections.get(device.id)?.socket === ws) {
        this.#connections.delete(device.id);
      }
    });
    ws.on('error', () => {
      if (this.#connections.get(device.id)?.socket === ws) {
        this.#connections.delete(device.id);
      }
    });
  }

  private async onMessage(
    ws: WebSocket,
    device: RegisteredDeviceRecord,
    raw: string,
    send: (message: ServerMessage) => void,
  ): Promise<void> {
    let message: DesktopMessage;
    try {
      message = JSON.parse(raw) as DesktopMessage;
    } catch {
      send({ type: 'error', message: 'Message must be JSON.' });
      return;
    }
    try {
      switch (message.type) {
        case 'heartbeat':
          await this.repo.updateDeviceHeartbeat(device.id, new Date().toISOString());
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'pong', at: new Date().toISOString() }));
          break;
        case 'ack': {
          const job = await this.repo.getJobById(message.jobId);
          if (!job || job.shopId !== device.shopId) {
            send({ type: 'error', message: 'Unknown job.' });
            break;
          }
          const key = message.idempotencyKey ?? `ack:${device.id}:${message.jobId}:${randomUUID()}`;
          const existing = await this.repo.findJobEventByIdempotency(job.id, key);
          if (!existing) {
            await this.repo.insertJobEvent({
              jobId: job.id,
              shopId: job.shopId,
              fromStatus: job.status,
              toStatus: 'acknowledged',
              actor: `device:${device.id}`,
              note: 'Desktop acknowledged job notification.',
              idempotencyKey: key,
            });
          }
          send({ type: 'ack_received', jobId: job.id });
          break;
        }
        case 'job_status':
          await this.onDesktopJobStatus({
            device,
            jobId: message.jobId,
            status: message.status,
            printerName: message.printerName,
            idempotencyKey: message.idempotencyKey,
            reason: message.reason,
          });
          send({ type: 'job_updated', jobId: message.jobId, status: message.status });
          break;
        case 'pong':
          break;
        default:
          send({ type: 'error', message: 'Unknown message type.' });
      }
    } catch (error) {
      send({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to process message.',
      });
    }
  }
}
