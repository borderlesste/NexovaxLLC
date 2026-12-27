-- Only what an unpaid purchase touches. The functions keep the rules of the real ones that matter here:
-- expire_checkout_sessions skips PAYMENT_PENDING and cancel_checkout_session refuses it.
create table public.users (id uuid primary key, email text);
create table public.carts (id uuid primary key, customer_id uuid not null, status text not null);
create table public.inventory_items (id uuid primary key, on_hand bigint not null, reserved bigint not null default 0 check (reserved >= 0));
create table public.checkout_sessions (
  id uuid primary key, cart_id uuid not null, customer_id uuid not null, status text not null, expires_at timestamptz not null, idempotency_key text not null default gen_random_uuid()::text);
create table public.inventory_reservations (id uuid primary key default gen_random_uuid(), inventory_item_id uuid not null, quantity bigint not null, status text not null default 'ACTIVE');
create table public.checkout_inventory_reservations (checkout_session_id uuid not null, inventory_reservation_id uuid not null);
create table public.promotion_code_reservations (checkout_session_id uuid not null, status text not null default 'RESERVED', expires_at timestamptz not null default now() - interval '1 minute');
create table public.payments (
  id uuid primary key, public_number bigint generated always as identity, checkout_session_id uuid not null, customer_id uuid not null, order_id uuid, status text not null, provider_code text not null,
  environment text not null default 'LIVE', expected_amount numeric not null default 25, currency_code text not null default 'USD', cancelled_at timestamptz, processing_at timestamptz, created_at timestamptz not null default now());
create table public.payment_provider_intents (
  id uuid primary key default gen_random_uuid(), payment_id uuid not null, external_intent_id text not null, provider_status text, sequence_number int not null default 1, sanitized_metadata jsonb not null default '{}');

create table public.outbox_events (aggregate_type text, aggregate_id uuid, event_type text, payload jsonb);
create table public.email_deliveries (dedupe_key text primary key);
create table public.nx_purchase_claims (claim_key text primary key, claimed_at timestamptz not null default now());
create unique index uq_payments_checkout_live on public.payments (checkout_session_id) where status not in ('CANCELLED','EXPIRED','FAILED');

create function public.release_checkout_inventory(p_session uuid) returns void language plpgsql as $f$
declare r record;
begin
  for r in select ir.* from public.checkout_inventory_reservations c join public.inventory_reservations ir on ir.id = c.inventory_reservation_id
            where c.checkout_session_id = p_session and ir.status = 'ACTIVE' order by ir.id for update of ir loop
    update public.inventory_items set reserved = reserved - r.quantity where id = r.inventory_item_id and reserved >= r.quantity;
    if not found then raise exception 'INVENTORY_STATE_INCONSISTENT'; end if;
    update public.inventory_reservations set status = 'RELEASED' where id = r.id;
  end loop;
end $f$;

create function public.close_checkout(p_session uuid, p_status text) returns void language plpgsql as $f$
begin
  perform public.release_checkout_inventory(p_session);
  update public.promotion_code_reservations set status = 'RELEASED' where checkout_session_id = p_session and status = 'RESERVED';
  update public.checkout_sessions set status = p_status where id = p_session;
  update public.carts set status = 'ACTIVE' where id = (select cart_id from public.checkout_sessions where id = p_session) and status = 'CHECKOUT_IN_PROGRESS';
end $f$;

create function public.expire_checkout_sessions(p_limit integer) returns integer language plpgsql as $f$
declare r record; n int := 0;
begin
  for r in select id from public.checkout_sessions where status in ('OPEN','PRICING_VALIDATED','SHIPPING_REQUIRED','READY_FOR_PAYMENT') and expires_at <= now()
            order by expires_at for update skip locked limit p_limit loop
    perform public.close_checkout(r.id, 'EXPIRED'); n := n + 1;
  end loop;
  return n;
end $f$;

create function public.cancel_checkout_session(p_session uuid, p_customer uuid, p_reason text, p_corr uuid) returns void language plpgsql as $f$
declare v text;
begin
  select status into v from public.checkout_sessions where id = p_session and customer_id = p_customer for update;
  if v = 'CANCELLED' then return; end if;
  if v in ('COMPLETED','EXPIRED') then raise exception 'CHECKOUT_CANNOT_BE_CANCELLED'; end if;
  if v = 'PAYMENT_PENDING' then raise exception 'CHECKOUT_PAYMENT_PENDING'; end if;
  perform public.close_checkout(p_session, 'CANCELLED');
end $f$;

create function public.cancel_unpaid_payment(p_payment uuid, p_reason text, p_actor uuid, p_corr uuid) returns void language plpgsql as $f$
declare v public.payments%rowtype;
begin
  select * into v from public.payments where id = p_payment for update;
  if v.status = 'CANCELLED' then return; end if;
  if v.status in ('PAID','PARTIALLY_REFUNDED','REFUNDED','DISPUTED') then raise exception 'PAID_PAYMENT_CANNOT_BE_CANCELLED_USE_REFUND_WORKFLOW'; end if;
  update public.payments set status = 'CANCELLED', cancelled_at = now() where id = v.id;
  update public.checkout_sessions set status = 'READY_FOR_PAYMENT' where id = v.checkout_session_id and status = 'PAYMENT_PENDING';
  insert into public.outbox_events values ('PAYMENT', v.id, 'PAYMENT_CANCELLED', jsonb_build_object('reason_code', p_reason));
end $f$;

create function public.confirm_payment_capture(p_payment uuid, p_intent uuid, p_charge text, p_amount numeric, p_currency text, p_receipt uuid, p_at timestamptz, p_txn text, p_actor uuid, p_corr uuid)
returns uuid language plpgsql as $f$
declare v public.payments%rowtype; o uuid := gen_random_uuid();
begin
  select * into v from public.payments where id = p_payment for update;
  if (select status from public.checkout_sessions where id = v.checkout_session_id for update) <> 'PAYMENT_PENDING' then raise exception 'CHECKOUT_NOT_PAYMENT_PENDING'; end if;
  update public.payments set status = 'PAID', order_id = o where id = v.id;
  update public.checkout_sessions set status = 'COMPLETED' where id = v.checkout_session_id;
  update public.inventory_items i set on_hand = i.on_hand - r.quantity, reserved = i.reserved - r.quantity
    from public.inventory_reservations r join public.checkout_inventory_reservations c on c.inventory_reservation_id = r.id
   where c.checkout_session_id = v.checkout_session_id and r.inventory_item_id = i.id and r.status = 'ACTIVE';
  update public.inventory_reservations set status = 'COMMITTED' where id in (select inventory_reservation_id from public.checkout_inventory_reservations where checkout_session_id = v.checkout_session_id);
  return o;
end $f$;
create function public.post_payment_capture_to_ledger(uuid, text, uuid, uuid) returns void language sql as 'select';
create function public.nx_pin_chargeback_policies(uuid) returns void language sql as 'select';
create function public.mark_payment_processing(p uuid, i uuid, c uuid) returns void language sql as $f$ update public.payments set status = 'PROCESSING', processing_at = now() where id = p $f$;
