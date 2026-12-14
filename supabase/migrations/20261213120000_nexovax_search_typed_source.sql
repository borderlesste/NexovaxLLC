-- Admin → Búsquedas: searches typed in a box and left without pressing Buscar or opening a
-- suggestion are saved too, with source TYPED (setting search.analytics.logTyped).
-- Safe before or after the API deploy: it only widens the allowed values.
alter table public.nx_search_queries drop constraint if exists nx_search_queries_source_check;
alter table public.nx_search_queries
  add constraint nx_search_queries_source_check
  check (source in ('HOME','CATALOG','HEADER','SHORTCUT','SUGGEST','TYPED'));
