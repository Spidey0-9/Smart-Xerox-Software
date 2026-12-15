import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAnonymousUploadToken } from '@smart-xerox/authz';
import { EXE_BYTES, PDF_BYTES, PNG_BYTES, createTestWorld, issueUploadToken, submitFiles, type TestWorld } from './helpers.js';
import { TEST_SECRET } from './helpers.js';

let world: TestWorld;

beforeAll(async () => {
  world = await createTestWorld();
});
afterAll(async () => {
  await world.close();
});

describe('anonymous submissions', () => {
  it('creates a pending_review job from an anonymous upload token and stores files privately', async () => {
    const token = await issueUploadToken(world);
    const res = await submitFiles(world, {
      token,
      customerName: 'Walk-in customer',
      files: [
        { bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' },
        { bytes: PNG_BYTES, filename: 'id.png', mimeType: 'image/png' },
      ],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      submissionId: string;
      jobReference: string;
      status: string;
      statusToken: string;
    };
    expect(body.status).toBe('pending_review');
    expect(body.jobReference).toMatch(/^SX-/);
    expect(body.statusToken).toBeTruthy();

    const job = await world.repo.getJobById(body.submissionId);
    expect(job?.status).toBe('pending_review');
    expect(job?.shopId).toBe(world.shopAId);

    const files = await world.repo.listJobFiles(body.submissionId);
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect(file.storageObjectPath.startsWith(`${world.shopAId}/${body.submissionId}/`)).toBe(true);
      expect(world.storage.objects.has(file.storageObjectPath)).toBe(true);
    }
    const settings = await world.repo.getPrintSettings(body.submissionId);
    expect(settings?.copies).toBe(1);

    // Submission audit event persisted for the anonymous upload.
    expect(world.repo.audit.some((e) => e.action === 'anonymous-upload.create' && e.targetId === body.submissionId)).toBe(
      true,
    );

    // Status token bound to this submission can read its status...
    const statusRes = await fetch(`${world.baseUrl}/api/public/submissions/${body.submissionId}/status`, {
      headers: { 'x-anonymous-upload-token': body.statusToken },
    });
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { status: string };
    expect(statusBody.status).toBe('pending_review');

    // ...but the pre-upload token (no submission binding) cannot.
    const denied = await fetch(`${world.baseUrl}/api/public/submissions/${body.submissionId}/status`, {
      headers: { 'x-anonymous-upload-token': token },
    });
    expect(denied.status).toBe(403);
  });

  it('rejects invalid upload tokens', async () => {
    const res = await submitFiles(world, {
      token: 'v1.forged.invalid-signature',
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects expired upload tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = issueAnonymousUploadToken(TEST_SECRET, {
      shopId: world.shopAId,
      ttlSeconds: 600,
      nowSeconds: now - 1200,
    });
    const res = await submitFiles(world, {
      token,
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects a token bound to another shop (cross-shop)', async () => {
    const tokenForB = await issueUploadToken(world, 'shop-b');
    const res = await submitFiles(world, {
      slug: 'shop-a',
      token: tokenForB,
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('TOKEN_SCOPE_MISMATCH');
  });

  it('rejects submissions to suspended shops and unknown shops', async () => {
    await world.repo.updateShop(world.shopAId, { status: 'suspended' });
    try {
      const tokenRes = await fetch(`${world.baseUrl}/api/public/shops/shop-a/upload-token`, { method: 'POST' });
      expect(tokenRes.status).toBe(403);

      const token = issueAnonymousUploadToken(TEST_SECRET, { shopId: world.shopAId });
      const res = await submitFiles(world, {
        token,
        files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('SHOP_NOT_ACTIVE');
    } finally {
      await world.repo.updateShop(world.shopAId, { status: 'active' });
    }

    const missing = await fetch(`${world.baseUrl}/api/public/shops/no-such-shop/upload-token`, {
      method: 'POST',
    });
    expect(missing.status).toBe(404);
  });

  it('rejects spoofed and unsupported files by binary signature', async () => {
    const token = await issueUploadToken(world);
    const spoofed = await submitFiles(world, {
      token,
      files: [{ bytes: EXE_BYTES, filename: 'invoice.pdf', mimeType: 'application/pdf' }],
    });
    expect(spoofed.status).toBe(400);

    const token2 = await issueUploadToken(world);
    const exe = await submitFiles(world, {
      token: token2,
      files: [{ bytes: EXE_BYTES, filename: 'script.exe', mimeType: 'application/octet-stream' }],
    });
    expect(exe.status).toBe(400);

    const token3 = await issueUploadToken(world);
    const mimeMismatch = await submitFiles(world, {
      token: token3,
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'image/png' }],
    });
    expect(mimeMismatch.status).toBe(400);
  });

  it('requires a token and at least one file', async () => {
    const noToken = await submitFiles(world, {
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(noToken.status).toBe(400);

    const token = await issueUploadToken(world);
    const form = new FormData();
    const noFiles = await fetch(`${world.baseUrl}/api/public/shops/shop-a/submissions`, {
      method: 'POST',
      headers: { 'x-anonymous-upload-token': token },
      body: form,
    });
    expect(noFiles.status).toBe(400);
  });

  it('deduplicates submissions by Idempotency-Key', async () => {
    const key = 'submission-key-001';
    const token1 = await issueUploadToken(world);
    const first = await submitFiles(world, {
      token: token1,
      idempotencyKey: key,
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { submissionId: string };
    const objectCountAfterFirst = world.storage.objects.size;

    const token2 = await issueUploadToken(world);
    const second = await submitFiles(world, {
      token: token2,
      idempotencyKey: key,
      files: [{ bytes: PDF_BYTES, filename: 'doc.pdf', mimeType: 'application/pdf' }],
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { submissionId: string; replayed: boolean };
    expect(secondBody.replayed).toBe(true);
    expect(secondBody.submissionId).toBe(firstBody.submissionId);
    expect(world.storage.objects.size).toBe(objectCountAfterFirst);
  });

  it('does not expose administrative endpoints to anonymous principals', async () => {
    const token = await issueUploadToken(world);
    const res = await fetch(`${world.baseUrl}/api/admin/shops`, {
      headers: { authorization: `Bearer ${token}`, 'x-anonymous-upload-token': token },
    });
    expect(res.status).toBe(401);
  });
});

describe('upload size limits', () => {
  let smallWorld: TestWorld;
  beforeAll(async () => {
    smallWorld = await createTestWorld({ maxUploadFileSizeBytes: 1024 });
  });
  afterAll(async () => {
    await smallWorld.close();
  });

  it('rejects files larger than the configured limit', async () => {
    const token = await issueUploadToken(smallWorld);
    const bigPdf = Buffer.concat([PDF_BYTES, Buffer.alloc(4096, 0x61)]);
    const res = await submitFiles(smallWorld, {
      token,
      files: [{ bytes: bigPdf, filename: 'big.pdf', mimeType: 'application/pdf' }],
    });
    expect([400, 413]).toContain(res.status);
  });
});
