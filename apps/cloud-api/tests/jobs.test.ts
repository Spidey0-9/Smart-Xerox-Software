import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminFetch, createJobViaApi, createTestWorld, type TestWorld } from './helpers.js';

let world: TestWorld;

beforeAll(async () => {
  world = await createTestWorld();
});
afterAll(async () => {
  await world.close();
});

async function postJob(
  path: string,
  opts: { token?: string; body?: unknown; key?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.key) headers['idempotency-key'] = opts.key;
  return adminFetch(world, path, {
    token: opts.token ?? world.adminAToken,
    method: 'POST',
    body: opts.body ?? {},
    headers,
  });
}

describe('job lifecycle', () => {
  it('approval is separate from queueing: queue from pending_review is rejected', async () => {
    const job = await createJobViaApi(world);
    const queueEarly = await postJob(`/api/admin/jobs/${job.submissionId}/queue`);
    expect(queueEarly.status).toBe(409);

    const approve = await postJob(`/api/admin/jobs/${job.submissionId}/approve`, { key: 'approve-1' });
    expect(approve.status).toBe(200);
    const approveBody = (await approve.json()) as { job: { status: string } };
    // Approved only — not yet queued or printing.
    expect(approveBody.job.status).toBe('approved');

    const queue = await postJob(`/api/admin/jobs/${job.submissionId}/queue`, { key: 'queue-1' });
    expect(queue.status).toBe(200);
    const queueBody = (await queue.json()) as { job: { status: string } };
    expect(queueBody.job.status).toBe('queued');
  });

  it('idempotent approve replay returns the same job without re-transitioning', async () => {
    const job = await createJobViaApi(world);
    const first = await postJob(`/api/admin/jobs/${job.submissionId}/approve`, { key: 'approve-replay' });
    expect(first.status).toBe(200);
    const second = await postJob(`/api/admin/jobs/${job.submissionId}/approve`, { key: 'approve-replay' });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { replayed: boolean; job: { status: string; version: number } };
    expect(secondBody.replayed).toBe(true);
    expect(secondBody.job.status).toBe('approved');
  });

  it('rejecting a job is terminal', async () => {
    const job = await createJobViaApi(world);
    const reject = await postJob(`/api/admin/jobs/${job.submissionId}/reject`, {
      body: { reason: 'File is unreadable' },
    });
    expect(reject.status).toBe(200);
    const approve = await postJob(`/api/admin/jobs/${job.submissionId}/approve`);
    expect(approve.status).toBe(409);
  });

  it('reject requires a reason', async () => {
    const job = await createJobViaApi(world);
    const res = await postJob(`/api/admin/jobs/${job.submissionId}/reject`, { body: {} });
    expect(res.status).toBe(400);
  });

  it('printing requires an idempotency key and creates exactly one attempt on replay', async () => {
    const job = await createJobViaApi(world);
    await postJob(`/api/admin/jobs/${job.submissionId}/approve`, { key: `appr-${job.submissionId}` });
    await postJob(`/api/admin/jobs/${job.submissionId}/queue`, { key: `q-${job.submissionId}` });

    const missingKey = await postJob(`/api/admin/jobs/${job.submissionId}/printing`, {
      body: { printerName: 'HP LaserJet' },
    });
    expect(missingKey.status).toBe(400);

    const first = await postJob(`/api/admin/jobs/${job.submissionId}/printing`, {
      body: { printerName: 'HP LaserJet' },
      key: 'print-attempt-1',
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { job: { status: string } };
    expect(firstBody.job.status).toBe('printing');

    const replay = await postJob(`/api/admin/jobs/${job.submissionId}/printing`, {
      body: { printerName: 'HP LaserJet' },
      key: 'print-attempt-1',
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { replayed: boolean };
    expect(replayBody.replayed).toBe(true);

    const attempts = await world.repo.listPrintAttempts(job.submissionId);
    expect(attempts).toHaveLength(1);

    const complete = await postJob(`/api/admin/jobs/${job.submissionId}/complete`, {
      body: { attemptId: attempts[0]?.id },
      key: 'complete-1',
    });
    expect(complete.status).toBe(200);
    const completeBody = (await complete.json()) as { job: { status: string } };
    expect(completeBody.job.status).toBe('completed');
    const afterAttempts = await world.repo.listPrintAttempts(job.submissionId);
    expect(afterAttempts[0]?.submissionStatus).toBe('confirmed_completed');
    expect(afterAttempts[0]?.confirmedCompletedAt).toBeTruthy();

    const again = await postJob(`/api/admin/jobs/${job.submissionId}/complete`, { key: 'complete-2' });
    expect(again.status).toBe(409);
  });

  it('failed jobs can be re-queued', async () => {
    const job = await createJobViaApi(world);
    await postJob(`/api/admin/jobs/${job.submissionId}/approve`, { key: `appr-f-${job.submissionId}` });
    await postJob(`/api/admin/jobs/${job.submissionId}/queue`, { key: `q-f-${job.submissionId}` });
    const fail = await postJob(`/api/admin/jobs/${job.submissionId}/fail`, {
      body: { reason: 'Paper jam', printerName: 'HP LaserJet' },
      key: `fail-${job.submissionId}`,
    });
    expect(fail.status).toBe(200);

    const requeue = await postJob(`/api/admin/jobs/${job.submissionId}/queue`, {
      key: `rq-${job.submissionId}`,
    });
    expect(requeue.status).toBe(200);
    const body = (await requeue.json()) as { job: { status: string } };
    expect(body.job.status).toBe('queued');
  });

  it('updates print settings only while the job is editable', async () => {
    const job = await createJobViaApi(world);
    const ok = await adminFetch(world, `/api/admin/jobs/${job.submissionId}/print-settings`, {
      token: world.adminAToken,
      method: 'PUT',
      body: {
        copies: 3,
        pageRange: '1-4',
        colorMode: 'bw',
        duplexMode: 'double',
        paperSize: 'A4',
        targetPrinterName: 'HP LaserJet',
      },
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { printSettings: { copies: number } };
    expect(okBody.printSettings.copies).toBe(3);

    await postJob(`/api/admin/jobs/${job.submissionId}/reject`, { body: { reason: 'No' } });
    const terminal = await adminFetch(world, `/api/admin/jobs/${job.submissionId}/print-settings`, {
      token: world.adminAToken,
      method: 'PUT',
      body: {
        copies: 1,
        pageRange: 'all',
        colorMode: 'bw',
        duplexMode: 'single',
        paperSize: 'A4',
        targetPrinterName: null,
      },
    });
    expect(terminal.status).toBe(409);
  });

  it('issues short-lived signed download URLs for previews', async () => {
    const job = await createJobViaApi(world);
    const files = await world.repo.listJobFiles(job.submissionId);
    const file = files[0] as NonNullable<(typeof files)[number]>;
    const res = await adminFetch(
      world,
      `/api/admin/jobs/${job.submissionId}/files/${file.id}/download-url`,
      { token: world.adminAToken },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; expiresAt: string };
    expect(body.url).toContain('fake-storage.test');
    expect(body.expiresAt).toBeTruthy();

    const crossShop = await adminFetch(
      world,
      `/api/admin/jobs/${job.submissionId}/files/${file.id}/download-url`,
      { token: world.adminBToken },
    );
    expect(crossShop.status).toBe(404);
  });

  it('forces job listings to the admin shop and rejects widening', async () => {
    await createJobViaApi(world);
    const own = await adminFetch(world, '/api/admin/jobs', { token: world.adminAToken });
    expect(own.status).toBe(200);
    const widened = await adminFetch(world, `/api/admin/jobs?shopId=${world.shopBId}`, {
      token: world.adminAToken,
    });
    expect(widened.status).toBe(403);
  });

  it('validates status filter values', async () => {
    const res = await adminFetch(world, '/api/admin/jobs?status=bogus', { token: world.adminAToken });
    expect(res.status).toBe(400);
  });
});
