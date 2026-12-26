-- Several addresses per store (2026-12-26). Off until an administrator turns it on.
--
-- * Setting shipping.locations (Admin → Configuración → Envíos): whether stores may add more addresses and how many.
--   While it is off no store can add one, and nothing changes for stores or buyers.
-- * One ACTIVE stock location per ship-from address, so the stock of an address is never counted in two places.
-- Run it BEFORE deploying the API. Additive: no stock, order, amount or balance changes. Safe to run more than once.

set lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'inventory_locations' and column_name = 'pickup_enabled') then
    raise exception 'Run 20261226200000_nexovax_store_pickup_base.sql first.';
  end if;
end $$;

create unique index if not exists nx_inventory_locations_one_per_address
  on public.inventory_locations (ship_from_address_id) where ship_from_address_id is not null and status = 'ACTIVE';

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('shipping.locations', 'Varias direcciones por tienda: si las tiendas pueden agregar más de una dirección con su propio stock, y cuántas como máximo.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;

reset lock_timeout;
