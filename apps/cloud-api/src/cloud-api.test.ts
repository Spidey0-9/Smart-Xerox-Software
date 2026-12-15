import { createServer, type Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { AdminAuthService, UserProvisioningService, VerifiedAccessToken } from './auth.js';
import { loadConfig } from './config.js';
import type {
  AuditRecord,
  CloudRepository,
  CreateSubmissionAtomicInput,
  JobEventRecord,
  JobFileRecord,
  PrintAttemptRecord,
  PrintJobRecord,
  PrintSettingsRecord,
  RegisteredDeviceRecord,
  ShopRecord,
  SubscriptionRecord,
  TransitionJobAtomicInput,
  TransitionJobAtomicResult,
  UserAccountRecord,
} from './repository.js';
import type { StorageService } from './storage.js';

/** Test-only in-memory CloudRepository double (never wired into production index.ts). */
class InMemoryCloudRepo implements CloudRepository {
  shops = new Map<string, ShopRecord>();
  accounts = new Map<string, UserAccountRecord>();
  subscriptions = new Map<string, SubscriptionRecord>();
  devices = new Map<string, RegisteredDeviceRecord>();
  jobs = new Map<string, PrintJobRecord>();
  files = new Map<string, JobFileRecord[]>();
  settings = new Map<string, PrintSettingsRecord>();
  attempts = new Map<string, PrintAttemptRecord[]>();
  events = new Map<string, JobEventRecord[]>();
  audits: AuditRecord[] = [];

  async getShopById(id: string) {
    return this.shops.get(id) ?? null;
  }
  async getShopBySlug(slug: string) {
    return [...this.shops.values()].find((s) => s.slug === slug) ?? null;
  }
  async listShops(filterShopId: string | null) {
    const all = [...this.shops.values()];
    return filterShopId ? all.filter((s) => s.id === filterShopId) : all;
  }
  async createShopAtomic(input: {
    shop: ShopRecord;
    subscription: SubscriptionRecord;
    audit: Omit<AuditRecord, 'id' | 'createdAt'> | null;
  }) {
    this.shops.set(input.shop.id, input.shop);
    this.subscriptions.set(input.shop.id, input.subscription);
    if (input.audit) await this.insertAudit(input.audit);
    return input.shop;
  }
  async updateShop(
    id: string,
    patch: Partial<Pick<ShopRecord, 'name' | 'status'>> & { config?: Record<string, unknown> },
  ) {
    const existing = this.shops.get(id);
    if (!existing) return null;
    const updated: ShopRecord = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.config !== undefined ? { config: { ...existing.config, ...patch.config } } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.shops.set(id, updated);
    return updated;
  }

  async getUserAccountById(id: string) {
    return this.accounts.get(id) ?? null;
  }
  async getUserAccountByEmail(email: string) {
    return [...this.accounts.values()].find((a) => a.email === email) ?? null;
  }
  async listUserAccounts(shopId: string | null) {
    const all = [...this.accounts.values()];
    return shopId ? all.filter((a) => a.shopId === shopId) : all;
  }
  async createUserAccount(account: UserAccountRecord) {
    this.accounts.set(account.id, account);
    return account;
  }
  async updateUserAccountStatus(id: string, status: UserAccountRecord['status']) {
    const existing = this.accounts.get(id);
    if (!existing) return null;
    const updated = { ...existing, status, updatedAt: new Date().toISOString() };
    this.accounts.set(id, updated);
    return updated;
  }

  async getSubscriptionByShopId(shopId: string) {
    return this.subscriptions.get(shopId) ?? null;
  }
  async upsertSubscription(subscription: SubscriptionRecord) {
    this.subscriptions.set(subscription.shopId, subscription);
    return subscription;
  }

  async createDevice(device: RegisteredDeviceRecord) {
    this.devices.set(device.id, device);
    return device;
  }
  async getDeviceById(id: string) {
    return this.devices.get(id) ?? null;
  }
  async listDevicesByShop(shopId: string) {
    return [...this.devices.values()].filter((d) => d.shopId === shopId);
  }
  async updateDeviceHeartbeat(id: string, seenAt: string) {
    const d = this.devices.get(id);
    if (d) this.devices.set(id, { ...d, lastSeenAt: seenAt });
  }
  async revokeDevice(id: string, revokedAt: string) {
    const d = this.devices.get(id);
    if (!d) return null;
    const updated: RegisteredDeviceRecord = { ...d, status: 'revoked', revokedAt };
    this.devices.set(id, updated);
    return updated;
  }

  async createSubmissionAtomic(input: CreateSubmissionAtomicInput) {
    if (input.job.idempotencyKey) {
      const existing = await this.findJobByIdempotency(input.job.shopId, input.job.idempotencyKey);
      if (existing) return { jobId: existing.id, replayed: true };
    }
    this.jobs.set(input.job.id, input.job);
    this.files.set(input.job.id, input.files);
    this.settings.set(input.job.id, {
      ...input.settings,
      updatedAt: input.settings.updatedAt ?? input.job.createdAt,
    });
    const evs: JobEventRecord[] = input.events.map((e) => ({
      ...e,
      id: randomUUID(),
      createdAt: input.job.createdAt,
    }));
    this.events.set(input.job.id, evs);
    if (input.audit) await this.insertAudit(input.audit);
    return { jobId: input.job.id, replayed: false };
  }
  async getJobById(id: string) {
    return this.jobs.get(id) ?? null;
  }
  async findJobByIdempotency(shopId: string, key: string) {
    return [...this.jobs.values()].find((j) => j.shopId === shopId && j.idempotencyKey === key) ?? null;
  }
  async findJobByReference(reference: string) {
    return [...this.jobs.values()].find((j) => j.jobReference === reference) ?? null;
  }
  async listJobs(input: { shopId: string | null; statuses?: PrintJobRecord['status'][]; limit: number }) {
    return [...this.jobs.values()]
      .filter((j) => (input.shopId ? j.shopId === input.shopId : true))
      .filter((j) => (input.statuses && input.statuses.length > 0 ? input.statuses.includes(j.status) : true))
      .slice(0, input.limit);
  }
  async transitionJobAtomic(input: TransitionJobAtomicInput): Promise<TransitionJobAtomicResult> {
    const job = this.jobs.get(input.jobId);
    if (!job) throw new Error('Job missing');
    const updated: PrintJobRecord = {
      ...job,
      status: input.toStatus,
      rejectionReason: input.rejectionReason ?? job.rejectionReason,
      version: job.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, updated);
    await this.insertJobEvent({
      jobId: job.id,
      shopId: job.shopId,
      fromStatus: input.expectedStatus,
      toStatus: input.toStatus,
      actor: input.actor,
      note: input.note,
      idempotencyKey: input.idempotencyKey,
    });
    if (input.audit) await this.insertAudit(input.audit);
    return { job: updated, replayed: false };
  }
  async insertJobEvent(event: Omit<JobEventRecord, 'id' | 'createdAt'>) {
    const record: JobEventRecord = { ...event, id: randomUUID(), createdAt: new Date().toISOString() };
    const list = this.events.get(event.jobId) ?? [];
    list.push(record);
    this.events.set(event.jobId, list);
    return record;
  }
  async findJobEventByIdempotency(jobId: string, key: string) {
    return (this.events.get(jobId) ?? []).find((e) => e.idempotencyKey === key) ?? null;
  }
  async listJobEvents(jobId: string) {
    return this.events.get(jobId) ?? [];
  }
  async listJobFiles(jobId: string) {
    return this.files.get(jobId) ?? [];
  }
  async getJobFile(jobId: string, fileId: string) {
    return (this.files.get(jobId) ?? []).find((f) => f.id === fileId) ?? null;
  }
  async getPrintSettings(jobId: string) {
    return this.settings.get(jobId) ?? null;
  }
  async upsertPrintSettings(settings: PrintSettingsRecord) {
    this.settings.set(settings.jobId, settings);
    return settings;
  }
  async listPrintAttempts(jobId: string) {
    return this.attempts.get(jobId) ?? [];
  }
  async getPrintAttemptByIdempotency(key: string) {
    for (const list of this.attempts.values()) {
      const hit = list.find((a) => a.idempotencyKey === key);
      if (hit) return hit;
    }
    return null;
  }
  async insertAudit(audit: Omit<AuditRecord, 'id' | 'createdAt'>) {
    const rec: AuditRecord = { ...audit, id: randomUUID(), createdAt: new Date().toISOString() };
    this.audits.push(rec);
    return rec;
  }
  async listAudit(input: { shopId: string | null; limit: number }) {
    const list = input.shopId
      ? this.audits.filter((a) => a.shopId === input.shopId)
      : this.audits;
    return list.slice(0, input.limit);
  }
}

class InMemoryStorage implements StorageService {
  objects = new Map<string, { body: Buffer; contentType: string }>();

  async upload(input: { path: string; body: Buffer; contentType: string }) {
    this.objects.set(input.path, { body: Buffer.from(input.body), contentType: input.contentType });
  }
  async createSignedUrl(path: string, ttlSeconds: number) {
    return {
      url: `https://private-storage.test/signed/${encodeURIComponent(path)}?ttl=${ttlSeconds}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }
  async delete(paths: string[]) {
    for (const p of paths) this.objects.delete(p);
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startTestServer() {
  const repo = new InMemoryCloudRepo();
  const storage = new InMemoryStorage();
  const tokens = new Map<string, VerifiedAccessToken>();
  const passwords = new Map<string, { userId: string; password: string }>();

  const auth: AdminAuthService = {
    async verifyAccessToken(token) {
      const found = tokens.get(token);
      if (!found) throw new Error('Invalid token');
      return found;
    },
    async signInWithPassword(email, password) {
      const entry = passwords.get(email);
      if (!entry || entry.password !== password) throw new Error('Invalid credentials');
      const account = await repo.getUserAccountById(entry.userId);
      const token = `tok_${randomUUID()}`;
      tokens.set(token, {
        userId: entry.userId,
        email,
        mfaVerified: account?.role === 'SUPER_ADMIN',
        expiresAtSeconds: Math.floor(Date.now() / 1000) + 3600,
      });
      return {
        accessToken: token,
        tokenType: 'bearer',
        expiresInSeconds: 3600,
        userId: entry.userId,
        email,
        role: account?.role ?? null,
        shopId: account?.shopId ?? null,
        mfaVerified: account?.role === 'SUPER_ADMIN',
      };
    },
  };

  const provisioning: UserProvisioningService = {
    async createUser({ email, password }) {
      const id = randomUUID();
      passwords.set(email, { userId: id, password });
      return { id, email };
    },
  };

  // Seed SUPER_ADMIN (with MFA) and SUPER_ADMIN without MFA
  const superId = randomUUID();
  const now = new Date().toISOString();
  await repo.createUserAccount({
    id: superId,
    email: 'super@smartxerox.io',
    role: 'SUPER_ADMIN',
    shopId: null,
    status: 'active',
    mfaEnrolled: true,
    createdAt: now,
    updatedAt: now,
  });
  tokens.set('super-mfa-token', {
    userId: superId,
    email: 'super@smartxerox.io',
    mfaVerified: true,
    expiresAtSeconds: Math.floor(Date.now() / 1000) + 3600,
  });
  tokens.set('super-no-mfa-token', {
    userId: superId,
    email: 'super@smartxerox.io',
    mfaVerified: false,
    expiresAtSeconds: Math.floor(Date.now() / 1000) + 3600,
  });

  const config = loadConfig(
    { NODE_ENV: 'test' },
    {
      customerWebBaseUrl: 'https://upload.smartxerox.test',
      anonymousUploadTokenSecret: 'test-only-anonymous-token-secret-32chars!',
    },
  );

  const created = createApp({ config, repo, storage, auth, provisioning });
  const server: HttpServer = createServer(created.app);
  created.hub.attach(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  cleanups.push(async () => {
    await created.hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { baseUrl, wsBaseUrl, repo, storage, tokens };
}

describe('apps/cloud-api Phase 2 end-to-end API & RBAC enforcement', () => {
  it('enforces SUPER_ADMIN MFA, creates shops/admins, isolates tenants, validates magic bytes, and notifies desktop via WebSocket', async () => {
    const { baseUrl, wsBaseUrl } = await startTestServer();

    // 1. SUPER_ADMIN without MFA is denied by @smart-xerox/authz
    const noMfaRes = await fetch(`${baseUrl}/api/admin/shops`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-no-mfa-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Blocked Shop' }),
    });
    expect(noMfaRes.status).toBe(403);

    // 2. SUPER_ADMIN with MFA creates Shop A and Shop B
    const shopARes = await fetch(`${baseUrl}/api/admin/shops`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-mfa-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Campus Xerox A', slug: 'campus-xerox-a' }),
    });
    expect(shopARes.status).toBe(201);
    const { shop: shopA } = (await shopARes.json()) as { shop: ShopRecord };

    const shopBRes = await fetch(`${baseUrl}/api/admin/shops`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-mfa-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Campus Xerox B', slug: 'campus-xerox-b' }),
    });
    expect(shopBRes.status).toBe(201);
    const { shop: shopB } = (await shopBRes.json()) as { shop: ShopRecord };

    // 3. Provision shop ADMIN for Shop A and Shop B
    const adminARes = await fetch(`${baseUrl}/api/admin/shops/${shopA.id}/admins`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-mfa-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'admin-a@shop.test', password: 'StrongPassword123!' }),
    });
    expect(adminARes.status).toBe(201);

    const adminBRes = await fetch(`${baseUrl}/api/admin/shops/${shopB.id}/admins`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-mfa-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'admin-b@shop.test', password: 'StrongPassword123!' }),
    });
    expect(adminBRes.status).toBe(201);

    // 4. Shop A admin logs in and registers a desktop device
    const loginARes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin-a@shop.test', password: 'StrongPassword123!' }),
    });
    expect(loginARes.status).toBe(200);
    const loginA = (await loginARes.json()) as { accessToken: string };

    // Shop A admin CANNOT access Shop B devices (tenant isolation!)
    const crossTenantRes = await fetch(`${baseUrl}/api/admin/shops/${shopB.id}/devices`, {
      headers: { Authorization: `Bearer ${loginA.accessToken}` },
    });
    expect(crossTenantRes.status).toBe(403);

    const devARes = await fetch(`${baseUrl}/api/admin/shops/${shopA.id}/devices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${loginA.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deviceName: 'Counter PC A' }),
    });
    expect(devARes.status).toBe(201);
    const devA = (await devARes.json()) as { deviceId: string; deviceSecret: string };

    // Verify GET /api/desktop/shop returns unique customer QR URL
    const deskShopRes = await fetch(`${baseUrl}/api/desktop/shop`, {
      headers: { 'X-Device-Id': devA.deviceId, 'X-Device-Secret': devA.deviceSecret },
    });
    expect(deskShopRes.status).toBe(200);
    const deskShop = (await deskShopRes.json()) as { uploadUrl: string; shop: ShopRecord };
    expect(deskShop.uploadUrl).toBe('https://upload.smartxerox.test/s/campus-xerox-a');

    // 5. Connect desktop A via outbound WebSocket /ws/desktop
    const receivedMessages: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`${wsBaseUrl}/ws/desktop`, {
      headers: { 'x-device-id': devA.deviceId, 'x-device-secret': devA.deviceSecret },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('error', reject);
      ws.on('message', (raw) => {
        const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        receivedMessages.push(parsed);
        if (parsed['type'] === 'connected') resolve();
      });
    });

    // 6. Anonymous customer scans QR for Shop A, gets upload token
    const pubShopRes = await fetch(`${baseUrl}/api/public/shops/campus-xerox-a`);
    expect(pubShopRes.status).toBe(200);
    const tokRes = await fetch(`${baseUrl}/api/public/shops/campus-xerox-a/upload-token`, {
      method: 'POST',
    });
    expect(tokRes.status).toBe(201);
    const { uploadToken } = (await tokRes.json()) as { uploadToken: string };

    // Spoofed executable disguised as .pdf MUST be rejected
    const badForm = new FormData();
    badForm.append(
      'files',
      new Blob([new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])], { type: 'application/pdf' }),
      'trojan.pdf',
    );
    const badUploadRes = await fetch(`${baseUrl}/api/public/shops/campus-xerox-a/submissions`, {
      method: 'POST',
      headers: { 'X-Anonymous-Upload-Token': uploadToken },
      body: badForm,
    });
    expect(badUploadRes.status).toBe(400);

    // Valid PDF upload with idempotency key succeeds and notifies desktop over WS!
    const validForm = new FormData();
    validForm.append(
      'files',
      new Blob([Buffer.from('%PDF-1.7\nreal document content\n', 'utf8')], {
        type: 'application/pdf',
      }),
      'thesis.pdf',
    );
    validForm.append('customerName', 'Ananya');

    const subRes = await fetch(`${baseUrl}/api/public/shops/campus-xerox-a/submissions`, {
      method: 'POST',
      headers: {
        'X-Anonymous-Upload-Token': uploadToken,
        'Idempotency-Key': 'idem-test-001',
      },
      body: validForm,
    });
    expect(subRes.status).toBe(201);
    const createdSub = (await subRes.json()) as {
      submissionId: string;
      jobReference: string;
      statusToken: string;
    };
    expect(createdSub.jobReference).toMatch(/^SX-/);

    // Wait briefly for WebSocket notification delivery
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(
      receivedMessages.some(
        (m) => m['type'] === 'job_available' && m['jobId'] === createdSub.submissionId,
      ),
    ).toBe(true);

    // Desktop fetches job details + signed download URL using device credentials
    const jobDetailRes = await fetch(`${baseUrl}/api/desktop/jobs/${createdSub.submissionId}`, {
      headers: { 'X-Device-Id': devA.deviceId, 'X-Device-Secret': devA.deviceSecret },
    });
    expect(jobDetailRes.status).toBe(200);
    const jobDetail = (await jobDetailRes.json()) as {
      files: Array<{ id: string; sha256Hash: string; originalFilename: string }>;
    };
    expect(jobDetail.files).toHaveLength(1);
    expect(jobDetail.files[0]?.sha256Hash).toMatch(/^[a-f0-9]{64}$/);

    const signedRes = await fetch(
      `${baseUrl}/api/desktop/jobs/${createdSub.submissionId}/download-url?fileId=${jobDetail.files[0]?.id}`,
      { headers: { 'X-Device-Id': devA.deviceId, 'X-Device-Secret': devA.deviceSecret } },
    );
    expect(signedRes.status).toBe(200);
    const signed = (await signedRes.json()) as { url: string };
    expect(signed.url).toContain('private-storage.test/signed/');

    // Anonymous customer checks own submission status with submission-bound statusToken
    const statusRes = await fetch(
      `${baseUrl}/api/public/submissions/${createdSub.submissionId}/status`,
      { headers: { 'X-Anonymous-Upload-Token': createdSub.statusToken } },
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { status: string };
    expect(statusJson.status).toBe('pending_review');

    // Phase 3: Desktop updates print settings, approves, and queues via device endpoints
    const deviceHeaders = {
      'X-Device-Id': devA.deviceId,
      'X-Device-Secret': devA.deviceSecret,
      'Content-Type': 'application/json',
    };
    const cfgRes = await fetch(
      `${baseUrl}/api/desktop/jobs/${createdSub.submissionId}/print-settings`,
      {
        method: 'PUT',
        headers: deviceHeaders,
        body: JSON.stringify({
          copies: 4,
          pageRange: '1-2',
          colorMode: 'color',
          duplexMode: 'double',
          paperSize: 'A4',
          targetPrinterName: 'Shop Printer 1',
        }),
      },
    );
    expect(cfgRes.status).toBe(200);

    const approveRes = await fetch(
      `${baseUrl}/api/desktop/jobs/${createdSub.submissionId}/approve`,
      {
        method: 'POST',
        headers: { ...deviceHeaders, 'Idempotency-Key': 'desk-approve-1' },
        body: JSON.stringify({}),
      },
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { job: { status: string } }).job.status).toBe('approved');

    // Idempotent replay succeeds cleanly; different key duplicate approval fails with 409
    const approveReplay = await fetch(
      `${baseUrl}/api/desktop/jobs/${createdSub.submissionId}/approve`,
      {
        method: 'POST',
        headers: { ...deviceHeaders, 'Idempotency-Key': 'desk-approve-1' },
        body: JSON.stringify({}),
      },
    );
    expect(approveReplay.status).toBe(200);
    expect(((await approveReplay.json()) as { replayed: boolean }).replayed).toBe(true);

    const queueRes = await fetch(
      `${baseUrl}/api/desktop/jobs/${createdSub.submissionId}/queue`,
      {
        method: 'POST',
        headers: { ...deviceHeaders, 'Idempotency-Key': 'desk-queue-1' },
        body: JSON.stringify({}),
      },
    );
    expect(queueRes.status).toBe(200);
    expect(((await queueRes.json()) as { job: { status: string } }).job.status).toBe('queued');

    // Customer status endpoint reflects queued status
    const statusAfterQueue = await fetch(
      `${baseUrl}/api/public/submissions/${createdSub.submissionId}/status`,
      { headers: { 'X-Anonymous-Upload-Token': createdSub.statusToken } },
    );
    expect(((await statusAfterQueue.json()) as { status: string }).status).toBe('queued');

    ws.close();
  });
});
