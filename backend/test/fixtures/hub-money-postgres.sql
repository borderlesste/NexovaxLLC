-- Fixture for test/hub-money-postgres.spec.ts. Load it after pickup-, hub-packages- and stock-postgres.sql.
-- A ledger with the same checks as production (balanced batches, one owner per scope, no negative liabilities) and the
-- tables the real cancellation functions of supabase/migrations read. The refund engine itself (approve_refund,
-- execute_referral_refund…) is not in the repository: its stand-ins book the same entries.

create schema if not exists extensions;
create function extensions.digest(p bytea, p_type text) returns bytea language sql immutable as $$ select sha256(p) $$;

-- ------------------------------------------------------------------ ledger
create table public.ledger_account_definitions (code text primary key, account_class text not null, normal_side text not null, owner_scope text not null, enforce_nonnegative_balance boolean not null, description text);
insert into public.ledger_account_definitions (code, account_class, normal_side, owner_scope, enforce_nonnegative_balance) values
  ('SELLER_PENDING','LIABILITY','CREDIT','SELLER',true), ('SELLER_AVAILABLE','LIABILITY','CREDIT','SELLER',true), ('SELLER_RECEIVABLE','ASSET','DEBIT','SELLER',true),
  ('SELLER_RESERVE','LIABILITY','CREDIT','SELLER',true), ('SHIPPING_PAYABLE','LIABILITY','CREDIT','EXTERNAL',true), ('SHIPPING_COLLECTED','LIABILITY','CREDIT','PLATFORM',true),
  ('TAX_PAYABLE','LIABILITY','CREDIT','PLATFORM',true), ('PLATFORM_SHIPPING_REVENUE','REVENUE','CREDIT','PLATFORM',false), ('PLATFORM_SHIPPING_SUBSIDY_EXPENSE','EXPENSE','DEBIT','PLATFORM',false),
  ('PLATFORM_COMMISSION_REVENUE','REVENUE','CREDIT','PLATFORM',false), ('SELLER_ADJUSTMENT_EXPENSE','EXPENSE','DEBIT','PLATFORM',false), ('SELLER_ADJUSTMENT_INCOME','REVENUE','CREDIT','PLATFORM',false),
  ('BANK_CASH','ASSET','DEBIT','PLATFORM',false), ('PAYMENT_CLEARING','ASSET','DEBIT','PLATFORM',false);
drop table public.ledger_accounts;
create table public.ledger_accounts (id uuid primary key default gen_random_uuid(), definition_code text not null references public.ledger_account_definitions(code), currency_code varchar(3) not null,
  owner_seller_id uuid, owner_user_id uuid, external_owner_reference text, unique nulls not distinct (definition_code, currency_code, owner_seller_id, owner_user_id, external_owner_reference));
alter table public.ledger_batches add public_number bigint generated always as identity (start with 50001), add posted_at timestamptz, add debit_total numeric(20,8), add created_at timestamptz default now(), add payment_id uuid;
alter table public.ledger_entries add entry_key text, add description text, add metadata jsonb;
create unique index on public.ledger_entries (batch_id, entry_key);
create table public.seller_balance_projections (seller_id uuid, currency_code varchar(3), available_amount numeric(20,8) not null default 0, receivable_amount numeric(20,8) not null default 0, version bigint not null default 0, primary key (seller_id, currency_code));
drop function public.get_or_create_ledger_account(text, varchar, uuid);
create function public.get_or_create_ledger_account(p_code text, p_currency varchar, p_seller uuid default null, p_user uuid default null, p_external text default null) returns uuid language plpgsql as $$
declare v uuid; s text;
begin
  select owner_scope into s from public.ledger_account_definitions where code = p_code;
  if s is null then raise exception 'Ledger account definition % not found', p_code; end if;
  if (s = 'SELLER') <> (p_seller is not null) or (s = 'EXTERNAL') <> (p_external is not null) or p_user is not null then raise exception 'LEDGER_ACCOUNT_OWNER_SCOPE_MISMATCH %', p_code; end if;
  insert into public.ledger_accounts (definition_code, currency_code, owner_seller_id, external_owner_reference) values (p_code, p_currency, p_seller, p_external) on conflict do nothing;
  select id into v from public.ledger_accounts where definition_code = p_code and currency_code = p_currency and owner_seller_id is not distinct from p_seller and external_owner_reference is not distinct from p_external;
  return v;
end $$;
drop function public.add_ledger_entry(uuid, uuid, text, numeric, text, uuid, uuid, text);
create function public.add_ledger_entry(p_batch uuid, p_account uuid, p_side text, p_amount numeric, p_key text, p_alloc uuid, p_x uuid, p_desc text, p_meta jsonb default '{}') returns uuid language plpgsql as $$
declare v uuid;
begin
  if p_amount <= 0 or (select status from public.ledger_batches where id = p_batch) <> 'DRAFT' then raise exception 'LEDGER_ENTRY_INVALID'; end if;
  insert into public.ledger_entries (batch_id, account_id, side, amount, financial_allocation_id, entry_key, description, metadata) values (p_batch, p_account, p_side, p_amount, p_alloc, p_key, p_desc, p_meta) returning id into v;
  return v;
end $$;
create function public.ledger_account_posted_balance(p_account uuid) returns numeric language sql stable as $$
  select coalesce(sum(case when e.side = d.normal_side then e.amount else -e.amount end), 0) from public.ledger_entries e join public.ledger_batches b on b.id = e.batch_id and b.status = 'POSTED'
    join public.ledger_accounts a on a.id = e.account_id join public.ledger_account_definitions d on d.code = a.definition_code where e.account_id = p_account $$;
create or replace function public.post_ledger_batch(p_batch uuid) returns uuid language plpgsql as $$
declare d numeric; c numeric; a record;
begin
  select sum(amount) filter (where side = 'DEBIT'), sum(amount) filter (where side = 'CREDIT') into d, c from public.ledger_entries where batch_id = p_batch;
  if d is null or d is distinct from c then raise exception 'LEDGER_BATCH_NOT_BALANCED % %', d, c; end if;
  update public.ledger_batches set status = 'POSTED', posted_at = now(), debit_total = d where id = p_batch and status = 'DRAFT';
  if not found then raise exception 'LEDGER_BATCH_NOT_DRAFT'; end if;
  for a in select distinct la.id, la.definition_code, la.owner_seller_id, la.currency_code, df.enforce_nonnegative_balance as nn from public.ledger_entries e join public.ledger_accounts la on la.id = e.account_id
             join public.ledger_account_definitions df on df.code = la.definition_code where e.batch_id = p_batch loop
    if a.nn and public.ledger_account_posted_balance(a.id) < 0 then raise exception 'LEDGER_NEGATIVE_BALANCE %', a.definition_code; end if;
    if a.definition_code in ('SELLER_AVAILABLE','SELLER_RECEIVABLE') then
      insert into public.seller_balance_projections (seller_id, currency_code) values (a.owner_seller_id, a.currency_code) on conflict do nothing;
      update public.seller_balance_projections set version = version + 1,
             available_amount = case when a.definition_code = 'SELLER_AVAILABLE' then public.ledger_account_posted_balance(a.id) else available_amount end,
             receivable_amount = case when a.definition_code = 'SELLER_RECEIVABLE' then public.ledger_account_posted_balance(a.id) else receivable_amount end
       where seller_id = a.owner_seller_id and currency_code = a.currency_code;
    end if;
  end loop;
  return p_batch;
end $$;

-- ------------------------------------------------------------------ shipping settlement
alter table public.order_shipping_groups add customer_shipping_amount numeric(12,2) not null default 0, add currency_code varchar(3) not null default 'USD', add inventory_location_id uuid;
create table public.shipping_labels (id uuid primary key default gen_random_uuid(), shipment_id uuid, shipping_provider_code text, status text, idempotency_key text unique, carrier_code text, carrier_name text, service_name text,
  actual_cost_amount numeric(12,2), currency_code varchar(3), correlation_id uuid, provider_messages jsonb, provider_transaction_id text, provider_status text, purchased_at timestamptz);
create table public.shipping_label_settlements (id uuid primary key default gen_random_uuid(), shipping_label_id uuid, shipment_id uuid unique, seller_id uuid, seller_order_id uuid, order_id uuid, ledger_batch_id uuid, provider_transaction_id text,
  currency_code varchar(3), customer_shipping_amount numeric, actual_shipping_cost numeric, shipping_delta numeric, platform_revenue_amount numeric, seller_charge_amount numeric, platform_support_amount numeric, settled_at timestamptz);
create function public.record_shipping_settlement_scope_event(p uuid, p_done boolean) returns void language sql as $$ select $$;

-- ------------------------------------------------------------------ orders, claims and refunds
alter table public.seller_orders add cancelled_at timestamptz;
alter table public.orders add cancelled_at timestamptz, add currency_code varchar(3) default 'USD';
alter table public.order_items add variant_id uuid, add seller_id uuid, add refunded_quantity int not null default 0, add version int not null default 0, add updated_at timestamptz;
create table public.order_shipping_group_items (order_item_id uuid, order_shipping_group_id uuid, quantity bigint);
alter table public.payments add id uuid default gen_random_uuid(), add customer_id uuid, add currency_code varchar(3) default 'USD', add status text default 'PAID', add provider_code text default 'STRIPE', add provider_configuration_id uuid;
alter table public.payments add primary key (id);
create table public.payment_charges (id uuid primary key default gen_random_uuid(), payment_id uuid, external_charge_id text, created_at timestamptz default now());
alter table public.return_requests add requested_at timestamptz default now();
alter table public.nx_payment_incidents add created_at timestamptz default now();
create table public.payment_disputes (order_id uuid, status text, created_at timestamptz default now());
create table public.support_tickets (order_id uuid, status text, created_at timestamptz default now());
create table public.business_rule_versions (id uuid primary key, activated_at timestamptz);
create table public.return_policy_rule_definitions (rule_version_id uuid primary key);
create table public.seller_order_financial_snapshots (seller_order_id uuid primary key, currency_code varchar(3), tax_amount numeric(20,8), shipping_amount numeric(20,8), customer_fee_amount numeric(20,8), customer_total numeric(20,8));
create table public.order_item_financial_snapshots (order_item_id uuid primary key, quantity bigint, currency_code varchar(3), product_net_amount numeric(20,8), discount_amount numeric(20,8), tax_amount numeric(20,8),
  seller_product_entitlement numeric(20,8), platform_commission_amount numeric(20,8), source_checkout_item_financial_snapshot_id uuid, source_calculation_run_id uuid);
create table public.referral_commissions (id uuid primary key, order_item_id uuid, final_amount numeric, seller_funded_amount numeric, platform_funded_amount numeric, rounding_mode text, business_rule_version_id uuid, calculation_base_code text);
create table public.refunds (id uuid primary key default gen_random_uuid(), public_number bigint generated always as identity (start with 90001), payment_id uuid, order_id uuid, seller_order_id uuid, seller_id uuid, return_request_id uuid, customer_id uuid,
  currency_code varchar(3), refund_kind text, product_refund_amount numeric(20,8), tax_refund_amount numeric(20,8), shipping_refund_amount numeric(20,8), customer_fee_refund_amount numeric(20,8), refund_amount numeric(20,8),
  seller_clawback_amount numeric(20,8), platform_commission_reversal_amount numeric(20,8), provider_code text, provider_configuration_id uuid, idempotency_key text unique, correlation_id uuid, requested_by uuid,
  reason_code text, reason_detail text, metadata jsonb, referral_clawback_amount numeric(20,8), platform_promotion_reversal_amount numeric(20,8), status text not null default 'REQUESTED', provider_refund_id text, provider_status text);
create table public.refund_items (id uuid primary key default gen_random_uuid(), refund_id uuid, order_item_id uuid, return_item_id uuid, quantity bigint, product_refund_amount numeric, tax_refund_amount numeric, allocated_shipping_refund_amount numeric,
  customer_fee_refund_amount numeric, seller_clawback_amount numeric, platform_commission_reversal_amount numeric, customer_refund_amount numeric, calculation_snapshot jsonb, referral_clawback_amount numeric, platform_promotion_reversal_amount numeric);
create table public.referral_refund_gross_component_evidence (refund_item_id uuid, original_order_item_id uuid, policy_rule_version_id uuid, gross_seller_amount numeric, gross_platform_amount numeric, calculation_snapshot_hash bytea, actor_user_id uuid);
create function public.assert_referral_refund_actor(p uuid) returns void language sql as $$ select $$;
create function public.lock_referral_financial_orders(p uuid[]) returns void language sql as $$ select $$;
create function public.historical_product_promotion_refund_source(p uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
create function public.cancel_fulfillment(p uuid) returns void language sql as $$ select $$;
create function public.record_audit_event(text, uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, text, jsonb, jsonb, jsonb) returns void language sql as $$ select $$;
-- The header adds up to its items, and each item to what the trusted function says: production recomputes it too.
create function public.validate_refund_totals(p uuid) returns void language plpgsql as $$
begin
  if exists (select 1 from public.refunds r where r.id = p and (r.refund_amount <> r.product_refund_amount + r.tax_refund_amount + r.shipping_refund_amount + r.customer_fee_refund_amount
       or r.refund_amount <> (select sum(i.customer_refund_amount) from public.refund_items i where i.refund_id = p)
       or r.seller_clawback_amount <> (select sum(i.seller_clawback_amount) from public.refund_items i where i.refund_id = p))) then raise exception 'REFUND_TOTALS_MISMATCH'; end if;
  if exists (select 1 from public.refund_items i join public.refunds r on r.id = i.refund_id where r.id = p
       and i.calculation_snapshot <> public.nx_cancellation_refund_component((r.metadata->>'cancellationId')::uuid, (r.metadata->>'policyRuleVersionId')::uuid, i.order_item_id)) then raise exception 'REFUND_COMPONENT_NOT_TRUSTED'; end if;
end $$;
create function public.approve_refund(p uuid, p_actor uuid) returns void language sql as $$ update public.refunds set status = 'APPROVED' where id = p $$;
create function public.start_refund_processing(p uuid) returns void language sql as $$ update public.refunds set status = 'PROCESSING' where id = p $$;
create table public.test_switch (name text primary key);
create function public.execute_referral_refund(p uuid, p_actor uuid, p_corr uuid, p_provider_id text, p_provider_status text, p_x uuid) returns void language plpgsql as $$
declare r public.refunds%rowtype; b uuid; e record; n int := 0;
begin
  select * into r from public.refunds where id = p for update;
  if r.status <> 'PROCESSING' then raise exception 'REFUND_NOT_PROCESSING'; end if;
  if exists (select 1 from public.test_switch where name = 'refund_engine_down') then raise exception 'REFUND_ENGINE_REFUSED'; end if;
  insert into public.ledger_batches (batch_type, currency_code, source_type, source_id, idempotency_key, order_id, seller_order_id) values ('REFUND', r.currency_code, 'REFUND', p, 'refund:' || p, r.order_id, r.seller_order_id) returning id into b;
  for e in select * from (values ('SELLER_PENDING', 'DEBIT', r.seller_clawback_amount, r.seller_id), ('PLATFORM_COMMISSION_REVENUE', 'DEBIT', r.platform_commission_reversal_amount, null),
             ('SHIPPING_COLLECTED', 'DEBIT', r.shipping_refund_amount, null), ('TAX_PAYABLE', 'DEBIT', r.tax_refund_amount, null), ('PAYMENT_CLEARING', 'CREDIT', r.refund_amount, null)) v(code, side, amount, seller) where v.amount > 0 loop
    n := n + 1;
    perform public.add_ledger_entry(b, public.get_or_create_ledger_account(e.code, r.currency_code, e.seller::uuid), e.side, e.amount, 'l' || n, null, null, 'refund');
  end loop;
  perform public.post_ledger_batch(b);
  update public.refunds set status = 'COMPLETED', provider_refund_id = p_provider_id, provider_status = p_provider_status where id = p;
end $$;
create table public.nx_affiliate_payout_profiles (user_id uuid primary key, method text, paypal_email text, bank jsonb, updated_at timestamptz);

-- What Admin → Hubs → Piloto reads of the catalogue.
alter table public.products add status text not null default 'ACTIVE', add requires_shipping boolean not null default true;
alter table public.product_variants add product_id uuid;
create table public.variant_price_versions (variant_id uuid, currency_code text, amount numeric, status text not null default 'ACTIVE');
alter table public.inventory_items add available_to_sell bigint generated always as (on_hand - reserved) stored;
