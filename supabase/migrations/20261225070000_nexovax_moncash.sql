-- MonCash for purchases delivered in Haiti, and MonCash / NatCash as payout methods (2026-12-25).
--
-- Nothing changes for buyers until MonCash is turned on in Admin → Configuración → Pagos (setting payments.moncash, off
-- by default) and the server has the keys of the merchant account.
--
-- * Payment provider rows for MONCASH (test and live). The marketplace keeps its accounts in its own currency.
-- * nx_moncash_payments: what each MonCash payment asked for in gourdes, the exchange rate frozen for it, the answer of
--   MonCash, and the money that arrived late and has to go back to the buyer.
-- * Affiliates and Hubs can be paid to a MonCash or NatCash account (one more value in two checks).
-- * execute_referral_refund: a refund of a MonCash payment leaves from the processor's account, like the other
--   processors. If the installed function is not the version this file knows, everything stops here.
-- Additive: no existing payment, order, amount or balance changes. Safe to run more than once.

set lock_timeout = '5s';

-- ------------------------------------------------------------------ refunds of MonCash payments
do $$
declare
  def text := pg_get_functiondef('public.execute_referral_refund(uuid,uuid,uuid,text,text,uuid)'::regprocedure);
  old_text constant text := 'CASE WHEN pr.provider_code IN (''STRIPE'',''PAYPAL'') THEN ''PROCESSOR_CLEARING'' END';
  new_text constant text := 'CASE WHEN pr.provider_code IN (''STRIPE'',''PAYPAL'',''MONCASH'') THEN ''PROCESSOR_CLEARING'' END';
begin
  if position(new_text in def) > 0 then return; end if; -- this file already ran
  if length(def) - length(replace(def, old_text, '')) <> length(old_text) then
    raise exception 'FUNCTION_CHANGED: execute_referral_refund is not the version this migration knows. Nothing was changed.';
  end if;
  execute replace(def, old_text, new_text);
end $$;

-- ------------------------------------------------------------------ setting
insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('payments.moncash', 'MonCash y NatCash (Haití): pagos de los compradores, países, máximo por compra, comisión del contrato y métodos de cobro abiertos.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;

-- ------------------------------------------------------------------ provider rows
insert into public.platform_payment_provider_accounts
  (provider_code, environment, external_account_id, status, charges_enabled, payouts_enabled, capabilities, metadata, connected_at)
select 'MONCASH', v.environment, v.external_account_id, 'ACTIVE', true, false, '{"methods":["MONCASH"]}'::jsonb, '{}'::jsonb, now()
  from (values ('TEST', 'moncash_platform_test'), ('LIVE', 'moncash_platform_live')) as v(environment, external_account_id)
 where not exists (
   select 1 from public.platform_payment_provider_accounts a
    where a.provider_code = 'MONCASH' and a.environment = v.environment and a.status = 'ACTIVE');

insert into public.payment_provider_configurations
  (provider_code, environment, name, status, version, activated_at, capture_method, charge_strategy, transfer_timing,
   public_configuration, webhook_signature_required, allowed_payment_method_types)
select 'MONCASH', v.environment, 'MonCash', 'ACTIVE', 1, now(), 'AUTOMATIC', 'PLATFORM_SEPARATE_TRANSFERS', 'DEFERRED',
       '{"display_name":"MonCash"}'::jsonb, false, '["MONCASH"]'::jsonb
  from (values ('TEST'), ('LIVE')) as v(environment)
 where not exists (
   select 1 from public.payment_provider_configurations c
    where c.provider_code = 'MONCASH' and c.environment = v.environment);

-- ------------------------------------------------------------------ MonCash payments
create table if not exists public.nx_moncash_payments (
  payment_id uuid primary key references public.payments(id) on delete restrict,
  environment text not null check (environment in ('TEST','LIVE')),
  -- Order number given to MonCash (its «orderId»), unique for ever.
  reference text not null unique check (reference ~ '^[0-9]{6,30}$'),
  base_amount numeric(18,2) not null check (base_amount > 0),
  base_currency text not null check (base_currency ~ '^[A-Z]{3}$'),
  amount_htg numeric(18,2) not null check (amount_htg > 0),
  -- Gourdes for one unit of the marketplace currency, as the buyer accepted it.
  rate numeric(18,8) not null check (rate > 0),
  rate_at timestamptz,
  status text not null default 'PENDING' check (status in ('PENDING','PAID','TO_RETURN','RETURNED','CLOSED')),
  pay_token text,
  pay_until timestamptz,
  transaction_id text unique check (transaction_id is null or btrim(transaction_id) <> ''),
  paid_htg numeric(18,2) check (paid_htg is null or paid_htg >= 0),
  payer_phone text,
  paid_at timestamptz,
  -- Next automatic question to MonCash (null = no more).
  next_check_at timestamptz,
  last_check_at timestamptz,
  last_error text,
  -- Why the money goes back: the purchase was already closed, or the amount was another one.
  return_reason text check (return_reason is null or return_reason in ('CLOSED','AMOUNT')),
  returned_reference text,
  returned_by uuid references public.users(id) on delete restrict,
  returned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_nx_moncash_paid check (status not in ('PAID','TO_RETURN','RETURNED') or (transaction_id is not null and paid_htg is not null)),
  constraint chk_nx_moncash_return check (status not in ('TO_RETURN','RETURNED') or return_reason is not null),
  constraint chk_nx_moncash_returned check (status <> 'RETURNED' or (returned_reference is not null and returned_by is not null and returned_at is not null))
);
create index if not exists idx_nx_moncash_payments_check on public.nx_moncash_payments (next_check_at) where next_check_at is not null;
create index if not exists idx_nx_moncash_payments_recent on public.nx_moncash_payments (created_at desc);
create index if not exists idx_nx_moncash_payments_return on public.nx_moncash_payments (paid_at) where status = 'TO_RETURN';

alter table public.nx_moncash_payments enable row level security;
revoke all on public.nx_moncash_payments from anon, authenticated;
grant select, insert, update on public.nx_moncash_payments to nexovax_api_runtime;

-- ------------------------------------------------------------------ MonCash and NatCash as payout methods
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.nx_affiliate_payout_profiles'::regclass
                    and conname = 'nx_affiliate_payout_profiles_method_check' and pg_get_constraintdef(oid) like '%NATCASH%') then
    alter table public.nx_affiliate_payout_profiles drop constraint if exists nx_affiliate_payout_profiles_method_check;
    alter table public.nx_affiliate_payout_profiles add constraint nx_affiliate_payout_profiles_method_check
      check (method in ('PAYPAL','BANK','WISE','PAYONEER','ZELLE','SKRILL','MONCASH','NATCASH'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.nx_affiliate_payout_profiles'::regclass
                    and conname = 'chk_nx_affiliate_payout_method' and pg_get_constraintdef(oid) like '%NATCASH%') then
    alter table public.nx_affiliate_payout_profiles drop constraint if exists chk_nx_affiliate_payout_method;
    alter table public.nx_affiliate_payout_profiles add constraint chk_nx_affiliate_payout_method
      check ((method = 'PAYPAL' and paypal_email is not null)
          or (method = 'BANK' and bank <> '{}'::jsonb)
          or (method in ('WISE','PAYONEER','ZELLE','SKRILL','MONCASH','NATCASH') and coalesce(bank->>'account','') <> ''));
  end if;
end $$;
