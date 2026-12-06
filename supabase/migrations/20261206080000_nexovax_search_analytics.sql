-- NEXOVAX: search analytics for the admin (Admin → Búsquedas).
-- Every search typed on the home page, the catalog, the header or Ctrl+K is stored normalized
-- (lower case, no accents, single spaces) with its language, the country the edge estimated and how
-- many products it found. No user, visitor id or IP is stored. A search is marked when it led to a
-- product click and when that product was then bought (order verified by the API).
-- Settings: search.analytics (on/off, retention days, ignored words, trend threshold, report size).
-- Idempotent: safe to run more than once.

create table if not exists public.nx_search_queries (
  id uuid primary key default gen_random_uuid(),
  term text not null check (char_length(term) between 2 and 100),
  locale text check (locale is null or locale in ('es','en','fr','ht')),
  country varchar(2) check (country is null or country ~ '^[A-Z]{2}$'),
  results integer not null check (results >= 0),
  source text not null check (source in ('HOME','CATALOG','HEADER','SHORTCUT','SUGGEST')),
  occurred_at timestamptz not null default now(),
  clicked_product_id uuid references public.products(id) on delete set null,
  clicked_at timestamptz,
  purchased_at timestamptz
);
create index if not exists ix_nx_search_queries_occurred on public.nx_search_queries (occurred_at desc);
create index if not exists ix_nx_search_queries_term on public.nx_search_queries (term, occurred_at desc);

alter table public.nx_search_queries enable row level security;
revoke all on public.nx_search_queries from anon, authenticated;
grant select, insert, update, delete on public.nx_search_queries to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('search.analytics', 'Analítica de búsquedas: registro activo, días que se conservan, palabras ignoradas y umbrales del informe.', 'OBJECT', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
