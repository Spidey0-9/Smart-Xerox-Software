-- Migration 003: Persistent local print queue for approved jobs
-- Enforces unique job_id and approval_idempotency_key at the database level
-- so approved jobs can never be queued twice across retries or app restarts.

CREATE TABLE IF NOT EXISTS print_queue (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  queue_position INTEGER NOT NULL UNIQUE CHECK (queue_position >= 1),
  approved_at TEXT NOT NULL,
  queued_at TEXT NOT NULL,
  approval_idempotency_key TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_print_queue_position ON print_queue(queue_position ASC);
