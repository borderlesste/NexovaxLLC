-- NEXOVAX: AI assistant of the seller product editor.
-- The seller uploads photos of a product and Claude suggests its listing (name, category, texts,
-- attributes, package size and SEO); the seller reviews it before publishing. Nothing is stored
-- about the photos or the answer: this table only counts the analyses of each store per day (UTC),
-- so the admin's daily limit (setting catalog.ai_assistant) caps the cost.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_product_ai_usage (
  seller_id uuid not null references public.sellers(id) on delete cascade,
  day date not null,
  uses integer not null default 0 check (uses >= 0),
  primary key (seller_id, day)
);

alter table public.nx_product_ai_usage enable row level security;
revoke all on public.nx_product_ai_usage from anon, authenticated;
grant select, insert, update, delete on public.nx_product_ai_usage to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('catalog.ai_assistant', 'Asistente de IA del editor de productos: activo, modelo de Claude y análisis por tienda al día.', 'OBJECT', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
