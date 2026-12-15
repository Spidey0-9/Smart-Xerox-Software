-- Migration 001: Initial local desktop persistence schema for Smart Xerox
-- Covers received jobs, files, print configurations, print attempts,
-- status event history, detected printers, settings, and cloud sync queue.

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  job_reference TEXT NOT NULL UNIQUE,
  customer_name TEXT,
  customer_phone TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'uploaded',
      'pending_review',
      'approved',
      'rejected',
      'queued',
      'printing',
      'completed',
      'failed'
    )
  ),
  rejection_reason TEXT,
  sync_status TEXT NOT NULL DEFAULT 'synced' CHECK (
    sync_status IN ('pending', 'synced', 'failed')
  ),
  cloud_updated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_files (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes >= 0),
  page_count INTEGER,
  sha256_hash TEXT,
  storage_object_path TEXT,
  local_file_path TEXT,
  download_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    download_status IN ('pending', 'downloading', 'downloaded', 'failed', 'expired')
  ),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_configs (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1 AND copies <= 999),
  page_range TEXT NOT NULL DEFAULT 'all',
  color_mode TEXT NOT NULL DEFAULT 'bw' CHECK (color_mode IN ('bw', 'color')),
  duplex_mode TEXT NOT NULL DEFAULT 'single' CHECK (duplex_mode IN ('single', 'double')),
  paper_size TEXT NOT NULL DEFAULT 'A4' CHECK (paper_size IN ('A4', 'A3', 'Letter', 'Legal')),
  target_printer_name TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  idempotency_key TEXT NOT NULL UNIQUE,
  printer_name TEXT NOT NULL,
  submission_status TEXT NOT NULL CHECK (
    submission_status IN (
      'submitting',
      'submitted_to_spooler',
      'spooling',
      'printing',
      'confirmed_completed',
      'failed'
    )
  ),
  spooler_job_id TEXT,
  spooler_status TEXT,
  error_message TEXT,
  submitted_at TEXT NOT NULL,
  confirmed_completed_at TEXT,
  UNIQUE (job_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS job_status_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  from_status TEXT CHECK (
    from_status IS NULL OR from_status IN (
      'uploaded',
      'pending_review',
      'approved',
      'rejected',
      'queued',
      'printing',
      'completed',
      'failed'
    )
  ),
  to_status TEXT NOT NULL CHECK (
    to_status IN (
      'uploaded',
      'pending_review',
      'approved',
      'rejected',
      'queued',
      'printing',
      'completed',
      'failed'
    )
  ),
  actor TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS printers (
  name TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (
    status IN ('online', 'offline', 'busy', 'error', 'unknown')
  ),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  is_online INTEGER NOT NULL DEFAULT 0 CHECK (is_online IN (0, 1)),
  capabilities_json TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_queue (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created_at ON jobs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_files_job_id ON job_files(job_id);
CREATE INDEX IF NOT EXISTS idx_print_attempts_job_id ON print_attempts(job_id);
CREATE INDEX IF NOT EXISTS idx_job_status_events_job_id ON job_status_events(job_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_sync_queue_created_at ON sync_queue(created_at ASC);
