-- NEXOVAX: photos ↔ colors (the AI links each product photo to its color), made safe to run at scale.
--  * nx_product_photo_color_runs: one row per product. The analysis is claimed here before any photo is
--    downloaded or Claude is called (one analysis at a time per product, across servers), and the result
--    is kept with a fingerprint of the photos, colors and model: the same inputs are never analyzed twice
--    (also when nothing matched), and a failed analysis is retried a limited number of times.
--  * nx_product_photo_ai_usage: photo analyses per day (UTC), per store and for the whole marketplace
--    (scope 'global'), reserved before Claude is called (limits in setting catalog.ai_assistant).
--  * nx_photo_color_batches: the admin batch («Vincular productos existentes») with its own counters; only
--    one runs at a time, and its progress survives a restart and reads the same from every server.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_product_photo_color_runs (
  product_id uuid primary key references public.products(id) on delete cascade,
  fingerprint text not null,
  status text not null check (status in ('RUNNING', 'LINKED', 'NO_MATCH', 'FAILED', 'STALE', 'SKIPPED')),
  reason text,
  attempts integer not null default 0 check (attempts >= 0),
  photos_linked integer not null default 0,
  claim_token uuid,
  claimed_until timestamptz,
  source text not null default 'auto' check (source in ('auto', 'batch')),
  updated_at timestamptz not null default now()
);

create table if not exists public.nx_product_photo_ai_usage (
  scope text not null,
  day date not null,
  uses integer not null default 0 check (uses >= 0),
  primary key (scope, day)
);

create table if not exists public.nx_photo_color_batches (
  id uuid primary key default gen_random_uuid(),
  status text not null check (status in ('RUNNING', 'DONE', 'STOPPED', 'INTERRUPTED')),
  stop_reason text,
  total integer not null default 0,
  done integer not null default 0,
  analyzed integer not null default 0,
  products integer not null default 0,
  photos integer not null default 0,
  no_match integer not null default 0,
  skipped integer not null default 0,
  failed integer not null default 0,
  stale integer not null default 0,
  started_by uuid,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists nx_photo_color_batches_one_running on public.nx_photo_color_batches ((true)) where status = 'RUNNING';
create index if not exists nx_photo_color_batches_started on public.nx_photo_color_batches (started_at desc);

alter table public.nx_product_photo_color_runs enable row level security;
alter table public.nx_product_photo_ai_usage enable row level security;
alter table public.nx_photo_color_batches enable row level security;
revoke all on public.nx_product_photo_color_runs from anon, authenticated;
revoke all on public.nx_product_photo_ai_usage from anon, authenticated;
revoke all on public.nx_photo_color_batches from anon, authenticated;
grant select, insert, update, delete on public.nx_product_photo_color_runs to nexovax_api_runtime;
grant select, insert, update, delete on public.nx_product_photo_ai_usage to nexovax_api_runtime;
grant select, insert, update, delete on public.nx_photo_color_batches to nexovax_api_runtime;

update public.system_setting_definitions
   set description = 'Asistente de IA del editor de productos: activo, modelo de Claude, análisis por tienda al día y límites de «Fotos por color».'
 where key = 'catalog.ai_assistant';
