import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { loadConfig, type ConfigOverrides } from '../src/config.js';
import { FakeAuthService, FakeCloudRepository, FakeStorageService } from './fakes.js';

export const TEST_SECRET = 'test-only-anonymous-token-secret-32chars!';

export const PDF_BYTES = Buffer.from('%PDF-1.7\n%fake-pdf-body-for-tests\n');
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
export const EXE_BYTES = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);

export interface TestWorld {
  baseUrl: string;
  port: number;
  server: Server;
  repo: FakeCloudRepository;
  storage: FakeStorageService;
  auth: FakeAuthService;
  superAdminId: string;
  adminAId: string;
  adminBId: string;
  shopAId: string;
  shopBId: string;
  superToken: string;
  superNoMfaToken: string;
  adminAToken: string;
  adminBToken: string;
  close(): Promise<void>;
}

export async function createTestWorld(
  overrides: ConfigOverrides = {},
): Promise<TestWorld> {
  const now = new Date().toISOString();
  const repo = new FakeCloudRepository();
  const storage = new FakeStorageService();
  const auth = new FakeAuthService();

  const superAdminId = randomUUID();
  const adminAId = randomUUID();
  const adminBId = randomUUID();
  const shopAId = randomUUID();
  const shopBId = randomUUID();

  await repo.createShopAtomic({
    shop: {
      id: shopAId,
      slug: 'shop-a',
      name: 'Shop A',
      status: 'active',
      config: {},
      createdAt: now,
      updatedAt: now,
    },
    subscription: {
      id: randomUUID(),
      shopId: shopAId,
      status: 'active',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      createdAt: now,
      updatedAt: now,
    },
    audit: null,
  });
  await repo.createShopAtomic({
    shop: {
      id: shopBId,
      slug: 'shop-b',
      name: 'Shop B',
      status: 'active',
      config: {},
      createdAt: now,
      updatedAt: now,
    },
    subscription: {
      id: randomUUID(),
      shopId: shopBId,
      status: 'active',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      createdAt: now,
      updatedAt: now,
    },
    audit: null,
  });

  await repo.createUserAccount({
    id: superAdminId,
    email: 'super@smart-xerox.test',
    role: 'SUPER_ADMIN',
    shopId: null,
    status: 'active',
    mfaEnrolled: true,
    createdAt: now,
    updatedAt: now,
  });
  await repo.createUserAccount({
    id: adminAId,
    email: 'admin-a@shop-a.test',
    role: 'ADMIN',
    shopId: shopAId,
    status: 'active',
    mfaEnrolled: false,
    createdAt: now,
    updatedAt: now,
  });
  await repo.createUserAccount({
    id: adminBId,
    email: 'admin-b@shop-b.test',
    role: 'ADMIN',
    shopId: shopBId,
    status: 'active',
    mfaEnrolled: false,
    createdAt: now,
    updatedAt: now,
  });

  auth.registerUser({ id: superAdminId, email: 'super@smart-xerox.test', password: 'super-secret-password' });
  auth.registerUser({ id: adminAId, email: 'admin-a@shop-a.test', password: 'admin-a-password' });
  auth.registerUser({ id: adminBId, email: 'admin-b@shop-b.test', password: 'admin-b-password' });

  const superToken = 'super-token-mfa';
  const superNoMfaToken = 'super-token-no-mfa';
  const adminAToken = 'admin-a-token';
  const adminBToken = 'admin-b-token';
  auth.registerToken(superToken, superAdminId, 'super@smart-xerox.test', true);
  auth.registerToken(superNoMfaToken, superAdminId, 'super@smart-xerox.test', false);
  auth.registerToken(adminAToken, adminAId, 'admin-a@shop-a.test', false);
  auth.registerToken(adminBToken, adminBId, 'admin-b@shop-b.test', false);

  const config = loadConfig(
    { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
    {
      anonymousUploadTokenSecret: TEST_SECRET,
      publicRateLimitPerMinute: 100_000,
      adminRateLimitPerMinute: 100_000,
      ...overrides,
    },
  );

  const { app, hub } = createApp({ config, repo, storage, auth, provisioning: auth });
  const server = createServer(app);
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    server,
    repo,
    storage,
    auth,
    superAdminId,
    adminAId,
    adminBId,
    shopAId,
    shopBId,
    superToken,
    superNoMfaToken,
    adminAToken,
    adminBToken,
    async close() {
      await hub.close().catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function issueUploadToken(world: TestWorld, slug = 'shop-a'): Promise<string> {
  const res = await fetch(`${world.baseUrl}/api/public/shops/${slug}/upload-token`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(`upload-token failed: ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as { uploadToken: string };
  return body.uploadToken;
}

export interface SubmitFile {
  bytes: Buffer;
  filename: string;
  mimeType: string;
}

export async function submitFiles(
  world: TestWorld,
  input: {
    slug?: string;
    token?: string;
    files: SubmitFile[];
    idempotencyKey?: string;
    customerName?: string;
  },
): Promise<Response> {
  const form = new FormData();
  if (input.customerName) form.append('customerName', input.customerName);
  for (const file of input.files) {
    form.append('files', new Blob([file.bytes], { type: file.mimeType }), file.filename);
  }
  const headers: Record<string, string> = {};
  if (input.token) headers['x-anonymous-upload-token'] = input.token;
  if (input.idempotencyKey) headers['idempotency-key'] = input.idempotencyKey;
  return fetch(`${world.baseUrl}/api/public/shops/${input.slug ?? 'shop-a'}/submissions`, {
    method: 'POST',
    headers,
    body: form,
  });
}

export async function adminFetch(
  world: TestWorld,
  path: string,
  input: { token?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  if (input.token) headers['authorization'] = `Bearer ${input.token}`;
  const init: RequestInit = { method: input.method ?? 'GET', headers };
  if (input.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(input.body);
  }
  return fetch(`${world.baseUrl}${path}`, init);
}

/** Creates a job through the public API and returns its parsed body. */
export async function createJobViaApi(
  world: TestWorld,
  opts: { slug?: string; idempotencyKey?: string } = {},
): Promise<{ submissionId: string; jobReference: string; statusToken: string }> {
  const token = await issueUploadToken(world, opts.slug ?? 'shop-a');
  const res = await submitFiles(world, {
    slug: opts.slug ?? 'shop-a',
    token,
    files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    idempotencyKey: opts.idempotencyKey,
  });
  if (!res.ok) {
    throw new Error(`create job failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as {
    submissionId: string;
    jobReference: string;
    statusToken: string;
  };
}
