-- NEXOVAX: daily exchange rates ("taux du jour") for showing prices in the buyer's local currency.
-- Phase 1: rates are fetched and stored only; nothing is shown to buyers yet and the feature is OFF
-- by default (Admin → Configuración → Monedas, setting fx.rates).
-- Orders, ledger, commissions and payouts stay in the marketplace currency: no money column changes.
-- · nx_fx_rate_fetches: every call to a provider (OK / FAILED), for the admin screen and auditing.
-- · nx_fx_rates: every rate fetched, never overwritten. The current rate of a currency is its newest
--   ACTIVE row; a rate that moved more than the allowed change is HELD until an admin reviews it.
-- Also deactivates ~130 fake currencies left in public.currencies by old concurrency tests.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_fx_rate_fetches (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('OPEN_EXCHANGE_RATES','EXCHANGERATE_API')),
  status text not null check (status in ('OK','FAILED')),
  base_currency varchar(3) not null check (base_currency ~ '^[A-Z]{3}$'),
  -- when the provider published the rates (null for a failed call)
  rate_at timestamptz,
  error text check (error is null or char_length(error) <= 1000),
  triggered_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists ix_nx_fx_rate_fetches_created on public.nx_fx_rate_fetches (created_at desc);

create table if not exists public.nx_fx_rates (
  id uuid primary key default gen_random_uuid(),
  fetch_id uuid not null references public.nx_fx_rate_fetches(id) on delete cascade,
  base_currency varchar(3) not null check (base_currency ~ '^[A-Z]{3}$'),
  currency_code varchar(3) not null check (currency_code ~ '^[A-Z]{3}$' and currency_code <> base_currency),
  -- 1 unit of base_currency = rate units of currency_code (market rate, without margin)
  rate numeric(24,10) not null check (rate > 0),
  previous_rate numeric(24,10) check (previous_rate is null or previous_rate > 0),
  change_percent numeric(10,4),
  status text not null check (status in ('ACTIVE','HELD','REJECTED')),
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_at timestamptz,
  rate_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists ix_nx_fx_rates_current on public.nx_fx_rates (base_currency, currency_code, status, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['nx_fx_rate_fetches','nx_fx_rates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to nexovax_api_runtime', t);
  end loop;
end $$;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('fx.rates', 'Tasas de cambio diarias para mostrar precios en la moneda local del comprador (proveedor, frecuencia, margen y monedas).', 'OBJECT', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;

-- Fake currencies created by old concurrency tests (names "Referral concurrency …" / "Referral second currency …").
-- Deactivated, not deleted: old test rows may still reference them.
update public.currencies set is_active = false
 where is_active and (name like 'Referral concurrency %' or name like 'Referral second currency %');
