-- NEXOVAX: Brazilian Portuguese ('pt') as the fifth marketplace language (2026-12-08).
-- The language checks of product translations, their job queue and search analytics listed only
-- es/en/fr/ht; they now accept 'pt' too. Nothing else changes: users.locale and settings are free text
-- validated by the API. After deploying the API, press Admin → Configuración → General → Traducción de
-- productos → «Traducir productos existentes» to add the Portuguese version of products already translated.
-- Idempotent: safe to run more than once.

do $$
declare r record;
begin
  -- Drop whatever check constraint currently restricts each language column (names were generated).
  for r in
    select c.conrelid::regclass::text as tbl, c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'c'
       and ((c.conrelid = 'public.nx_product_translations'::regclass and a.attname = 'locale')
         or (c.conrelid = 'public.nx_product_translation_jobs'::regclass and a.attname = 'source_locale')
         or (c.conrelid = 'public.nx_search_queries'::regclass and a.attname = 'locale'))
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

alter table public.nx_product_translations
  add constraint nx_product_translations_locale_check check (locale in ('es','en','fr','ht','pt'));
alter table public.nx_product_translation_jobs
  add constraint nx_product_translation_jobs_source_locale_check check (source_locale is null or source_locale in ('es','en','fr','ht','pt'));
alter table public.nx_search_queries
  add constraint nx_search_queries_locale_check check (locale is null or locale in ('es','en','fr','ht','pt'));
