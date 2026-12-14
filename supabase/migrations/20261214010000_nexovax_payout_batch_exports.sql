-- NEXOVAX: immutable exports of batch payout files (bank files that left the system).
--
-- Before: the bank files of a batch were rebuilt on every download, and «Marcar como enviado» re-checked the
-- batch with the settings of that moment, so the payouts marked as sent could differ from the ones in the file
-- that reached the bank, and a payout could be taken out of (or the batch cancelled) after its file was out.
--
-- Now the first download of a batch issues an export: the exact payouts, amounts, destination fingerprints,
-- settings hash and the bytes of every file (encrypted, with SHA-256) are stored here. Later downloads return
-- those same bytes. «Marcar como enviado» names the export and the files uploaded; only their payouts go
-- PROCESSING. While an export is live its payouts cannot be removed nor the batch cancelled: the team voids the
-- files first, stating they were not uploaded (audited).
--
-- * nx_payout_batch_exports / nx_payout_batch_export_files / nx_payout_batch_export_items.
-- * nx_payout_file_id_counters: NACHA file id modifiers (A–Z, 0–9) handed out atomically per origin+destination
--   and day, never reused.
-- Batches that were already SENT before this migration have no export: their files are NOT rebuilt (a new file
-- could differ from the one uploaded); the download says so.
-- Only the API (role nexovax_api_runtime) reads and writes these tables. Idempotent: safe to run more than once.

create table if not exists public.nx_payout_batch_exports (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.nx_payout_batches(id) on delete restrict,
  revision integer not null check (revision > 0),
  -- ACTIVE: some file still pending upload; SUBMITTED: every file kept was uploaded; VOIDED: nothing was uploaded.
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'SUBMITTED', 'VOIDED')),
  currency_code varchar(3) not null,
  method_code text not null,
  payout_count integer not null,
  total_amount numeric(18, 2) not null,
  settings_sha256 text not null,
  generator_version text not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  unique (batch_id, revision)
);
-- At most one live export (ACTIVE or SUBMITTED) per batch.
create unique index if not exists nx_payout_batch_exports_one_live on public.nx_payout_batch_exports (batch_id) where status in ('ACTIVE', 'SUBMITTED');

create table if not exists public.nx_payout_batch_export_files (
  id uuid primary key default gen_random_uuid(),
  export_id uuid not null references public.nx_payout_batch_exports(id) on delete restrict,
  batch_id uuid not null references public.nx_payout_batches(id) on delete restrict,
  seq integer not null check (seq > 0),
  format text not null check (format in ('NACHA', 'PAIN001', 'CSV')),
  country_code varchar(2),
  currency_code varchar(3) not null,
  payout_count integer not null,
  total_amount numeric(18, 2) not null,
  filename text not null,
  mime text not null,
  -- NACHA file id modifier or pain.001 MsgId (what the bank uses to tell files apart); null for CSV.
  bank_file_id text,
  content_sha256 text not null,
  content_bytes integer not null,
  content_ciphertext bytea not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'SUBMITTED', 'VOIDED')),
  submitted_at timestamptz,
  submitted_by uuid,
  bank_reference text,
  submission_key text unique,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  created_at timestamptz not null default now(),
  unique (export_id, seq)
);
create index if not exists nx_payout_batch_export_files_batch on public.nx_payout_batch_export_files (batch_id);

create table if not exists public.nx_payout_batch_export_items (
  export_id uuid not null references public.nx_payout_batch_exports(id) on delete restrict,
  file_id uuid not null references public.nx_payout_batch_export_files(id) on delete restrict,
  batch_id uuid not null references public.nx_payout_batches(id) on delete restrict,
  payout_id uuid not null references public.payouts(id) on delete restrict,
  payout_account_id uuid,
  amount numeric(18, 2) not null,
  -- HMAC of the destination written to the file (never the destination itself).
  destination_fingerprint text not null,
  primary key (export_id, payout_id)
);
create index if not exists nx_payout_batch_export_items_file on public.nx_payout_batch_export_items (file_id);
create index if not exists nx_payout_batch_export_items_payout on public.nx_payout_batch_export_items (payout_id);

create table if not exists public.nx_payout_file_id_counters (
  scope text not null,
  file_date date not null,
  last_index integer not null default 0,
  primary key (scope, file_date)
);

alter table public.nx_payout_batch_exports enable row level security;
alter table public.nx_payout_batch_export_files enable row level security;
alter table public.nx_payout_batch_export_items enable row level security;
alter table public.nx_payout_file_id_counters enable row level security;
revoke all on public.nx_payout_batch_exports from anon, authenticated;
revoke all on public.nx_payout_batch_export_files from anon, authenticated;
revoke all on public.nx_payout_batch_export_items from anon, authenticated;
revoke all on public.nx_payout_file_id_counters from anon, authenticated;
-- No delete: exports are a record of what left the system.
grant select, insert, update on public.nx_payout_batch_exports to nexovax_api_runtime;
grant select, insert, update on public.nx_payout_batch_export_files to nexovax_api_runtime;
grant select, insert on public.nx_payout_batch_export_items to nexovax_api_runtime;
grant select, insert, update on public.nx_payout_file_id_counters to nexovax_api_runtime;

-- The bytes of an issued file never change once stored.
create or replace function public.nx_payout_export_file_immutable() returns trigger language plpgsql set search_path = public as $$
begin
  if new.content_ciphertext is distinct from old.content_ciphertext or new.content_sha256 is distinct from old.content_sha256
     or new.export_id is distinct from old.export_id or new.batch_id is distinct from old.batch_id or new.seq is distinct from old.seq
     or new.bank_file_id is distinct from old.bank_file_id or new.payout_count is distinct from old.payout_count or new.total_amount is distinct from old.total_amount then
    raise exception 'payout export files are immutable';
  end if;
  if old.status <> 'PENDING' and new.status is distinct from old.status then
    raise exception 'payout export file % is already %', old.id, old.status;
  end if;
  return new;
end $$;
drop trigger if exists trg_nx_payout_export_file_immutable on public.nx_payout_batch_export_files;
create trigger trg_nx_payout_export_file_immutable before update on public.nx_payout_batch_export_files
  for each row execute function public.nx_payout_export_file_immutable();
