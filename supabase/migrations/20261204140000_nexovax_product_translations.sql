-- Product translations (2026-12-04).
-- Sellers write a product in one language; the API translates the title, descriptions, size guide and
-- SEO texts into the other marketplace languages (es, en, fr, ht) in the background and serves them by
-- the visitor's language. A seller can correct any language in the product editor: a corrected
-- language (is_manual) is never overwritten by the automatic translation. Missing language → original.
-- · nx_product_translations: one row per product and language (never the product's own language).
-- · nx_product_translation_jobs: background queue, one row per product (source hash, status, retries).
-- Settings: Admin → Configuración → General → Traducción de productos (catalog.translation).
-- Idempotent: safe to run more than once.

create table if not exists public.nx_product_translations (
  product_id uuid not null references public.products(id) on delete cascade,
  locale text not null check (locale in ('es','en','fr','ht')),
  title text not null check (char_length(title) between 1 and 300),
  short_description text check (short_description is null or char_length(short_description) <= 1000),
  description text check (description is null or char_length(description) <= 12000),
  size_guide text check (size_guide is null or char_length(size_guide) <= 12000),
  meta_title text check (meta_title is null or char_length(meta_title) <= 300),
  meta_description text check (meta_description is null or char_length(meta_description) <= 1000),
  is_manual boolean not null default false,
  -- hash of the original texts this row was made from (the editor flags a correction made on older text)
  source_hash text not null,
  provider text,
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (product_id, locale)
);

create table if not exists public.nx_product_translation_jobs (
  product_id uuid primary key references public.products(id) on delete cascade,
  status text not null default 'PENDING' check (status in ('PENDING','DONE','FAILED')),
  source_locale text check (source_locale is null or source_locale in ('es','en','fr','ht')),
  source_hash text not null,
  attempts int not null default 0,
  last_error text check (last_error is null or char_length(last_error) <= 1000),
  next_attempt_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ix_nx_product_translation_jobs_due on public.nx_product_translation_jobs (next_attempt_at) where status = 'PENDING';

do $$
declare t text;
begin
  foreach t in array array['nx_product_translations','nx_product_translation_jobs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to nexovax_api_runtime', t);
  end loop;
end $$;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('catalog.translation', 'Traducción automática de productos (título, descripciones, guía de tallas y SEO) a los idiomas del marketplace.', 'OBJECT', '["GLOBAL"]', 'PUBLIC', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
