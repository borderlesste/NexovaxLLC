-- NEXOVAX: batch payouts (pay many stores at once with one bank or PayPal upload).
--
-- The team builds batches from the payouts ready to pay: one batch per currency and payout method, at most
-- finance.payout_batches.maxPayoutsPerBatch payouts (default 10) and, if set, at most maxAmountPerBatch.
-- Each batch has a file to upload to the bank (or PayPal Payouts). Lifecycle:
--   OPEN (built, file can be downloaded, payouts can be removed) → SENT (uploaded, payouts PROCESSING)
--   → COMPLETED (each payout marked paid or failed). An OPEN batch can be cancelled.
-- A payout is in at most one active batch (OPEN or SENT); while there, it is not paid one by one.
--
-- * nx_payout_batches / nx_payout_batch_items.
-- * Setting finance.payout_batches (Admin → Configuración → Comisiones → Pagos por lote).
-- Only the API (role nexovax_api_runtime) reads and writes these tables. Idempotent: safe to run more than once.

create table if not exists public.nx_payout_batch_counters (
  prefix text not null,
  year integer not null,
  last_number integer not null default 0,
  primary key (prefix, year)
);

create table if not exists public.nx_payout_batches (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  currency_code varchar(3) not null,
  method_code text not null,
  status text not null default 'OPEN' check (status in ('OPEN', 'SENT', 'COMPLETED', 'CANCELLED')),
  payout_count integer not null default 0,
  total_amount numeric(18, 2) not null default 0,
  limits jsonb not null default '{}'::jsonb,
  oversize boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  file_downloaded_at timestamptz,
  file_downloaded_by uuid,
  sent_at timestamptz,
  sent_by uuid,
  bank_reference text,
  completed_at timestamptz,
  completed_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text
);
create index if not exists nx_payout_batches_created on public.nx_payout_batches (created_at desc);
create index if not exists nx_payout_batches_status on public.nx_payout_batches (status);

create table if not exists public.nx_payout_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.nx_payout_batches(id) on delete restrict,
  payout_id uuid not null references public.payouts(id) on delete restrict,
  seller_id uuid not null,
  amount numeric(18, 2) not null,
  status text not null default 'INCLUDED' check (status in ('INCLUDED', 'PAID', 'FAILED', 'REMOVED')),
  -- Set while the batch is OPEN or SENT and the item is INCLUDED: one active batch per payout.
  active boolean not null default true,
  failure_reason text,
  updated_at timestamptz not null default now()
);
create unique index if not exists nx_payout_batch_items_one_active on public.nx_payout_batch_items (payout_id) where active;
create index if not exists nx_payout_batch_items_batch on public.nx_payout_batch_items (batch_id);

alter table public.nx_payout_batch_counters enable row level security;
alter table public.nx_payout_batches enable row level security;
alter table public.nx_payout_batch_items enable row level security;
revoke all on public.nx_payout_batch_counters from anon, authenticated;
revoke all on public.nx_payout_batches from anon, authenticated;
revoke all on public.nx_payout_batch_items from anon, authenticated;
grant select, insert, update on public.nx_payout_batch_counters to nexovax_api_runtime;
grant select, insert, update on public.nx_payout_batches to nexovax_api_runtime;
grant select, insert, update on public.nx_payout_batch_items to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.payout_batches', 'Pagos por lote a las tiendas: máximo de pagos y monto por lote, aprobación y numeración.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
