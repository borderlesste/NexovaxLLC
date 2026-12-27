-- The tables the monthly close reads and writes, reduced to the columns it uses, plus a stand-in for the audit
-- function. The base schema (constraints, own triggers, function bodies) is not in this repository.
create table public.users (id uuid primary key, email text);
create table public.user_profiles (user_id uuid, display_name text);
create table public.payments (id uuid primary key default gen_random_uuid(), order_id uuid, environment text, created_at timestamptz default now());
create table public.orders (id uuid primary key, public_number bigint, placed_at timestamptz);
create table public.sellers (id uuid primary key, slug text);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.seller_payout_accounts (id uuid primary key, environment text);
create table public.payouts (
  id uuid primary key default gen_random_uuid(), public_number bigint, seller_id uuid, seller_payout_account_id uuid,
  reserve_ledger_batch_id uuid, settlement_ledger_batch_id uuid, release_ledger_batch_id uuid, reversal_ledger_batch_id uuid
);
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
create table public.ledger_account_definitions (code text primary key, account_class text, normal_side text, description text);
create table public.ledger_accounts (id uuid primary key default gen_random_uuid(), definition_code text, currency_code text);
create table public.ledger_batches (
  id uuid primary key default gen_random_uuid(), order_id uuid, payment_id uuid, batch_type text, status text not null default 'DRAFT', posted_at timestamptz,
  currency_code text not null default 'USD', debit_total numeric(18,2), description text, metadata jsonb, created_at timestamptz not null default now()
);
create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(), batch_id uuid not null references public.ledger_batches(id) on delete cascade,
  account_id uuid not null, side text not null, amount numeric(18,2) not null
);
insert into public.ledger_account_definitions values ('BANK_CASH','ASSET','DEBIT',null), ('PLATFORM_COMMISSION_REVENUE','REVENUE','CREDIT',null);
insert into public.ledger_accounts (definition_code, currency_code) values ('BANK_CASH','USD'), ('PLATFORM_COMMISSION_REVENUE','USD');

-- 'ok' saves, 'fail' raises, 'wait' stops until the test lets go of advisory lock 42.
create table public.test_audit_mode (mode text not null);
insert into public.test_audit_mode values ('ok');
create table public.test_audit (actor uuid, action text, entity_type text, entity_ref text, meta jsonb);
create function public.record_audit_event(text, uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, text, jsonb, jsonb, jsonb, jsonb, bytea, bytea)
returns uuid language plpgsql as $$
declare
  m text := (select mode from public.test_audit_mode);
begin
  if m = 'fail' then raise exception 'audit trail unavailable'; end if;
  if m = 'wait' then perform pg_advisory_xact_lock(42); end if;
  insert into public.test_audit values ($2, $5, $6, $8, $16);
  return gen_random_uuid();
end $$;
