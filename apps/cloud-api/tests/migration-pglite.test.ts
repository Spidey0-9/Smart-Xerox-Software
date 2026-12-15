import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Executes the Phase 2 migration against a real PostgreSQL engine
 * (PGlite/WebAssembly) with minimal Supabase stubs (roles + storage
 * schema), verifying tables, constraints, indexes, RLS posture, the
 * private bucket row, and the atomic RPCs end-to-end.
 *
 * This does NOT replace a hosted/local Supabase run (Docker Desktop is
 * unavailable in the Phase 3 dev environment — see docs/phase3-integration.md),
 * but it executes the exact migration SQL on a real Postgres.
 */

const MIGRATION_PATH = new URL(
  '../../../supabase/migrations/20260101000000_phase2_foundation.sql',
  import.meta.url,
);

let db: PGlite;

async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await db.query<T>(sql, params);
  return result.rows;
}

beforeAll(async () => {
  db = new PGlite();
  // Supabase stubs: roles + storage schema used by the migration.
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (
      id text PRIMARY KEY,
      name text NOT NULL,
      public boolean NOT NULL DEFAULT false
    );
  `);
  let sql = readFileSync(MIGRATION_PATH, 'utf8');
  // gen_random_uuid() is core PostgreSQL >= 13; drop the extension line
  // only if this engine build lacks the pgcrypto contrib module.
  try {
    await db.exec('CREATE EXTENSION IF NOT EXISTS pgcrypto;');
  } catch {
    sql = sql.replace(/create extension if not exists pgcrypto;/i, '-- pgcrypto unavailable in this engine; gen_random_uuid() is core');
  }
  await db.exec(sql);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

describe('Phase 2 migration on a real PostgreSQL engine', () => {
  it('creates all ten tables', async () => {
    const rows = await query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    expect(rows.map((r) => r.tablename)).toEqual([
      'audit_logs',
      'job_events',
      'job_files',
      'print_attempts',
      'print_jobs',
      'print_settings',
      'registered_devices',
      'shops',
      'subscriptions',
      'user_accounts',
    ]);
  });

  it('enables RLS on every table with no permissive anon/authenticated policies', async () => {
    const rls = await query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`,
    );
    expect(rls.length).toBe(10);
    for (const row of rls) {
      expect(row.relrowsecurity, row.relname).toBe(true);
    }
    const policies = await query(
      `SELECT * FROM pg_policies WHERE schemaname = 'public'`,
    );
    expect(policies).toHaveLength(0);
  });

  it('creates the private storage bucket', async () => {
    const rows = await query<{ id: string; public: boolean }>(
      `SELECT id, public FROM storage.buckets WHERE id = 'customer-documents'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.public).toBe(false);
  });

  it('creates the expected indexes and constraints', async () => {
    const indexes = await query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
    );
    const names = indexes.map((r) => r.indexname);
    for (const expected of [
      'uq_print_jobs_shop_idempotency',
      'uq_job_events_job_idempotency',
      'idx_print_jobs_shop_status_created',
      'idx_job_files_job_id',
      'idx_audit_logs_shop_created',
    ]) {
      expect(names).toContain(expected);
    }
    // Unique constraints
    const uniques = await query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE contype = 'u' AND connamespace = 'public'::regnamespace`,
    );
    const uniqueNames = uniques.map((r) => r.conname);
    expect(uniqueNames).toContain('shops_slug_key');
    expect(uniqueNames).toContain('print_jobs_job_reference_key');
  });

  it('rejects invalid status checks and bad role/shop bindings', async () => {
    await expect(
      db.query(
        `INSERT INTO public.shops (slug, name, status) VALUES ('bad-shop', 'Bad', 'bogus')`,
      ),
    ).rejects.toThrow();
    // ADMIN without shop_id must fail the binding check.
    await expect(
      db.query(
        `INSERT INTO public.user_accounts (id, email, role, shop_id) VALUES ($1, 'a@b.c', 'ADMIN', NULL)`,
        [randomUUID()],
      ),
    ).rejects.toThrow();
    // SUPER_ADMIN with a shop_id must fail the binding check.
    const shopRows = await query<{ id: string }>(
      `SELECT id FROM public.shops LIMIT 1`,
    );
    if (shopRows[0]) {
      await expect(
        db.query(
          `INSERT INTO public.user_accounts (id, email, role, shop_id) VALUES ($1, 's@b.c', 'SUPER_ADMIN', $2)`,
          [randomUUID(), shopRows[0].id],
        ),
      ).rejects.toThrow();
    }
  });

  it('runs create_shop_atomic, create_submission_atomic and transition_job_atomic with idempotency', async () => {
    const shopId = randomUUID();
    const slug = `pglite-${randomUUID().slice(0, 8)}`;
    const shopRows = await query<{ result: unknown }>(
      `SELECT public.create_shop_atomic($1::uuid, $2, 'PGlite Shop', '{}'::jsonb, $3::uuid, 'trial', NULL) AS result`,
      [shopId, slug, randomUUID()],
    );
    expect((shopRows[0]?.result as { slug: string }).slug).toBe(slug);
    const sub = await query(
      `SELECT status FROM public.subscriptions WHERE shop_id = $1`,
      [shopId],
    );
    expect(sub[0]).toMatchObject({ status: 'trial' });
    // Duplicate slug must fail.
    await expect(
      db.query(`INSERT INTO public.shops (slug, name) VALUES ($1, 'Dup')`, [slug]),
    ).rejects.toThrow();

    const jobId = randomUUID();
    const fileId = randomUUID();
    const jobJson = JSON.stringify({
      id: jobId,
      shop_id: shopId,
      job_reference: `SX-PGLITE-${randomUUID().slice(0, 6)}`,
      customer_name: 'Test Customer',
      customer_phone: '',
      status: 'pending_review',
      idempotency_key: 'pglite-submission-1',
    });
    const filesJson = JSON.stringify([
      {
        id: fileId,
        original_filename: 'doc.pdf',
        mime_type: 'application/pdf',
        file_size_bytes: 123,
        page_count: '',
        sha256_hash: 'a'.repeat(64),
        storage_object_path: `${shopId}/${jobId}/${fileId}/doc.pdf`,
      },
    ]);
    const settingsJson = JSON.stringify({
      copies: 2,
      page_range: 'all',
      color_mode: 'color',
      duplex_mode: 'single',
      paper_size: 'A4',
      target_printer_name: '',
    });
    const eventsJson = JSON.stringify([
      { from_status: '', to_status: 'uploaded', actor: 'anonymous', note: '', idempotency_key: '' },
      { from_status: 'uploaded', to_status: 'pending_review', actor: 'anonymous', note: '', idempotency_key: '' },
    ]);
    const auditJson = JSON.stringify({
      actor_user_id: 'anonymous',
      actor_role: 'ANONYMOUS',
      shop_id: shopId,
      action: 'anonymous-upload.create',
      target_type: 'print_job',
      target_id: jobId,
      metadata: { fileCount: 1 },
    });
    const created = await query<{ result: { job_id: string; replayed: boolean } }>(
      `SELECT public.create_submission_atomic($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb) AS result`,
      [jobJson, filesJson, settingsJson, eventsJson, auditJson],
    );
    expect(created[0]?.result.replayed).toBe(false);
    expect(created[0]?.result.job_id).toBe(jobId);

    // Idempotent replay returns the same job.
    const replay = await query<{ result: { job_id: string; replayed: boolean } }>(
      `SELECT public.create_submission_atomic($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb) AS result`,
      [jobJson, filesJson, settingsJson, eventsJson, auditJson],
    );
    expect(replay[0]?.result).toMatchObject({ job_id: jobId, replayed: true });

    // Valid transition pending_review -> approved with idempotency key.
    const approved = await query<{ result: { job: { status: string }; replayed: boolean } }>(
      `SELECT public.transition_job_atomic($1::uuid, 'pending_review', 'approved', 'admin-1', '', 'approve-key-1', NULL, NULL, NULL, NULL, NULL) AS result`,
      [jobId],
    );
    expect(approved[0]?.result.job.status).toBe('approved');
    // Replay with same key: no error, replayed flag set.
    const approveReplay = await query<{ result: { job: { status: string }; replayed: boolean } }>(
      `SELECT public.transition_job_atomic($1::uuid, 'pending_review', 'approved', 'admin-1', '', 'approve-key-1', NULL, NULL, NULL, NULL, NULL) AS result`,
      [jobId],
    );
    expect(approveReplay[0]?.result.replayed).toBe(true);
    // Stale expected-status transition without the key must conflict.
    await expect(
      db.query(
        `SELECT public.transition_job_atomic($1::uuid, 'pending_review', 'approved', 'admin-1', '', 'approve-key-2', NULL, NULL, NULL, NULL, NULL)`,
        [jobId],
      ),
    ).rejects.toThrow(/STATUS_CONFLICT/);
    // Audit row from submission exists.
    const audits = await query(
      `SELECT action FROM public.audit_logs WHERE shop_id = $1`,
      [shopId],
    );
    expect(audits.some((a) => (a as { action: string }).action === 'anonymous-upload.create')).toBe(true);
  }, 60_000);
});
