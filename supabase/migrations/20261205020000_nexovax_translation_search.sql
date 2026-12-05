-- Catalog search also finds products by their translated title and short description (es/en/fr/ht).
-- Normalized (lower case, no accents) copies are kept as generated columns so the search does not
-- normalize every translation on each query. Lookups go by product id (primary key), at most 3 rows
-- per product. Idempotent: safe to run more than once.

alter table public.nx_product_translations
  add column if not exists search_title text
    generated always as (public.nx_search_norm(title)) stored,
  add column if not exists search_text text
    generated always as (public.nx_search_norm(title || ' ' || coalesce(short_description, ''))) stored;

comment on column public.nx_product_translations.search_title is 'Search key of the translated title (nx_search_norm).';
comment on column public.nx_product_translations.search_text is 'Search key of the translated title + short description (nx_search_norm).';
