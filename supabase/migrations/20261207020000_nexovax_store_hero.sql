-- Store hero (seller panel → Configuración → Hero de la tienda): the store's own headline, subtitle and the
-- products sliding behind them on its public page. Shape (validated by the API, catalog/hero.ts):
--   { "enabled": bool, "title": text, "subtitle": text, "productIds": [uuid, …] }  (at most 12 products, the store's own)
-- Null = never set: the store page shows no hero.
alter table public.seller_store_profiles add column if not exists hero jsonb;

comment on column public.seller_store_profiles.hero is
  'Hero de la tienda: {enabled, title, subtitle, productIds[]}; lo edita el vendedor y lo valida la API.';
