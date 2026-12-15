-- Migration 002: Persisted cloud station pairing & registered device credentials
-- Keeps device authentication state separate from general display settings.

CREATE TABLE IF NOT EXISTS cloud_device_sessions (
  id TEXT PRIMARY KEY CHECK (id = 'primary'),
  cloud_api_url TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  shop_name TEXT NOT NULL,
  shop_slug TEXT NOT NULL,
  upload_url TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_secret TEXT NOT NULL,
  admin_email TEXT,
  last_synced_at TEXT,
  updated_at TEXT NOT NULL
);
