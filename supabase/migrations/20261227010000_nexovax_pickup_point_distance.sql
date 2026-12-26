-- Buyers choose where to collect their order and see how far it is (2026-12-27). Off until an administrator turns it on.
--
-- Cache of approximate coordinates of cities and postal codes (source: countries.dev, GeoNames data, CC BY 4.0), so each
-- one is asked for once. Only places: no street, no person and no order is stored here.
-- The switch is a new value inside the setting shipping.pickup (Admin → Configuración → Envíos → Retiro en tienda),
-- which already exists.
-- Run it BEFORE deploying the API. Additive: no stock, order, amount or balance changes. Safe to run more than once.

set lock_timeout = '5s';

create table if not exists public.nx_geo_coordinates (
  kind text not null check (kind in ('CITY', 'POSTAL')),
  country_code varchar(2) not null references public.countries(alpha2) on delete cascade,
  code text not null check (length(code) between 1 and 20),   -- GeoNames id of the city, or the postal code
  latitude numeric(8,5) check (latitude between -90 and 90),
  longitude numeric(8,5) check (longitude between -180 and 180),
  fetched_at timestamptz not null default now(),
  primary key (kind, country_code, code),
  -- Both or none: none means that the source does not know the place.
  check ((latitude is null) = (longitude is null))
);

alter table public.nx_geo_coordinates enable row level security;
revoke all on public.nx_geo_coordinates from anon, authenticated;
grant select, insert, update on public.nx_geo_coordinates to nexovax_api_runtime;

reset lock_timeout;
