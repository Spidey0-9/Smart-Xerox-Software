# Supabase PostgreSQL Migrations

Apply migrations in chronological order against your Supabase PostgreSQL instance (via Supabase CLI `supabase db push` or the SQL editor):

1. `20260101000000_phase2_foundation.sql` — Creates multi-tenant tables (`shops`, `user_accounts`, `subscriptions`, `registered_devices`, `print_jobs`, `job_files`, `print_settings`, `print_attempts`, `job_events`, `audit_logs`), strict role-to-shop binding constraints (`SUPER_ADMIN` platform-wide, `ADMIN` single-shop), atomic transactional RPC functions (`create_shop_atomic`, `create_submission_atomic`, `transition_job_atomic`), default-deny Row-Level Security (RLS), and the private `customer-documents` Storage bucket (`public = false`).

Local desktop SQLite migrations live separately in `apps/desktop/src/main/database/migrations/`.
