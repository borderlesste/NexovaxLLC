-- NEXOVAX: seller recruitment kit (Admin → Captación).
-- nx_seller_acquisitions keeps, for each store, the campaign of the owner's first visit (utm_source,
-- utm_medium, utm_campaign, utm_content and the landing page) when it registered within the attribution
-- window. Only campaign labels are stored: no IP, no visitor id. The browser keeps them only with analytics
-- consent (or for the current tab), and the API drops values older than recruitment.kit.attributionDays.
-- Setting recruitment.kit: channels, message templates and report rules, all editable in the admin.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_seller_acquisitions (
  seller_id uuid primary key references public.sellers(id) on delete cascade,
  utm_source text not null check (utm_source ~ '^[a-z0-9._-]{1,60}$'),
  utm_medium text check (utm_medium is null or utm_medium ~ '^[a-z0-9._-]{1,60}$'),
  utm_campaign text check (utm_campaign is null or utm_campaign ~ '^[a-z0-9._-]{1,60}$'),
  utm_content text check (utm_content is null or utm_content ~ '^[a-z0-9._-]{1,60}$'),
  landing_path text check (landing_path is null or (char_length(landing_path) <= 200 and landing_path like '/%')),
  first_seen_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists ix_nx_seller_acquisitions_source on public.nx_seller_acquisitions (utm_source, utm_medium, utm_campaign);

alter table public.nx_seller_acquisitions enable row level security;
revoke all on public.nx_seller_acquisitions from anon, authenticated;
grant select, insert, update, delete on public.nx_seller_acquisitions to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('recruitment.kit', 'Captación de vendedores: canales y enlaces con UTM, plantillas de mensajes en 5 idiomas y reglas del informe de tiendas captadas.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
