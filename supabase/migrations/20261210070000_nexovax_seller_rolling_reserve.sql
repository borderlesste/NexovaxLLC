-- NEXOVAX: rolling reserve for new stores.
--
-- When a sale's money becomes available (ledger batch SELLER_FUNDS_RELEASE_AVAILABLE), a share of it stays
-- held for some days before the store can withdraw it, to cover refunds, returns and disputes that arrive
-- late. The money does not move in the ledger: it stays in SELLER_AVAILABLE and the API subtracts the held
-- part from what can be withdrawn (manual and scheduled payouts). A hold ends by itself on release_at; the
-- team can release it early. A debt the store owes is still taken from its available balance (holds
-- included), which is what the reserve is for.
--
-- * nx_seller_reserve_holds: one hold per release batch (idempotent), with its percentage and dates.
-- * nx_seller_reserve_overrides: per-store exception set by the team (exempt, or its own % and days).
-- * Setting finance.rolling_reserve (Admin → Configuración → Comisiones → Reserva de seguridad).
-- Only the API (role nexovax_api_runtime) reads these tables. Idempotent: safe to run more than once.

create table if not exists public.nx_seller_reserve_holds (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.sellers(id) on delete cascade,
  currency_code varchar(3) not null,
  ledger_batch_id uuid not null unique references public.ledger_batches(id),
  seller_order_id uuid,
  released_amount numeric(18, 2) not null check (released_amount >= 0),
  amount numeric(18, 2) not null check (amount >= 0),
  percent numeric(7, 4) not null check (percent >= 0 and percent <= 1),
  held_at timestamptz not null,
  release_at timestamptz not null,
  released_early_at timestamptz,
  released_early_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists nx_seller_reserve_holds_active on public.nx_seller_reserve_holds (seller_id, currency_code, release_at) where released_early_at is null;

create table if not exists public.nx_seller_reserve_overrides (
  seller_id uuid primary key references public.sellers(id) on delete cascade,
  mode text not null check (mode in ('EXEMPT', 'CUSTOM')),
  percent numeric(7, 4) check (percent is null or (percent >= 0 and percent <= 1)),
  hold_days integer check (hold_days is null or (hold_days between 1 and 365)),
  note text,
  set_by uuid not null,
  set_at timestamptz not null default now(),
  check (mode = 'EXEMPT' or (percent is not null and hold_days is not null))
);

alter table public.nx_seller_reserve_holds enable row level security;
alter table public.nx_seller_reserve_overrides enable row level security;
revoke all on public.nx_seller_reserve_holds from anon, authenticated;
revoke all on public.nx_seller_reserve_overrides from anon, authenticated;
grant select, insert, update on public.nx_seller_reserve_holds to nexovax_api_runtime;
grant select, insert, update, delete on public.nx_seller_reserve_overrides to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.rolling_reserve', 'Reserva de seguridad: porcentaje de cada venta liberada que queda retenido unos días en las tiendas nuevas.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
