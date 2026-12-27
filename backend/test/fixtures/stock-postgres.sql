-- Fixture for test/stock-adjust-postgres.spec.ts (disposable PostgreSQL).
-- Tables keep only the columns the seller stock-adjustment path uses (types and the
-- variant/location unique key as in production). apply_inventory_adjustment is copied
-- verbatim from production BovedaNegra (2026-12-14).

create table public.product_variants (id uuid primary key, seller_id uuid not null, status text not null default 'ACTIVE');
create table public.inventory_locations (id uuid primary key, seller_id uuid not null, status text not null default 'ACTIVE',
  fulfillment_priority int not null default 1, fulfillment_enabled boolean not null default true, ship_from_address_id uuid, code text, name text not null default 'Almacén principal',
  location_type text, pickup_enabled boolean not null default true, pickup_hours text, pickup_instructions text, archived_at timestamptz,
  created_at timestamptz not null default current_timestamp, updated_at timestamptz not null default current_timestamp);
create table public.inventory_items (id uuid primary key default gen_random_uuid(), seller_id uuid not null, variant_id uuid not null,
  location_id uuid not null, on_hand bigint not null default 0, reserved bigint not null default 0, low_stock_threshold bigint,
  status text not null default 'ACTIVE', version bigint not null default 0, last_counted_at timestamptz,
  created_at timestamptz not null default current_timestamp, updated_at timestamptz not null default current_timestamp);
create unique index uq_inventory_items_variant_location on public.inventory_items (variant_id, location_id);
create table public.inventory_adjustments (id uuid primary key default gen_random_uuid(), seller_id uuid not null,
  adjustment_type text not null, status text not null default 'DRAFT', reason_code text not null, reason_text text,
  requested_by_user_id uuid not null, approved_by_user_id uuid, applied_by_user_id uuid,
  requested_at timestamptz not null default current_timestamp, approved_at timestamptz, applied_at timestamptz,
  correlation_id uuid, updated_at timestamptz not null default current_timestamp);
create table public.inventory_adjustment_items (id uuid primary key default gen_random_uuid(), adjustment_id uuid not null,
  inventory_item_id uuid not null, seller_id uuid not null, quantity_delta bigint not null, expected_on_hand bigint);
create table public.inventory_movements (id uuid primary key default gen_random_uuid(), inventory_item_id uuid not null,
  seller_id uuid not null, movement_type text not null, quantity_delta_on_hand bigint not null default 0,
  quantity_delta_reserved bigint not null default 0, resulting_on_hand bigint not null, resulting_reserved bigint not null,
  reference_type text, reference_id uuid, idempotency_key text, actor_user_id uuid, reason_code text, reason_text text,
  correlation_id uuid, metadata jsonb not null default '{}'::jsonb, occurred_at timestamptz not null default current_timestamp);
create unique index uq_inventory_movements_idempotency on public.inventory_movements (inventory_item_id, idempotency_key) where idempotency_key is not null;
create table public.inventory_adjustment_status_history (id uuid primary key default gen_random_uuid(), adjustment_id uuid not null,
  from_status text, to_status text not null, changed_by_user_id uuid, reason text, correlation_id uuid);

-- BovedaNegra (verbatim)
CREATE OR REPLACE FUNCTION public.apply_inventory_adjustment(p_adjustment_id uuid, p_actor_user_id uuid, p_correlation_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_adjustment public.inventory_adjustments%ROWTYPE;
    v_item RECORD;
    v_new_on_hand BIGINT;
    v_movement_type TEXT;
    v_item_count INTEGER := 0;
BEGIN
    SELECT *
      INTO v_adjustment
      FROM public.inventory_adjustments
     WHERE id = p_adjustment_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory adjustment not found'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_adjustment.status = 'APPLIED' THEN
        RETURN;
    END IF;

    IF v_adjustment.status <> 'APPROVED' THEN
        RAISE EXCEPTION 'INVALID_INVENTORY_ADJUSTMENT_TRANSITION'
            USING ERRCODE = 'P0001',
                  DETAIL = format('Cannot apply adjustment in status %s', v_adjustment.status);
    END IF;

    IF p_actor_user_id IS NULL THEN
        RAISE EXCEPTION 'Applying actor is required'
            USING ERRCODE = '22023';
    END IF;

    FOR v_item IN
        SELECT
            ai.id AS adjustment_item_id,
            ai.inventory_item_id,
            ai.seller_id,
            ai.quantity_delta,
            ai.expected_on_hand,
            i.on_hand,
            i.reserved
        FROM public.inventory_adjustment_items ai
        JOIN public.inventory_items i
          ON i.id = ai.inventory_item_id
         AND i.seller_id = ai.seller_id
        WHERE ai.adjustment_id = p_adjustment_id
        ORDER BY ai.inventory_item_id
        FOR UPDATE OF i
    LOOP
        v_item_count := v_item_count + 1;

        IF v_item.seller_id <> v_adjustment.seller_id THEN
            RAISE EXCEPTION 'INVENTORY_ADJUSTMENT_SELLER_MISMATCH'
                USING ERRCODE = 'P0001';
        END IF;

        IF v_item.expected_on_hand IS NOT NULL
           AND v_item.expected_on_hand <> v_item.on_hand THEN
            RAISE EXCEPTION 'INVENTORY_EXPECTED_STOCK_MISMATCH'
                USING ERRCODE = 'P0001',
                      DETAIL = format(
                          'Inventory item %s expected on_hand %s but current on_hand is %s',
                          v_item.inventory_item_id,
                          v_item.expected_on_hand,
                          v_item.on_hand
                      );
        END IF;

        IF v_adjustment.adjustment_type IN ('STOCK_IN', 'RETURN_RESTOCK')
           AND v_item.quantity_delta <= 0 THEN
            RAISE EXCEPTION 'Adjustment type % requires a positive quantity delta', v_adjustment.adjustment_type
                USING ERRCODE = '22023';
        END IF;

        IF v_adjustment.adjustment_type IN ('DAMAGE', 'LOSS')
           AND v_item.quantity_delta >= 0 THEN
            RAISE EXCEPTION 'Adjustment type % requires a negative quantity delta', v_adjustment.adjustment_type
                USING ERRCODE = '22023';
        END IF;

        v_new_on_hand := v_item.on_hand + v_item.quantity_delta;

        IF v_new_on_hand < 0 THEN
            RAISE EXCEPTION 'INVENTORY_ADJUSTMENT_WOULD_CREATE_NEGATIVE_STOCK'
                USING ERRCODE = 'P0001';
        END IF;

        IF v_new_on_hand < v_item.reserved THEN
            RAISE EXCEPTION 'INVENTORY_ADJUSTMENT_WOULD_INVALIDATE_RESERVATIONS'
                USING ERRCODE = 'P0001',
                      DETAIL = format(
                          'Inventory item %s has %s reserved units',
                          v_item.inventory_item_id,
                          v_item.reserved
                      );
        END IF;

        UPDATE public.inventory_items
           SET on_hand = v_new_on_hand,
               version = version + 1,
               last_counted_at = CASE
                   WHEN v_adjustment.adjustment_type = 'CYCLE_COUNT_CORRECTION'
                   THEN CURRENT_TIMESTAMP
                   ELSE last_counted_at
               END,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = v_item.inventory_item_id
           AND seller_id = v_item.seller_id;

        v_movement_type := CASE v_adjustment.adjustment_type
            WHEN 'STOCK_IN' THEN 'STOCK_IN'
            WHEN 'RETURN_RESTOCK' THEN 'RETURN_RESTOCK'
            WHEN 'DAMAGE' THEN 'DAMAGE'
            WHEN 'LOSS' THEN 'LOSS'
            WHEN 'CYCLE_COUNT_CORRECTION' THEN 'CYCLE_COUNT_CORRECTION'
            WHEN 'SYSTEM_CORRECTION' THEN 'SYSTEM_CORRECTION'
            ELSE 'MANUAL_ADJUSTMENT'
        END;

        INSERT INTO public.inventory_movements (
            inventory_item_id,
            seller_id,
            movement_type,
            quantity_delta_on_hand,
            quantity_delta_reserved,
            resulting_on_hand,
            resulting_reserved,
            reference_type,
            reference_id,
            idempotency_key,
            actor_user_id,
            reason_code,
            reason_text,
            correlation_id,
            metadata
        ) VALUES (
            v_item.inventory_item_id,
            v_item.seller_id,
            v_movement_type,
            v_item.quantity_delta,
            0,
            v_new_on_hand,
            v_item.reserved,
            'INVENTORY_ADJUSTMENT',
            v_adjustment.id,
            'ADJUSTMENT:' || v_adjustment.id::TEXT || ':' || v_item.inventory_item_id::TEXT,
            p_actor_user_id,
            v_adjustment.reason_code,
            v_adjustment.reason_text,
            COALESCE(p_correlation_id, v_adjustment.correlation_id),
            jsonb_build_object(
                'adjustment_type', v_adjustment.adjustment_type,
                'adjustment_item_id', v_item.adjustment_item_id
            )
        );
    END LOOP;

    IF v_item_count = 0 THEN
        RAISE EXCEPTION 'Inventory adjustment has no items'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.inventory_adjustments
       SET status = 'APPLIED',
           applied_by_user_id = p_actor_user_id,
           applied_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
     WHERE id = p_adjustment_id;

    INSERT INTO public.inventory_adjustment_status_history (
        adjustment_id,
        from_status,
        to_status,
        changed_by_user_id,
        reason,
        correlation_id
    ) VALUES (
        p_adjustment_id,
        'APPROVED',
        'APPLIED',
        p_actor_user_id,
        'Approved inventory adjustment applied to stock.',
        COALESCE(p_correlation_id, v_adjustment.correlation_id)
    );
END;
$function$;
