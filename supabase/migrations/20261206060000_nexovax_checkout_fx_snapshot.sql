-- NEXOVAX: local-currency equivalent frozen when the buyer places an order (phase 3 of local prices).
-- Informative only: the order is charged and accounted in the marketplace currency (USD). The receipt
-- and the confirmation e-mail show "≈ RD$ …" with the day's rate the buyer saw at checkout.
-- One row per checkout session (orders.checkout_session_id). No money column changes.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_checkout_fx_snapshots (
  checkout_session_id uuid primary key references public.checkout_sessions(id) on delete cascade,
  country_code varchar(2) not null check (country_code ~ '^[A-Z]{2}$'),
  base_currency varchar(3) not null check (base_currency ~ '^[A-Z]{3}$'),
  currency_code varchar(3) not null check (currency_code ~ '^[A-Z]{3}$' and currency_code <> base_currency),
  -- 1 base_currency = rate currency_code, margin included (the rate shown to the buyer)
  rate numeric(24,10) not null check (rate > 0),
  rate_at timestamptz not null,
  base_total numeric(20,2) not null check (base_total >= 0),
  local_total numeric(24,2) not null check (local_total >= 0),
  created_at timestamptz not null default now()
);

alter table public.nx_checkout_fx_snapshots enable row level security;
revoke all on public.nx_checkout_fx_snapshots from anon, authenticated;
grant select, insert, update, delete on public.nx_checkout_fx_snapshots to nexovax_api_runtime;
