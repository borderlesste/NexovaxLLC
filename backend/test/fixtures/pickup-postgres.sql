-- Fixture for test/shipment-pickup-postgres.spec.ts (disposable PostgreSQL 17 container).
-- Tables keep only the columns the store-pickup and fund-release paths use. The functions marked
-- "BovedaNegra" are copied verbatim from production (2026-12-06); the ones marked "simplified"
-- stand in for the ledger / business-rule / quantity machinery that is not under test.

create table public.users (id uuid primary key);
create table public.sellers (id uuid primary key, owner_user_id uuid, status text not null default 'ACTIVE');
create table public.seller_members (seller_id uuid, user_id uuid, status text not null default 'ACTIVE');
create table public.orders (id uuid primary key, customer_id uuid, fulfillment_status text, correlation_id uuid,
  version int not null default 0, updated_at timestamptz default now());
create table public.payments (order_id uuid, environment text, created_at timestamptz default now());
create table public.seller_orders (id uuid primary key, order_id uuid not null, seller_id uuid not null, currency_code varchar(3) not null default 'USD',
  fulfillment_status text not null default 'SHIPPED', lifecycle_status text not null default 'OPEN', dispute_status text,
  completed_at timestamptz, closed_at timestamptz, updated_at timestamptz default now(), correlation_id uuid, version int not null default 0);
create table public.order_items (id uuid primary key default gen_random_uuid(), order_id uuid, seller_order_id uuid, quantity int not null default 1,
  cancelled_quantity int not null default 0, fulfilled_quantity int not null default 1, shipped_quantity int not null default 1,
  delivered_quantity int not null default 0, returned_quantity int not null default 0);
create table public.shipments (id uuid primary key, order_id uuid not null, seller_order_id uuid not null, seller_id uuid not null,
  status text not null default 'IN_TRANSIT', shipped_at timestamptz, delivered_at timestamptz, actual_carrier_code text,
  quantities_shipped_applied_at timestamptz default now(), quantities_delivered_applied_at timestamptz,
  version int not null default 0, correlation_id uuid);
create table public.shipment_trackings (id uuid primary key, shipment_id uuid not null, current_status text not null default 'IN_TRANSIT',
  provider_status text, provider_tracking_id text, last_event_at timestamptz, delivered_at timestamptz, created_at timestamptz not null default now());
create table public.tracking_events (id uuid primary key default gen_random_uuid(), tracking_id uuid not null, integration_webhook_receipt_id uuid,
  provider_event_id text, deduplication_key text not null, normalized_status text, provider_status text, provider_substatus text,
  status_detail text, location_city text, location_region text, location_postal_code text, location_country_code varchar,
  event_at timestamptz, provider_payload jsonb);
create unique index uq_tracking_events_dedup on public.tracking_events (tracking_id, deduplication_key);
create table public.outbox_events (id uuid primary key default gen_random_uuid(), aggregate_type text, aggregate_id uuid, event_type text, correlation_id uuid,
  created_at timestamptz default now());
create table public.currencies (code varchar(3) primary key, decimal_places int not null);
create table public.payout_policy_definitions (rule_version_id uuid primary key, currency_code varchar(3), release_trigger_code text,
  hold_period_seconds int not null default 0, reserve_rate numeric not null default 0, reserve_hold_seconds int not null default 0,
  require_seller_active boolean not null default true, block_open_return boolean not null default true, block_open_dispute boolean not null default true);
create table public.payout_eligibility_records (id uuid primary key default gen_random_uuid(), seller_order_id uuid not null unique, order_id uuid,
  seller_id uuid, currency_code varchar(3), payout_policy_rule_version_id uuid, release_trigger_code text, trigger_occurred_at timestamptz,
  hold_until timestamptz, status text, block_reason_code text, evaluated_at timestamptz, correlation_id uuid, metadata jsonb,
  pending_amount_at_evaluation numeric(20,8), reserve_amount numeric(20,8), available_release_amount numeric(20,8),
  available_ledger_batch_id uuid unique, reserve_ledger_batch_id uuid unique, released_at timestamptz);
create table public.return_requests (seller_order_id uuid, status text);
create table public.nx_payment_incidents (order_id uuid, status text);
create table public.seller_reserve_release_records (id uuid primary key default gen_random_uuid(), payout_eligibility_record_id uuid, seller_order_id uuid,
  seller_id uuid, currency_code varchar(3), amount numeric(20,8), release_due_at timestamptz, status text, correlation_id uuid);
create table public.ledger_accounts (id uuid primary key default gen_random_uuid(), definition_code text not null, currency_code varchar(3) not null,
  owner_seller_id uuid not null, unique (definition_code, currency_code, owner_seller_id));
create table public.ledger_batches (id uuid primary key default gen_random_uuid(), batch_type text, currency_code varchar(3), source_type text, source_id uuid,
  idempotency_key text unique, order_id uuid, seller_order_id uuid, actor_user_id uuid, correlation_id uuid, description text, metadata jsonb,
  status text not null default 'DRAFT');
create table public.financial_allocations (id uuid primary key, seller_order_id uuid);
create table public.ledger_entries (id uuid primary key default gen_random_uuid(), batch_id uuid not null, account_id uuid not null, side text not null,
  amount numeric(20,8) not null, financial_allocation_id uuid);

-- simplified: the only policy in the fixture.
create function public.resolve_payout_policy(p_seller_id uuid, p_currency_code varchar, p_as_of timestamptz default now()) returns uuid
language sql stable as $$ select rule_version_id from public.payout_policy_definitions order by rule_version_id limit 1 $$;
-- simplified ledger helpers.
create function public.get_or_create_ledger_account(p_code text, p_currency varchar, p_seller uuid) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.ledger_accounts (definition_code, currency_code, owner_seller_id) values (p_code, p_currency, p_seller)
  on conflict (definition_code, currency_code, owner_seller_id) do update set definition_code = excluded.definition_code returning id into v;
  return v;
end $$;
create function public.add_ledger_entry(p_batch uuid, p_account uuid, p_side text, p_amount numeric, p_code text, p_alloc uuid, p_x uuid, p_desc text)
returns uuid language sql as $$ insert into public.ledger_entries (batch_id, account_id, side, amount, financial_allocation_id)
  values (p_batch, p_account, p_side, p_amount, p_alloc) returning id $$;
create function public.post_ledger_batch(p_batch uuid) returns uuid language sql as $$
  update public.ledger_batches set status = 'POSTED' where id = p_batch returning id $$;
-- simplified: every item of the shipment's seller order counts as shipped / delivered.
create function public.apply_shipment_shipped_quantities(p_shipment uuid) returns void language sql as $$
  update public.shipments set quantities_shipped_applied_at = now() where id = p_shipment $$;
create function public.apply_shipment_delivered_quantities(p_shipment uuid) returns void language sql as $$
  update public.order_items oi set delivered_quantity = oi.quantity from public.shipments sh where sh.id = p_shipment and oi.seller_order_id = sh.seller_order_id;
  update public.shipments set quantities_delivered_applied_at = now() where id = p_shipment $$;

-- BovedaNegra
CREATE FUNCTION public.tracking_status_rank(p_status text) RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE p_status WHEN 'UNKNOWN' THEN 0 WHEN 'PRE_TRANSIT' THEN 10 WHEN 'IN_TRANSIT' THEN 20 WHEN 'OUT_FOR_DELIVERY' THEN 30
        WHEN 'DELIVERED' THEN 40 WHEN 'RETURNED' THEN 40 WHEN 'FAILURE' THEN 25 WHEN 'EXCEPTION' THEN 25 ELSE -1 END; $$;
CREATE FUNCTION public.shipment_status_from_tracking(p_status text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE p_status WHEN 'PRE_TRANSIT' THEN NULL WHEN 'IN_TRANSIT' THEN 'IN_TRANSIT' WHEN 'OUT_FOR_DELIVERY' THEN 'OUT_FOR_DELIVERY'
        WHEN 'DELIVERED' THEN 'DELIVERED' WHEN 'RETURNED' THEN 'RETURNED' WHEN 'FAILURE' THEN 'EXCEPTION' WHEN 'EXCEPTION' THEN 'EXCEPTION' ELSE NULL END; $$;

-- BovedaNegra (recalculate_order_fulfillment_status and recalculate_seller_order_fulfillment_status share the same rules)
CREATE FUNCTION public.fixture_fulfillment_status(v_total bigint, v_cancelled bigint, v_fulfilled bigint, v_shipped bigint, v_delivered bigint, v_returned bigint)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_active BIGINT := v_total - v_cancelled;
BEGIN
    IF v_active <= 0 THEN RETURN 'UNFULFILLED';
    ELSIF v_returned >= v_active THEN RETURN 'RETURNED';
    ELSIF v_returned > 0 THEN RETURN 'PARTIALLY_RETURNED';
    ELSIF v_delivered >= v_active THEN RETURN 'DELIVERED';
    ELSIF v_delivered > 0 THEN RETURN 'PARTIALLY_DELIVERED';
    ELSIF v_shipped >= v_active THEN RETURN 'SHIPPED';
    ELSIF v_shipped > 0 THEN RETURN 'PARTIALLY_SHIPPED';
    ELSIF v_fulfilled >= v_active THEN RETURN 'FULFILLED';
    ELSIF v_fulfilled > 0 THEN RETURN 'PARTIALLY_FULFILLED';
    ELSE RETURN 'UNFULFILLED'; END IF;
END $$;
CREATE FUNCTION public.recalculate_order_fulfillment_status(p_order_id uuid, p_correlation_id uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_status TEXT;
BEGIN
    PERFORM 1 FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    SELECT public.fixture_fulfillment_status(COALESCE(sum(quantity), 0), COALESCE(sum(cancelled_quantity), 0), COALESCE(sum(fulfilled_quantity), 0),
           COALESCE(sum(shipped_quantity), 0), COALESCE(sum(delivered_quantity), 0), COALESCE(sum(returned_quantity), 0))
      INTO v_status FROM public.order_items WHERE order_id = p_order_id;
    UPDATE public.orders SET fulfillment_status = v_status, correlation_id = COALESCE(p_correlation_id, correlation_id),
           version = version + CASE WHEN fulfillment_status IS DISTINCT FROM v_status THEN 1 ELSE 0 END, updated_at = CURRENT_TIMESTAMP
     WHERE id = p_order_id;
    RETURN v_status;
END $$;
CREATE FUNCTION public.recalculate_seller_order_fulfillment_status(p_seller_order_id uuid, p_correlation_id uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_status TEXT; v_order_id UUID;
BEGIN
    SELECT so.order_id INTO v_order_id FROM public.seller_orders so WHERE so.id = p_seller_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SELLER_ORDER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    SELECT public.fixture_fulfillment_status(COALESCE(sum(quantity), 0), COALESCE(sum(cancelled_quantity), 0), COALESCE(sum(fulfilled_quantity), 0),
           COALESCE(sum(shipped_quantity), 0), COALESCE(sum(delivered_quantity), 0), COALESCE(sum(returned_quantity), 0))
      INTO v_status FROM public.order_items WHERE seller_order_id = p_seller_order_id;
    UPDATE public.seller_orders SET fulfillment_status = v_status, correlation_id = COALESCE(p_correlation_id, correlation_id),
           version = version + CASE WHEN fulfillment_status IS DISTINCT FROM v_status THEN 1 ELSE 0 END, updated_at = CURRENT_TIMESTAMP
     WHERE id = p_seller_order_id;
    RETURN v_status;
END $$;

-- BovedaNegra
CREATE FUNCTION public.apply_tracking_event(p_tracking_id uuid, p_deduplication_key text, p_normalized_status text, p_event_at timestamp with time zone, p_provider_status text DEFAULT NULL::text, p_provider_substatus text DEFAULT NULL::text, p_status_detail text DEFAULT NULL::text, p_location_city text DEFAULT NULL::text, p_location_region text DEFAULT NULL::text, p_location_postal_code text DEFAULT NULL::text, p_location_country_code character varying DEFAULT NULL::character varying, p_provider_event_id text DEFAULT NULL::text, p_webhook_receipt_id uuid DEFAULT NULL::uuid, p_provider_payload jsonb DEFAULT NULL::jsonb)
 RETURNS uuid LANGUAGE plpgsql AS $function$
DECLARE
    v_tracking public.shipment_trackings%ROWTYPE;
    v_event_id UUID;
    v_target_shipment_status TEXT;
    v_s public.shipments%ROWTYPE;
    v_should_advance BOOLEAN := FALSE;
BEGIN
    SELECT * INTO v_tracking FROM public.shipment_trackings WHERE id = p_tracking_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TRACKING_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    SELECT id INTO v_event_id FROM public.tracking_events WHERE tracking_id = p_tracking_id AND deduplication_key = p_deduplication_key;
    IF v_event_id IS NOT NULL THEN RETURN v_event_id; END IF;
    INSERT INTO public.tracking_events (
        tracking_id, integration_webhook_receipt_id, provider_event_id, deduplication_key, normalized_status, provider_status, provider_substatus,
        status_detail, location_city, location_region, location_postal_code, location_country_code, event_at, provider_payload
    ) VALUES (
        p_tracking_id, p_webhook_receipt_id, p_provider_event_id, p_deduplication_key, p_normalized_status, p_provider_status, p_provider_substatus,
        p_status_detail, p_location_city, p_location_region, p_location_postal_code, p_location_country_code, p_event_at, p_provider_payload
    ) RETURNING id INTO v_event_id;
    IF v_tracking.last_event_at IS NULL
       OR p_event_at >= v_tracking.last_event_at
       OR public.tracking_status_rank(p_normalized_status) > public.tracking_status_rank(v_tracking.current_status) THEN
        v_should_advance := public.tracking_status_rank(p_normalized_status) >= public.tracking_status_rank(v_tracking.current_status)
                            OR p_normalized_status IN ('EXCEPTION','FAILURE');
    END IF;
    IF v_should_advance AND v_tracking.current_status <> 'DELIVERED' THEN
        UPDATE public.shipment_trackings
           SET current_status = p_normalized_status, provider_status = p_provider_status,
               last_event_at = GREATEST(COALESCE(last_event_at, p_event_at), p_event_at),
               delivered_at = CASE WHEN p_normalized_status = 'DELIVERED' THEN COALESCE(delivered_at, p_event_at) ELSE delivered_at END
         WHERE id = p_tracking_id;
        v_target_shipment_status := public.shipment_status_from_tracking(p_normalized_status);
        IF v_target_shipment_status IS NOT NULL THEN
            SELECT * INTO v_s FROM public.shipments WHERE id = v_tracking.shipment_id FOR UPDATE;
            IF p_normalized_status IN ('IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','RETURNED','FAILURE','EXCEPTION')
               AND v_s.quantities_shipped_applied_at IS NULL THEN
                PERFORM public.apply_shipment_shipped_quantities(v_s.id);
                SELECT * INTO v_s FROM public.shipments WHERE id = v_s.id FOR UPDATE;
            END IF;
            IF p_normalized_status = 'DELIVERED' AND v_s.quantities_delivered_applied_at IS NULL THEN
                PERFORM public.apply_shipment_delivered_quantities(v_s.id);
                SELECT * INTO v_s FROM public.shipments WHERE id = v_s.id FOR UPDATE;
            END IF;
            IF v_s.status NOT IN ('DELIVERED','RETURNED','LOST','CANCELLED') AND v_target_shipment_status <> v_s.status THEN
                UPDATE public.shipments
                   SET status = v_target_shipment_status,
                       shipped_at = CASE WHEN v_target_shipment_status IN ('SHIPPED','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','EXCEPTION','RETURNED','LOST')
                                         THEN COALESCE(shipped_at, p_event_at) ELSE shipped_at END,
                       delivered_at = CASE WHEN v_target_shipment_status = 'DELIVERED' THEN COALESCE(delivered_at, p_event_at) ELSE delivered_at END,
                       version = version + 1
                 WHERE id = v_s.id;
            END IF;
            PERFORM public.recalculate_seller_order_fulfillment_status(v_s.seller_order_id);
            PERFORM public.recalculate_order_fulfillment_status(v_s.order_id);
            IF p_normalized_status = 'DELIVERED' THEN
                INSERT INTO public.outbox_events (aggregate_type, aggregate_id, event_type, correlation_id) VALUES ('SHIPMENT', v_s.id, 'ShipmentDelivered', v_s.correlation_id);
            ELSIF p_normalized_status IN ('EXCEPTION','FAILURE') THEN
                INSERT INTO public.outbox_events (aggregate_type, aggregate_id, event_type, correlation_id) VALUES ('SHIPMENT', v_s.id, 'ShipmentExceptionDetected', v_s.correlation_id);
            END IF;
        END IF;
    END IF;
    RETURN v_event_id;
END;
$function$;

-- BovedaNegra
CREATE FUNCTION public.seller_order_pending_ledger_balance(p_seller_order_id uuid) RETURNS numeric LANGUAGE plpgsql STABLE AS $function$
DECLARE v_seller_id UUID; v_currency VARCHAR(3); v_amount NUMERIC(20,8);
BEGIN
    SELECT seller_id, currency_code INTO v_seller_id, v_currency FROM public.seller_orders WHERE id = p_seller_order_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'SELLER_ORDER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    SELECT COALESCE(sum(CASE le.side WHEN 'CREDIT' THEN le.amount ELSE -le.amount END), 0) INTO v_amount
      FROM public.ledger_entries le
      JOIN public.ledger_batches lb ON lb.id = le.batch_id AND lb.status = 'POSTED'
      JOIN public.ledger_accounts la ON la.id = le.account_id
      LEFT JOIN public.financial_allocations fa ON fa.id = le.financial_allocation_id
     WHERE (lb.seller_order_id = p_seller_order_id OR fa.seller_order_id = p_seller_order_id)
       AND la.definition_code = 'SELLER_PENDING' AND la.owner_seller_id = v_seller_id AND la.currency_code = v_currency;
    RETURN v_amount;
END;
$function$;

-- BovedaNegra
CREATE FUNCTION public.move_seller_funds(p_seller_id uuid, p_currency_code character varying, p_from_definition_code text, p_to_definition_code text, p_amount numeric, p_batch_type text, p_idempotency_key text, p_order_id uuid DEFAULT NULL::uuid, p_seller_order_id uuid DEFAULT NULL::uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_correlation_id uuid DEFAULT NULL::uuid, p_description text DEFAULT NULL::text)
 RETURNS uuid LANGUAGE plpgsql AS $function$
DECLARE v_from UUID; v_to UUID; v_batch UUID; v_existing UUID;
BEGIN
    IF p_from_definition_code NOT IN ('SELLER_PENDING','SELLER_AVAILABLE','SELLER_RESERVE')
       OR p_to_definition_code NOT IN ('SELLER_PENDING','SELLER_AVAILABLE','SELLER_RESERVE')
       OR p_from_definition_code = p_to_definition_code THEN
        RAISE EXCEPTION 'INVALID_SELLER_FUNDS_MOVEMENT_ACCOUNTS' USING ERRCODE = '22023';
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'SELLER_FUNDS_MOVEMENT_AMOUNT_MUST_BE_POSITIVE' USING ERRCODE = '22023'; END IF;
    SELECT id INTO v_existing FROM public.ledger_batches WHERE idempotency_key = p_idempotency_key;
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
    v_from := public.get_or_create_ledger_account(p_from_definition_code, p_currency_code, p_seller_id);
    v_to := public.get_or_create_ledger_account(p_to_definition_code, p_currency_code, p_seller_id);
    INSERT INTO public.ledger_batches (batch_type, currency_code, source_type, source_id, idempotency_key, order_id, seller_order_id,
        actor_user_id, correlation_id, description, metadata)
    VALUES (p_batch_type, p_currency_code, 'SELLER_BALANCE_MOVEMENT', p_seller_id, p_idempotency_key, p_order_id, p_seller_order_id,
        p_actor_user_id, p_correlation_id, COALESCE(p_description, p_from_definition_code || ' -> ' || p_to_definition_code),
        jsonb_build_object('seller_id', p_seller_id))
    RETURNING id INTO v_batch;
    PERFORM public.add_ledger_entry(v_batch, v_from, 'DEBIT', p_amount, 'seller_funds_from', NULL, NULL, 'Decrease ' || p_from_definition_code || ' for seller.');
    PERFORM public.add_ledger_entry(v_batch, v_to, 'CREDIT', p_amount, 'seller_funds_to', NULL, NULL, 'Increase ' || p_to_definition_code || ' for seller.');
    RETURN public.post_ledger_batch(v_batch);
END;
$function$;

-- BovedaNegra
CREATE FUNCTION public.ensure_payout_eligibility_record(p_seller_order_id uuid, p_correlation_id uuid DEFAULT NULL::uuid, p_as_of timestamp with time zone DEFAULT CURRENT_TIMESTAMP)
 RETURNS uuid LANGUAGE plpgsql AS $function$
DECLARE
    v_so public.seller_orders%ROWTYPE; v_policy_id UUID; v_policy public.payout_policy_definitions%ROWTYPE; v_existing UUID;
    v_trigger_at TIMESTAMPTZ; v_hold_until TIMESTAMPTZ; v_status TEXT; v_delivered_at TIMESTAMPTZ;
BEGIN
    SELECT id INTO v_existing FROM public.payout_eligibility_records WHERE seller_order_id = p_seller_order_id;
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
    SELECT * INTO v_so FROM public.seller_orders WHERE id = p_seller_order_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SELLER_ORDER_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    v_policy_id := public.resolve_payout_policy(v_so.seller_id, v_so.currency_code, p_as_of);
    IF v_policy_id IS NULL THEN RAISE EXCEPTION 'PAYOUT_POLICY_NOT_FOUND_FOR_SELLER_CURRENCY' USING ERRCODE = 'P0001'; END IF;
    SELECT * INTO v_policy FROM public.payout_policy_definitions WHERE rule_version_id = v_policy_id;
    IF v_policy.release_trigger_code = 'DELIVERED' THEN
        SELECT max(delivered_at) INTO v_delivered_at FROM public.shipments WHERE seller_order_id = v_so.id AND status = 'DELIVERED';
        IF v_so.fulfillment_status IN ('DELIVERED','PARTIALLY_RETURNED','RETURNED') AND v_delivered_at IS NOT NULL THEN
            v_trigger_at := v_delivered_at;
        END IF;
    ELSIF v_policy.release_trigger_code = 'SELLER_ORDER_COMPLETED' THEN
        IF v_so.lifecycle_status IN ('COMPLETED','CLOSED') THEN v_trigger_at := COALESCE(v_so.completed_at, v_so.closed_at, v_so.updated_at); END IF;
    ELSE
        v_trigger_at := NULL;
    END IF;
    IF v_trigger_at IS NULL THEN
        v_status := 'PENDING_TRIGGER'; v_hold_until := NULL;
    ELSE
        v_hold_until := v_trigger_at + make_interval(secs => v_policy.hold_period_seconds::DOUBLE PRECISION);
        v_status := CASE WHEN v_hold_until <= p_as_of THEN 'ELIGIBLE' ELSE 'HOLDING' END;
    END IF;
    INSERT INTO public.payout_eligibility_records (seller_order_id, order_id, seller_id, currency_code, payout_policy_rule_version_id,
        release_trigger_code, trigger_occurred_at, hold_until, status, correlation_id, metadata)
    VALUES (v_so.id, v_so.order_id, v_so.seller_id, v_so.currency_code, v_policy_id, v_policy.release_trigger_code, v_trigger_at,
        v_hold_until, v_status, p_correlation_id, jsonb_build_object('policy_rule_version_id', v_policy_id))
    RETURNING id INTO v_existing;
    RETURN v_existing;
END;
$function$;

-- BovedaNegra
CREATE FUNCTION public.evaluate_payout_eligibility(p_eligibility_record_id uuid, p_as_of timestamp with time zone DEFAULT CURRENT_TIMESTAMP)
 RETURNS text LANGUAGE plpgsql AS $function$
DECLARE
    v_rec public.payout_eligibility_records%ROWTYPE; v_so public.seller_orders%ROWTYPE; v_seller_status TEXT;
    v_policy public.payout_policy_definitions%ROWTYPE; v_delivered_at TIMESTAMPTZ; v_trigger_at TIMESTAMPTZ;
    v_hold_until TIMESTAMPTZ; v_status TEXT; v_block_reason TEXT;
BEGIN
    SELECT * INTO v_rec FROM public.payout_eligibility_records WHERE id = p_eligibility_record_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PAYOUT_ELIGIBILITY_RECORD_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
    IF v_rec.status IN ('RELEASED','CANCELLED') THEN RETURN v_rec.status; END IF;
    SELECT * INTO v_so FROM public.seller_orders WHERE id = v_rec.seller_order_id FOR SHARE;
    SELECT status INTO v_seller_status FROM public.sellers WHERE id = v_rec.seller_id;
    SELECT * INTO v_policy FROM public.payout_policy_definitions WHERE rule_version_id = v_rec.payout_policy_rule_version_id;
    v_trigger_at := v_rec.trigger_occurred_at;
    IF v_trigger_at IS NULL AND v_rec.release_trigger_code = 'DELIVERED' THEN
        SELECT max(delivered_at) INTO v_delivered_at FROM public.shipments WHERE seller_order_id = v_so.id AND status = 'DELIVERED';
        IF v_so.fulfillment_status IN ('DELIVERED','PARTIALLY_RETURNED','RETURNED') AND v_delivered_at IS NOT NULL THEN v_trigger_at := v_delivered_at; END IF;
    ELSIF v_trigger_at IS NULL AND v_rec.release_trigger_code = 'SELLER_ORDER_COMPLETED' THEN
        IF v_so.lifecycle_status IN ('COMPLETED','CLOSED') THEN v_trigger_at := COALESCE(v_so.completed_at, v_so.closed_at, v_so.updated_at); END IF;
    END IF;
    IF v_trigger_at IS NULL THEN
        v_status := 'PENDING_TRIGGER'; v_hold_until := NULL; v_block_reason := NULL;
    ELSE
        v_hold_until := v_trigger_at + make_interval(secs => v_policy.hold_period_seconds::DOUBLE PRECISION);
        IF v_policy.require_seller_active AND v_seller_status <> 'ACTIVE' THEN
            v_status := 'BLOCKED'; v_block_reason := 'SELLER_NOT_ACTIVE';
        ELSIF v_policy.block_open_return AND EXISTS (SELECT 1 FROM public.return_requests rr WHERE rr.seller_order_id = v_so.id AND rr.status NOT IN ('REJECTED','CANCELLED','CLOSED')) THEN
            v_status := 'BLOCKED'; v_block_reason := 'OPEN_RETURN';
        ELSIF v_policy.block_open_dispute AND v_so.dispute_status IN ('OPEN','ACTION_REQUIRED','UNDER_REVIEW') THEN
            v_status := 'BLOCKED'; v_block_reason := 'OPEN_DISPUTE';
        ELSIF EXISTS (SELECT 1 FROM public.nx_payment_incidents i WHERE i.order_id = v_so.order_id AND i.status = 'OPEN') THEN
            v_status := 'BLOCKED'; v_block_reason := 'PAYMENT_INCIDENT';
        ELSIF v_hold_until > p_as_of THEN
            v_status := 'HOLDING'; v_block_reason := NULL;
        ELSE
            v_status := 'ELIGIBLE'; v_block_reason := NULL;
        END IF;
    END IF;
    UPDATE public.payout_eligibility_records SET trigger_occurred_at = v_trigger_at, hold_until = v_hold_until, status = v_status,
           block_reason_code = v_block_reason, evaluated_at = p_as_of WHERE id = v_rec.id;
    RETURN v_status;
END;
$function$;

-- BovedaNegra
CREATE FUNCTION public.release_eligible_seller_order_funds(p_eligibility_record_id uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_correlation_id uuid DEFAULT NULL::uuid, p_as_of timestamp with time zone DEFAULT CURRENT_TIMESTAMP)
 RETURNS uuid LANGUAGE plpgsql AS $function$
DECLARE
    v_rec public.payout_eligibility_records%ROWTYPE; v_policy public.payout_policy_definitions%ROWTYPE; v_status TEXT;
    v_pending NUMERIC(20,8); v_reserve NUMERIC(20,8); v_available NUMERIC(20,8); v_decimals INTEGER;
    v_available_batch UUID; v_reserve_batch UUID; v_reserve_release_id UUID;
BEGIN
    PERFORM public.evaluate_payout_eligibility(p_eligibility_record_id, p_as_of);
    SELECT * INTO v_rec FROM public.payout_eligibility_records WHERE id = p_eligibility_record_id FOR UPDATE;
    v_status := v_rec.status;
    IF v_status = 'RELEASED' THEN RETURN v_rec.id; END IF;
    IF v_status <> 'ELIGIBLE' THEN RAISE EXCEPTION 'SELLER_ORDER_FUNDS_NOT_ELIGIBLE_FOR_RELEASE: %', v_status USING ERRCODE = 'P0001'; END IF;
    SELECT * INTO v_policy FROM public.payout_policy_definitions WHERE rule_version_id = v_rec.payout_policy_rule_version_id;
    SELECT decimal_places::INTEGER INTO v_decimals FROM public.currencies WHERE code = v_rec.currency_code;
    v_pending := public.seller_order_pending_ledger_balance(v_rec.seller_order_id);
    IF v_pending <= 0 THEN RAISE EXCEPTION 'SELLER_ORDER_HAS_NO_POSITIVE_PENDING_LEDGER_BALANCE' USING ERRCODE = 'P0001'; END IF;
    v_reserve := round(v_pending * v_policy.reserve_rate, v_decimals);
    v_available := v_pending - v_reserve;
    IF v_available > 0 THEN
        v_available_batch := public.move_seller_funds(v_rec.seller_id, v_rec.currency_code, 'SELLER_PENDING', 'SELLER_AVAILABLE', v_available,
            'SELLER_FUNDS_RELEASE_AVAILABLE', 'eligibility:' || v_rec.id::TEXT || ':available', v_rec.order_id, v_rec.seller_order_id,
            p_actor_user_id, p_correlation_id, 'Release eligible seller-order funds from pending to available.');
    END IF;
    IF v_reserve > 0 THEN
        v_reserve_batch := public.move_seller_funds(v_rec.seller_id, v_rec.currency_code, 'SELLER_PENDING', 'SELLER_RESERVE', v_reserve,
            'SELLER_FUNDS_RELEASE_RESERVE', 'eligibility:' || v_rec.id::TEXT || ':reserve', v_rec.order_id, v_rec.seller_order_id,
            p_actor_user_id, p_correlation_id, 'Move seller-order reserve portion from pending to reserve.');
        INSERT INTO public.seller_reserve_release_records (payout_eligibility_record_id, seller_order_id, seller_id, currency_code, amount,
            release_due_at, status, correlation_id)
        VALUES (v_rec.id, v_rec.seller_order_id, v_rec.seller_id, v_rec.currency_code, v_reserve,
            p_as_of + make_interval(secs => v_policy.reserve_hold_seconds::DOUBLE PRECISION),
            CASE WHEN v_policy.reserve_hold_seconds = 0 THEN 'ELIGIBLE' ELSE 'SCHEDULED' END, p_correlation_id)
        RETURNING id INTO v_reserve_release_id;
    END IF;
    UPDATE public.payout_eligibility_records SET pending_amount_at_evaluation = v_pending, reserve_amount = v_reserve,
           available_release_amount = v_available, available_ledger_batch_id = v_available_batch, reserve_ledger_batch_id = v_reserve_batch,
           status = 'RELEASED', released_at = p_as_of, evaluated_at = p_as_of
     WHERE id = v_rec.id;
    RETURN v_rec.id;
END;
$function$;
