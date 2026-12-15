-- Migration: 20260101000000_phase2_foundation
-- Smart Xerox Phase 2 cloud schema: multi-tenant shops, admin accounts,
-- subscriptions, registered desktop devices, print jobs and audit trail.
--
-- Access model:
--   * Row Level Security is enabled on every table.
--   * No policies are granted to `anon` or `authenticated`: direct
--     PostgREST access by browsers/desktops to administrative records is
--     denied by default. All access goes through apps/cloud-api, which
--     authenticates with the server-only service_role key and enforces
--     @smart-xerox/authz server-side on every request.
--   * The customer-documents Storage bucket is private; objects are only
--     reachable through short-lived signed URLs minted by the cloud API.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- shops
-- ---------------------------------------------------------------------------
create table if not exists public.shops (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name       text not null check (char_length(btrim(name)) > 0),
  status     text not null default 'active'
             check (status in ('active', 'suspended', 'deactivated')),
  config     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- user_accounts (one row per Supabase Auth user; ADMIN bound to one shop,
-- SUPER_ADMIN platform-wide with shop_id null)
-- ---------------------------------------------------------------------------
create table if not exists public.user_accounts (
  id           uuid primary key,
  email        text not null unique,
  role         text not null check (role in ('SUPER_ADMIN', 'ADMIN')),
  shop_id      uuid references public.shops (id) on delete restrict,
  status       text not null default 'active'
               check (status in ('pending', 'active', 'deactivated', 'suspended')),
  mfa_enrolled boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (
    (role = 'ADMIN' and shop_id is not null)
    or (role = 'SUPER_ADMIN' and shop_id is null)
  )
);
create index if not exists idx_user_accounts_shop_id on public.user_accounts (shop_id);

-- ---------------------------------------------------------------------------
-- subscriptions (current licensing row per shop)
-- ---------------------------------------------------------------------------
create table if not exists public.subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  shop_id              uuid not null unique references public.shops (id) on delete cascade,
  status               text not null default 'trial'
                       check (status in ('trial', 'active', 'past_due', 'suspended', 'cancelled', 'expired')),
  current_period_start timestamptz,
  current_period_end   timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- registered_devices (desktop identities; only a secret hash is stored)
-- ---------------------------------------------------------------------------
create table if not exists public.registered_devices (
  id                uuid primary key default gen_random_uuid(),
  shop_id           uuid not null references public.shops (id) on delete cascade,
  user_account_id   uuid not null references public.user_accounts (id) on delete restrict,
  device_name       text not null check (char_length(btrim(device_name)) > 0),
  device_secret_hash text not null,
  status            text not null default 'active' check (status in ('active', 'revoked')),
  last_seen_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  revoked_at        timestamptz,
  check ((status = 'revoked' and revoked_at is not null) or (status = 'active'))
);
create index if not exists idx_registered_devices_shop_id
  on public.registered_devices (shop_id);

-- ---------------------------------------------------------------------------
-- print_jobs
-- ---------------------------------------------------------------------------
create table if not exists public.print_jobs (
  id              uuid primary key default gen_random_uuid(),
  shop_id         uuid not null references public.shops (id) on delete cascade,
  job_reference   text not null unique,
  customer_name   text,
  customer_phone  text,
  status          text not null default 'uploaded'
                  check (status in (
                    'uploaded', 'pending_review', 'approved', 'rejected',
                    'queued', 'printing', 'completed', 'failed'
                  )),
  rejection_reason text,
  idempotency_key text,
  version         integer not null default 1 check (version >= 1),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_print_jobs_shop_status_created
  on public.print_jobs (shop_id, status, created_at desc);
create unique index if not exists uq_print_jobs_shop_idempotency
  on public.print_jobs (shop_id, idempotency_key)
  where idempotency_key is not null;

-- ---------------------------------------------------------------------------
-- job_files (shop_id denormalised for tenant-isolation queries/RLS)
-- ---------------------------------------------------------------------------
create table if not exists public.job_files (
  id                  uuid primary key default gen_random_uuid(),
  job_id              uuid not null references public.print_jobs (id) on delete cascade,
  shop_id             uuid not null references public.shops (id) on delete cascade,
  original_filename   text not null,
  mime_type           text not null,
  file_size_bytes     bigint not null check (file_size_bytes >= 0),
  page_count          integer,
  sha256_hash         text,
  storage_object_path text not null unique,
  created_at          timestamptz not null default now()
);
create index if not exists idx_job_files_job_id on public.job_files (job_id);
create index if not exists idx_job_files_shop_id on public.job_files (shop_id);

-- ---------------------------------------------------------------------------
-- print_settings (per-job print configuration)
-- ---------------------------------------------------------------------------
create table if not exists public.print_settings (
  job_id              uuid primary key references public.print_jobs (id) on delete cascade,
  shop_id             uuid not null references public.shops (id) on delete cascade,
  copies              integer not null default 1 check (copies >= 1 and copies <= 999),
  page_range          text not null default 'all',
  color_mode          text not null default 'bw' check (color_mode in ('bw', 'color')),
  duplex_mode         text not null default 'single' check (duplex_mode in ('single', 'double')),
  paper_size          text not null default 'A4' check (paper_size in ('A4', 'A3', 'Letter', 'Legal')),
  target_printer_name text,
  updated_at          timestamptz not null default now()
);
create index if not exists idx_print_settings_shop_id on public.print_settings (shop_id);

-- ---------------------------------------------------------------------------
-- print_attempts (spooler submission separated from confirmed completion)
-- ---------------------------------------------------------------------------
create table if not exists public.print_attempts (
  id                      uuid primary key default gen_random_uuid(),
  job_id                  uuid not null references public.print_jobs (id) on delete cascade,
  shop_id                 uuid not null references public.shops (id) on delete cascade,
  attempt_number          integer not null check (attempt_number >= 1),
  idempotency_key         text not null unique,
  printer_name            text not null,
  submission_status       text not null
                          check (submission_status in (
                            'submitting', 'submitted_to_spooler', 'spooling',
                            'printing', 'confirmed_completed', 'failed'
                          )),
  spooler_job_id          text,
  spooler_status          text,
  error_message           text,
  submitted_at            timestamptz not null default now(),
  confirmed_completed_at  timestamptz,
  unique (job_id, attempt_number)
);
create index if not exists idx_print_attempts_job_id on public.print_attempts (job_id);

-- ---------------------------------------------------------------------------
-- job_events (immutable transition history; idempotency anchor)
-- ---------------------------------------------------------------------------
create table if not exists public.job_events (
  id              uuid primary key default gen_random_uuid(),
  job_id          uuid not null references public.print_jobs (id) on delete cascade,
  shop_id         uuid not null references public.shops (id) on delete cascade,
  from_status     text check (from_status is null or from_status in (
                    'uploaded', 'pending_review', 'approved', 'rejected',
                    'queued', 'printing', 'completed', 'failed'
                  )),
  to_status       text not null check (to_status in (
                    'uploaded', 'pending_review', 'approved', 'rejected',
                    'queued', 'printing', 'completed', 'failed', 'acknowledged'
                  )),
  actor           text not null,
  note            text,
  idempotency_key text,
  created_at      timestamptz not null default now()
);
create index if not exists idx_job_events_job_created
  on public.job_events (job_id, created_at asc);
create unique index if not exists uq_job_events_job_idempotency
  on public.job_events (job_id, idempotency_key)
  where idempotency_key is not null;

-- ---------------------------------------------------------------------------
-- audit_logs (append-only administrative + submission audit trail)
-- ---------------------------------------------------------------------------
create table if not exists public.audit_logs (
  id            uuid primary key default gen_random_uuid(),
  actor_user_id text not null,
  actor_role    text not null,
  shop_id       uuid references public.shops (id) on delete set null,
  action        text not null,
  target_type   text not null,
  target_id     text,
  metadata      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists idx_audit_logs_shop_created
  on public.audit_logs (shop_id, created_at desc);
create index if not exists idx_audit_logs_actor_created
  on public.audit_logs (actor_user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_shops_touch on public.shops;
create trigger trg_shops_touch before update on public.shops
  for each row execute function public.touch_updated_at();
drop trigger if exists trg_user_accounts_touch on public.user_accounts;
create trigger trg_user_accounts_touch before update on public.user_accounts
  for each row execute function public.touch_updated_at();
drop trigger if exists trg_subscriptions_touch on public.subscriptions;
create trigger trg_subscriptions_touch before update on public.subscriptions
  for each row execute function public.touch_updated_at();
drop trigger if exists trg_registered_devices_touch on public.registered_devices;
create trigger trg_registered_devices_touch before update on public.registered_devices
  for each row execute function public.touch_updated_at();
drop trigger if exists trg_print_jobs_touch on public.print_jobs;
create trigger trg_print_jobs_touch before update on public.print_jobs
  for each row execute function public.touch_updated_at();
drop trigger if exists trg_print_settings_touch on public.print_settings;
create trigger trg_print_settings_touch before update on public.print_settings
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: enabled everywhere, no anon/authenticated policies.
-- Only service_role (used exclusively by apps/cloud-api) bypasses RLS.
-- ---------------------------------------------------------------------------
alter table public.shops            enable row level security;
alter table public.user_accounts    enable row level security;
alter table public.subscriptions    enable row level security;
alter table public.registered_devices enable row level security;
alter table public.print_jobs       enable row level security;
alter table public.job_files        enable row level security;
alter table public.print_settings   enable row level security;
alter table public.print_attempts   enable row level security;
alter table public.job_events       enable row level security;
alter table public.audit_logs       enable row level security;

revoke all on all tables in schema public from anon, authenticated;
grant all on all tables in schema public to service_role;

-- ---------------------------------------------------------------------------
-- Private Storage bucket for customer documents.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('customer-documents', 'customer-documents', false)
on conflict (id) do update set public = false;

-- Storage objects: deny anon/authenticated direct access (no policies);
-- the cloud API accesses them with service_role and mints signed URLs.
-- (storage.objects RLS is managed by Supabase; absence of permissive
-- policies for anon/authenticated is the intended posture.)

-- ---------------------------------------------------------------------------
-- Atomic RPC: create shop + trial subscription (+ optional audit row)
-- ---------------------------------------------------------------------------
create or replace function public.create_shop_atomic(
  p_shop_id uuid,
  p_slug text,
  p_name text,
  p_config jsonb,
  p_subscription_id uuid,
  p_subscription_status text,
  p_audit jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_shop public.shops%rowtype;
begin
  insert into public.shops (id, slug, name, status, config)
  values (p_shop_id, p_slug, p_name, 'active', coalesce(p_config, '{}'::jsonb))
  returning * into v_shop;

  insert into public.subscriptions (id, shop_id, status)
  values (p_subscription_id, p_shop_id, coalesce(nullif(p_subscription_status, ''), 'trial'));

  if p_audit is not null then
    insert into public.audit_logs (actor_user_id, actor_role, shop_id, action, target_type, target_id, metadata)
    values (
      p_audit->>'actor_user_id', p_audit->>'actor_role',
      coalesce(nullif(p_audit->>'shop_id', ''), p_shop_id)::uuid,
      p_audit->>'action', p_audit->>'target_type', p_audit->>'target_id',
      coalesce(p_audit->'metadata', '{}'::jsonb)
    );
  end if;

  return to_jsonb(v_shop);
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC: anonymous submission (job + files + settings + events + audit)
-- Returns { job_id, replayed }. Idempotent replay returns the existing job.
-- ---------------------------------------------------------------------------
create or replace function public.create_submission_atomic(
  p_job jsonb,
  p_files jsonb,
  p_settings jsonb,
  p_events jsonb,
  p_audit jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_job_id uuid := (p_job->>'id')::uuid;
  v_shop_id uuid := (p_job->>'shop_id')::uuid;
  v_existing uuid;
  v_event jsonb;
  v_file jsonb;
begin
  if coalesce(p_job->>'idempotency_key', '') <> '' then
    select id into v_existing from public.print_jobs
     where shop_id = v_shop_id and idempotency_key = p_job->>'idempotency_key';
    if v_existing is not null then
      return jsonb_build_object('job_id', v_existing, 'replayed', true);
    end if;
  end if;

  insert into public.print_jobs (
    id, shop_id, job_reference, customer_name, customer_phone, status,
    idempotency_key
  ) values (
    v_job_id,
    v_shop_id,
    p_job->>'job_reference',
    nullif(p_job->>'customer_name', ''),
    nullif(p_job->>'customer_phone', ''),
    coalesce(nullif(p_job->>'status', ''), 'pending_review'),
    nullif(p_job->>'idempotency_key', '')
  );

  for v_file in select value from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    insert into public.job_files (
      id, job_id, shop_id, original_filename, mime_type, file_size_bytes,
      page_count, sha256_hash, storage_object_path
    ) values (
      (v_file->>'id')::uuid,
      v_job_id,
      v_shop_id,
      v_file->>'original_filename',
      v_file->>'mime_type',
      (v_file->>'file_size_bytes')::bigint,
      nullif(v_file->>'page_count', '')::integer,
      nullif(v_file->>'sha256_hash', ''),
      v_file->>'storage_object_path'
    );
  end loop;

  insert into public.print_settings (
    job_id, shop_id, copies, page_range, color_mode, duplex_mode, paper_size, target_printer_name
  ) values (
    v_job_id,
    v_shop_id,
    coalesce(nullif(p_settings->>'copies', '')::integer, 1),
    coalesce(nullif(p_settings->>'page_range', ''), 'all'),
    coalesce(nullif(p_settings->>'color_mode', ''), 'bw'),
    coalesce(nullif(p_settings->>'duplex_mode', ''), 'single'),
    coalesce(nullif(p_settings->>'paper_size', ''), 'A4'),
    nullif(p_settings->>'target_printer_name', '')
  );

  for v_event in select value from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) loop
    insert into public.job_events (job_id, shop_id, from_status, to_status, actor, note, idempotency_key)
    values (
      v_job_id,
      v_shop_id,
      nullif(v_event->>'from_status', ''),
      v_event->>'to_status',
      v_event->>'actor',
      nullif(v_event->>'note', ''),
      nullif(v_event->>'idempotency_key', '')
    );
  end loop;

  if p_audit is not null then
    insert into public.audit_logs (actor_user_id, actor_role, shop_id, action, target_type, target_id, metadata)
    values (
      p_audit->>'actor_user_id', p_audit->>'actor_role', v_shop_id,
      p_audit->>'action', coalesce(p_audit->>'target_type', 'print_job'), v_job_id::text,
      coalesce(p_audit->'metadata', '{}'::jsonb)
    );
  end if;

  return jsonb_build_object('job_id', v_job_id, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC: validated job status transition (+ optional print attempt,
-- attempt completion/failure, audit). Conditional update on the expected
-- status makes concurrent/duplicate transitions fail instead of double-
-- applying. Idempotent replays (same key) return the current job.
-- Raises 'STATUS_CONFLICT' (P0001) when the expected status no longer
-- matches, and 'JOB_NOT_FOUND' when the job does not exist.
-- ---------------------------------------------------------------------------
create or replace function public.transition_job_atomic(
  p_job_id uuid,
  p_expected_status text,
  p_to_status text,
  p_actor text,
  p_note text default null,
  p_idempotency_key text default null,
  p_rejection_reason text default null,
  p_attempt jsonb default null,
  p_complete_attempt_id uuid default null,
  p_fail_attempt_id uuid default null,
  p_audit jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_job public.print_jobs%rowtype;
  v_replayed boolean := false;
begin
  if p_idempotency_key is not null and exists (
    select 1 from public.job_events
     where job_id = p_job_id and idempotency_key = p_idempotency_key
  ) then
    select * into v_job from public.print_jobs where id = p_job_id;
    if not found then raise exception 'JOB_NOT_FOUND'; end if;
    return jsonb_build_object('job', to_jsonb(v_job), 'replayed', true);
  end if;

  update public.print_jobs
     set status = p_to_status,
         rejection_reason = case
           when p_to_status = 'rejected' then p_rejection_reason
           when p_to_status in ('approved', 'queued', 'printing', 'completed') then null
           else rejection_reason
         end,
         version = version + 1
   where id = p_job_id and status = p_expected_status
   returning * into v_job;

  if not found then
    if exists (select 1 from public.print_jobs where id = p_job_id) then
      raise exception 'STATUS_CONFLICT';
    end if;
    raise exception 'JOB_NOT_FOUND';
  end if;

  insert into public.job_events (job_id, shop_id, from_status, to_status, actor, note, idempotency_key)
  values (p_job_id, v_job.shop_id, p_expected_status, p_to_status, p_actor, p_note, p_idempotency_key);

  if p_attempt is not null then
    insert into public.print_attempts (
      id, job_id, shop_id, attempt_number, idempotency_key, printer_name,
      submission_status, spooler_job_id, spooler_status, error_message
    ) values (
      (p_attempt->>'id')::uuid,
      p_job_id,
      v_job.shop_id,
      (p_attempt->>'attempt_number')::integer,
      p_attempt->>'idempotency_key',
      p_attempt->>'printer_name',
      coalesce(nullif(p_attempt->>'submission_status', ''), 'submitting'),
      nullif(p_attempt->>'spooler_job_id', ''),
      nullif(p_attempt->>'spooler_status', ''),
      nullif(p_attempt->>'error_message', '')
    );
  end if;

  if p_complete_attempt_id is not null then
    update public.print_attempts
       set submission_status = 'confirmed_completed', confirmed_completed_at = now()
     where id = p_complete_attempt_id and job_id = p_job_id;
  end if;

  if p_fail_attempt_id is not null then
    update public.print_attempts
       set submission_status = 'failed', error_message = coalesce(p_note, error_message)
     where id = p_fail_attempt_id and job_id = p_job_id;
  end if;

  if p_audit is not null then
    insert into public.audit_logs (actor_user_id, actor_role, shop_id, action, target_type, target_id, metadata)
    values (
      p_audit->>'actor_user_id', p_audit->>'actor_role', v_job.shop_id,
      p_audit->>'action', coalesce(p_audit->>'target_type', 'print_job'), p_job_id::text,
      coalesce(p_audit->'metadata', '{}'::jsonb)
    );
  end if;

  return jsonb_build_object('job', to_jsonb(v_job), 'replayed', v_replayed);
end;
$$;

revoke execute on function public.create_shop_atomic(uuid, text, text, jsonb, uuid, text, jsonb) from public;
revoke execute on function public.create_submission_atomic(jsonb, jsonb, jsonb, jsonb, jsonb) from public;
revoke execute on function public.transition_job_atomic(uuid, text, text, text, text, text, text, jsonb, uuid, uuid, jsonb) from public;
grant execute on function public.create_shop_atomic(uuid, text, text, jsonb, uuid, text, jsonb) to service_role;
grant execute on function public.create_submission_atomic(jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.transition_job_atomic(uuid, text, text, text, text, text, text, jsonb, uuid, uuid, jsonb) to service_role;
