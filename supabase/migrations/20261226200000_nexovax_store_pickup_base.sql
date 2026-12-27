-- Store pickup, base (2026-12-26). One address per store, as today.
--
-- * inventory_locations: each store turns pickup on or off and writes its opening hours and instructions.
--   Every existing location keeps pickup on, exactly as it works now.
-- * shipments: until when a pickup order waits at the store, its reminder and how many times the store gave more time.
--   Orders already waiting get theirs from the API's hourly job, counted from that day.
-- * nx_uncollected_pickup(store order): every parcel of it was left ready at the store and went back to the shelf.
-- * nx_create_cancellation_refund gets one more case: a pickup order nobody collected can be refunded in full. If the
--   function is not the version this file knows, everything stops here and nothing is changed.
-- * Setting shipping.pickup (Admin → Configuración → Envíos): days to collect, reminder and extra time.
-- Run it BEFORE deploying the API. Additive: no order, amount or balance changes. Safe to run more than once.

set lock_timeout = '5s';

do $$
begin
  if to_regclass('public.nx_hub_refunds') is null then
    raise exception 'Run 20261224070000_nexovax_hub_money.sql first.';
  end if;
end $$;

-- ------------------------------------------------------------------ the store's side
alter table public.inventory_locations
  add column if not exists pickup_enabled boolean not null default true,
  add column if not exists pickup_hours text,
  add column if not exists pickup_instructions text;
alter table public.inventory_locations drop constraint if exists nx_inventory_locations_pickup_chk;
alter table public.inventory_locations add constraint nx_inventory_locations_pickup_chk
  check (coalesce(length(pickup_hours), 0) <= 200 and coalesce(length(pickup_instructions), 0) <= 500);
comment on column public.inventory_locations.pickup_enabled is 'The store lets buyers collect their orders here.';

-- ------------------------------------------------------------------ the deadline of each order
alter table public.shipments
  add column if not exists pickup_deadline timestamptz,
  add column if not exists pickup_reminded_at timestamptz,
  add column if not exists pickup_expired_notified_at timestamptz,
  add column if not exists pickup_extensions integer not null default 0;
comment on column public.shipments.pickup_deadline is 'Store pickup: until when the order waits at the store. Null when it is not a store pickup.';
create index if not exists nx_shipments_pickup_waiting on public.shipments (pickup_deadline)
  where pickup_deadline is not null and picked_up_at is null;

-- ------------------------------------------------------------------ refund of an order nobody collected
create or replace function public.nx_uncollected_pickup(p_seller_order uuid)
returns boolean language sql stable set search_path = pg_catalog, public as $function$
  select count(*) > 0 and bool_and(sh.actual_carrier_code is not distinct from 'PICKUP' and sh.status = 'RETURNED' and sh.picked_up_at is null)
    from public.shipments sh where sh.seller_order_id = p_seller_order and sh.status <> 'CANCELLED';
$function$;
revoke all on function public.nx_uncollected_pickup(uuid) from public, anon, authenticated;
grant execute on function public.nx_uncollected_pickup(uuid) to nexovax_api_runtime;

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

select pg_temp.nx_patch('public.nx_create_cancellation_refund(uuid, uuid, uuid, uuid, text, uuid)', 'nx_uncollected_pickup',
  $a$(oi.fulfilled_quantity > 0 or oi.shipped_quantity > 0) and not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id)$a$,
  $b$(oi.fulfilled_quantity > 0 or oi.shipped_quantity > 0) and not public.nx_uncollected_pickup(so.id) and not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id)$b$,
  $a$(sh.status = 'DELIVERED' or not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id))$a$,
  $b$(sh.status = 'DELIVERED' or (not public.nx_uncollected_pickup(so.id) and not exists (select 1 from public.nx_hub_refunds h where h.cancellation_id = c.id)))$b$,
  $a$then 'Paquete de un Hub que no llegó al comprador' else$a$,
  $b$then 'Paquete de un Hub que no llegó al comprador' when public.nx_uncollected_pickup(so.id) then 'Pedido listo en la tienda que no se retiró' else$b$);

-- ------------------------------------------------------------------ setting
insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('shipping.pickup', 'Retiro en tienda: días para recoger el pedido, recordatorio, tiempo extra que puede dar la tienda y si las tiendas nuevas empiezan con el retiro activado.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;

reset lock_timeout;
