-- Pickup points («Hubs»), third part: the money of each package (2026-12-24).
--
-- The fee the buyer pays for a Hub is split when the package ends: part for the Hub, part for the marketplace. The
-- Hub's part waits some days without claims and is then paid from a minimum on. A package that was lost or went back
-- to the store can be refunded, and what a Hub owes for a loss is kept as its debt.
-- Nothing changes until buyers can choose a Hub: that needs a country and the three launch checks in
-- Admin → Hubs → Ajustes (settings hubs.delivery and hubs.money, both off by default).
--
-- * nx_hub_earnings: one per package that ended with a fee to split. Never edited.
-- * nx_hub_movements: payments to a Hub and everything that raises or lowers its debt, each with its posted ledger
--   batch. Never edited: a mistake is corrected with another movement.
-- * nx_hub_refunds: how each package that did not reach the buyer was solved.
-- * nx_hub_open_claim(store order, before): why the money of a package waits (open return, dispute, payment incident or
--   support report), or null.
-- * Three ledger accounts: HUB_RECEIVABLE (what a Hub owes), HUB_LOSS_RECOVERY and HUB_LOSS_EXPENSE.
-- * Three functions of this repository get one more case each, only for orders that went through a Hub:
--   nx_cancellation_refund_component, nx_create_cancellation_refund and evaluate_payout_eligibility. If any of them is
--   not the version this file knows, everything stops here and nothing is changed.
-- Run after 20261224050000. Additive: no existing order, amount or balance changes. Safe to run more than once.

set lock_timeout = '5s';

do $$
begin
  if to_regclass('public.nx_hub_packages') is null then
    raise exception 'Run 20261224050000_nexovax_hub_packages.sql first.';
  end if;
end $$;

-- ------------------------------------------------------------------ ledger accounts
insert into public.ledger_account_definitions (code, account_class, normal_side, owner_scope, enforce_nonnegative_balance, description)
values
  ('HUB_LOSS_EXPENSE', 'EXPENSE', 'DEBIT', 'PLATFORM', false, 'Debt of a pickup point (Hub) the marketplace decided not to collect.'),
  ('HUB_LOSS_RECOVERY', 'REVENUE', 'CREDIT', 'PLATFORM', false, 'Value of lost or damaged packages charged to the pickup point (Hub) that had them.')
on conflict (code) do nothing;
-- Same nature as what a store owes, same kind of owner as what is owed to a carrier (somebody outside the stores).
insert into public.ledger_account_definitions (code, account_class, normal_side, owner_scope, enforce_nonnegative_balance, description)
select 'HUB_RECEIVABLE', debt.account_class, debt.normal_side, carrier.owner_scope, debt.enforce_nonnegative_balance,
       'What a pickup point (Hub) owes the marketplace for lost or damaged packages.'
  from public.ledger_account_definitions debt, public.ledger_account_definitions carrier
 where debt.code = 'SELLER_RECEIVABLE' and carrier.code = 'SHIPPING_PAYABLE'
on conflict (code) do nothing;
do $$
begin
  if not exists (select 1 from public.ledger_account_definitions where code = 'HUB_RECEIVABLE') then
    raise exception 'HUB_RECEIVABLE could not be created: SELLER_RECEIVABLE or SHIPPING_PAYABLE is missing.';
  end if;
end $$;

-- ------------------------------------------------------------------ tables
create table if not exists public.nx_hub_earnings (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null unique references public.nx_hub_packages(id),
  hub_id uuid not null references public.nx_hubs(id),
  order_id uuid not null references public.orders(id),
  seller_order_id uuid not null references public.seller_orders(id),
  currency_code varchar(3) not null,
  fee numeric(12,2) not null check (fee > 0),
  share_percent numeric(5,2) not null check (share_percent between 0 and 100),
  hub_amount numeric(12,2) not null check (hub_amount >= 0),
  platform_amount numeric(12,2) not null check (platform_amount >= 0),
  -- End of the wait without claims.
  available_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint nx_hub_earnings_split_chk check (hub_amount + platform_amount = fee)
);
create index if not exists nx_hub_earnings_hub on public.nx_hub_earnings (hub_id, available_at);

create table if not exists public.nx_hub_movements (
  id uuid primary key default gen_random_uuid(),
  public_number bigint generated always as identity (start with 10001),
  hub_id uuid not null references public.nx_hubs(id),
  -- PAYOUT: money sent. LOSS / CHARGE: the Hub owes more. OFFSET: debt taken from its balance. DEBT_PAYMENT / DEBT_WAIVER: owes less.
  kind text not null check (kind in ('PAYOUT','LOSS','CHARGE','OFFSET','DEBT_PAYMENT','DEBT_WAIVER')),
  currency_code varchar(3) not null,
  amount numeric(12,2) not null check (amount > 0),
  package_id uuid references public.nx_hub_packages(id),
  method text,
  destination text check (destination is null or length(destination) <= 160),
  reference text check (reference is null or length(reference) between 3 and 80),
  note text check (note is null or length(note) <= 500),
  ledger_batch_id uuid not null references public.ledger_batches(id),
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint nx_hub_movements_reference_chk check (kind not in ('PAYOUT','DEBT_PAYMENT') or reference is not null)
);
create index if not exists nx_hub_movements_hub on public.nx_hub_movements (hub_id, created_at);
create unique index if not exists nx_hub_movements_loss on public.nx_hub_movements (package_id) where kind = 'LOSS';
create unique index if not exists nx_hub_movements_reference on public.nx_hub_movements (hub_id, kind, upper(reference)) where reference is not null;

create table if not exists public.nx_hub_refunds (
  package_id uuid primary key references public.nx_hub_packages(id),
  cancellation_id uuid not null unique references public.nx_order_cancellations(id),
  -- false: the buyer did not collect it and gets everything back except the Hub's fee.
  refund_fee boolean not null,
  -- Who answers for the value of the package.
  liable text not null check (liable in ('STORE','HUB','PLATFORM')),
  restock boolean not null default false,
  store_credit numeric(12,2) check (store_credit is null or store_credit >= 0),
  hub_charge numeric(12,2) check (hub_charge is null or hub_charge >= 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint nx_hub_refunds_fee_chk check (refund_fee or liable = 'STORE')
);
create index if not exists nx_hub_refunds_open on public.nx_hub_refunds (created_at) where finished_at is null;

alter table public.nx_hub_earnings enable row level security;
alter table public.nx_hub_movements enable row level security;
alter table public.nx_hub_refunds enable row level security;
revoke all on public.nx_hub_earnings, public.nx_hub_movements, public.nx_hub_refunds from anon, authenticated;
grant select, insert on public.nx_hub_earnings, public.nx_hub_movements to nexovax_api_runtime;
grant select, insert on public.nx_hub_refunds to nexovax_api_runtime;
grant update (store_credit, hub_charge, finished_at) on public.nx_hub_refunds to nexovax_api_runtime;

alter table public.nx_hub_package_events drop constraint if exists nx_hub_package_events_action_check;
alter table public.nx_hub_package_events add constraint nx_hub_package_events_action_check
  check (action in ('CREATE','PHOTO','SEND','CHECKIN','CODE_WRONG','LOCK','UNLOCK','DELIVER','REMIND','EXPIRE','EXTEND','RETURN_CODE_WRONG','RETURN','LOST','CANCEL','VIEW_FILE','PURGE_FILE','REFUND','REFUNDED'));
alter table public.nx_hub_events drop constraint if exists nx_hub_events_action_check;
alter table public.nx_hub_events add constraint nx_hub_events_action_check
  check (action in ('SUBMIT','RESUBMIT','CANCEL','VIEW_FILE','CHECKS','REQUEST_CHANGES','APPROVE','REJECT','LIMITS','SUSPEND','REACTIVATE','CLOSE','PURGE_FILE','EDIT','MONEY'));

-- ------------------------------------------------------------------ claims
-- Only what was opened before p_before counts: the Hub's part waits for claims made during its days of wait, not later.
create or replace function public.nx_hub_open_claim(p_seller_order uuid, p_before timestamptz default 'infinity')
returns text language sql stable set search_path = pg_catalog, public as $function$
  select case
    when exists (select 1 from public.return_requests r where r.seller_order_id = so.id and r.status not in ('REJECTED','CANCELLED','CLOSED') and r.requested_at < p_before) then 'OPEN_RETURN'
    when exists (select 1 from public.payment_disputes d where d.order_id = so.order_id and d.status in ('OPEN','UNDER_REVIEW') and d.created_at < p_before) then 'OPEN_DISPUTE'
    when exists (select 1 from public.nx_payment_incidents i where i.order_id = so.order_id and i.status = 'OPEN' and i.created_at < p_before) then 'PAYMENT_INCIDENT'
    when exists (select 1 from public.support_tickets t where t.order_id = so.order_id and t.status not in ('RESOLVED','CLOSED','CANCELLED') and t.created_at < p_before) then 'SUPPORT_REPORT'
  end from public.seller_orders so where so.id = p_seller_order;
$function$;
revoke all on function public.nx_hub_open_claim(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.nx_hub_open_claim(uuid, timestamptz) to nexovax_api_runtime;

-- ------------------------------------------------------------------ one more case in three functions
-- Replaces exact fragments of the installed function, each of which must be there exactly once.
create or replace function pg_temp.nx_patch(p_function regprocedure, p_marker text, variadic p_pairs text[])
returns void language plpgsql as $patch$
declare
  def text := pg_get_functiondef(p_function);
begin
  if position(p_marker in def) > 0 then return; end if; -- this file already ran
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(def) - length(replace(def, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'FUNCTION_CHANGED: % is not the version this migration knows (fragment %). Nothing was changed.', p_function, (i + 1) / 2;
    end if;
    def := replace(def, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute def;
end;
$patch$;

-- Refund of a package nobody collected: the Hub's fee (and its tax) stays out of the refund.
select pg_temp.nx_patch('public.nx_cancellation_refund_component(uuid, uuid, uuid)', 'nx_hub_refunds',
  $a$item_ship := case when oi.id = anchor then ship_total else 0 end;$a$,
  $b$if exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id and not h.refund_fee) then
    ship_total := 0; ship_tax := 0; ship_groups := '[]';
  end if;
  item_ship := case when oi.id = anchor then ship_total else 0 end;$b$,
  $a$'cumulativeShippingTarget', sof.shipping_amount,$a$,
  $b$'cumulativeShippingTarget', ship_total,$b$);

-- A package that went through a Hub was shipped; it can be refunded in full as long as nobody received it.
select pg_temp.nx_patch('public.nx_create_cancellation_refund(uuid, uuid, uuid, uuid, text, uuid)', 'nx_hub_refunds',
  $a$and (oi.fulfilled_quantity > 0 or oi.shipped_quantity > 0 or oi.delivered_quantity > 0$a$,
  $b$and (((oi.fulfilled_quantity > 0 or oi.shipped_quantity > 0) and not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id)) or oi.delivered_quantity > 0$b$,
  $a$and sh.status <> 'CANCELLED')$a$,
  $b$and sh.status <> 'CANCELLED' and (sh.status = 'DELIVERED' or not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id)))$b$,
  $a$p_total + t_total + sh_total + fee_total <> sof.customer_total then$a$,
  $b$p_total + t_total + sh_total + fee_total + (case when exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id and not h.refund_fee)
       then sof.shipping_amount + sof.tax_amount - (select coalesce(sum(f.tax_amount), 0) from public.order_item_financial_snapshots f join public.order_items oi on oi.id = f.order_item_id where oi.seller_order_id = so.id)
       else 0 end) <> sof.customer_total then$b$,
  $a$'Pedido cancelado antes del envío')$a$,
  $b$case when c.reason_code like 'HUB\_PACKAGE\_%' then 'Paquete de un Hub que no llegó al comprador' else 'Pedido cancelado antes del envío' end)$b$);

-- The store's money of an order that went through a Hub also waits while a claim is open (a support report included).
select pg_temp.nx_patch('public.evaluate_payout_eligibility(uuid, timestamp with time zone)', 'HUB_CLAIM',
  $a$ELSIF v_hold_until > p_as_of THEN$a$,
  $b$ELSIF EXISTS (SELECT 1 FROM public.nx_hub_packages k WHERE k.seller_order_id = v_so.id) AND public.nx_hub_open_claim(v_so.id) IS NOT NULL THEN
            v_status := 'BLOCKED';
            v_block_reason := 'HUB_CLAIM';
        ELSIF v_hold_until > p_as_of THEN$b$);

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('hubs.money', 'Hubs (puntos de recogida): parte de la tarifa de cada Hub, días sin reclamos, pago mínimo, garantía y comprobaciones antes de abrir un país.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
