-- NEXOVAX: Admin → Capacidad (what fails, what is healthy and what needs more resources).
--
-- * nx_capacity_samples: measurements of each resource (memory, processor, database, e-mails, files).
-- * nx_capacity_states: current state of each resource and service, and the change waiting to be confirmed.
-- * nx_capacity_events: history of changes of state and of server starts.
-- * nx_capacity_jobs: scheduled tasks whose last runs failed.
-- * nx_capacity_database(): size of the database and of the files, and open connections. It runs with its owner's
--   rights because the API's role does not see other roles' connections; it returns totals only.
-- * Setting platform.capacity: thresholds, alerts and what each plan includes.
-- Only the API (role nexovax_api_runtime) uses them. Idempotent: safe to run more than once.

create table if not exists public.nx_capacity_samples (
  metric text not null check (char_length(metric) between 1 and 40),
  sampled_at timestamptz not null default now(),
  instance text not null default '' check (char_length(instance) <= 120),
  used double precision not null check (used >= 0),
  max_value double precision check (max_value > 0),
  primary key (metric, sampled_at, instance)
);
create index if not exists nx_capacity_samples_at on public.nx_capacity_samples (sampled_at);

create table if not exists public.nx_capacity_states (
  subject text primary key check (char_length(subject) between 1 and 40),
  state text not null check (state in ('OK', 'WATCH', 'INCREASE', 'FAILING', 'OFF')),
  since timestamptz not null default now(),
  pending text check (pending in ('OK', 'WATCH', 'INCREASE', 'FAILING')),
  pending_count integer not null default 0 check (pending_count >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.nx_capacity_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  kind text not null check (kind in ('STATE', 'START')),
  subject text not null check (char_length(subject) between 1 and 40),
  from_state text,
  to_state text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists nx_capacity_events_at on public.nx_capacity_events (occurred_at desc);

create table if not exists public.nx_capacity_jobs (
  job text primary key check (char_length(job) between 1 and 80),
  failures integer not null default 0 check (failures >= 0),
  last_failed_at timestamptz,
  last_error text
);

alter table public.nx_capacity_samples enable row level security;
alter table public.nx_capacity_states enable row level security;
alter table public.nx_capacity_events enable row level security;
alter table public.nx_capacity_jobs enable row level security;
revoke all on public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events, public.nx_capacity_jobs from anon, authenticated;
grant select, insert, update, delete on public.nx_capacity_samples, public.nx_capacity_states, public.nx_capacity_events, public.nx_capacity_jobs to nexovax_api_runtime;

create or replace function public.nx_capacity_database()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $function$
  select jsonb_build_object(
    'databaseBytes', pg_database_size(current_database()),
    'connections', (select count(*) from pg_stat_activity where backend_type = 'client backend'),
    'maxConnections', current_setting('max_connections')::integer,
    'fileBytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.metadata ->> 'size' ~ '^[0-9]{1,18}$'),
    'files', (select count(*) from storage.objects)
  );
$function$;
revoke all on function public.nx_capacity_database() from public, anon, authenticated;
grant execute on function public.nx_capacity_database() to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('platform.capacity', 'Capacidad: porcentajes de aviso, avisos por campana y correo, y lo que incluye cada plan.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
