-- Pickup points («Hubs»), first part: sign-up and review (2026-12-24).
--
-- A person applies from Mi cuenta → Hub with the point's data, photos and a sworn declaration; an administrator
-- investigates and approves (with a low limit), asks for corrections or rejects in Admin → Hubs. Nothing here moves
-- packages or money. Applications stay CLOSED until an administrator opens a country in Admin → Hubs → Ajustes
-- (setting hubs.program, no countries by default).
--
-- * nx_hub_applications: what was declared and how the review ended. One open application per account.
-- * nx_hub_files: photos of the premises, ID document and photo of the person in charge. They live in the PRIVATE
--   bucket nx-hub-documents; the API streams them to administrators only and logs every view. The ID and the
--   person's photo are deleted N days after the decision (Admin → Configuración → Seguridad).
-- * nx_hub_declarations: the exact text accepted on every submission, its hash, when and from where, and a copy of
--   the data declared. The API can add rows but not change or delete them.
-- * nx_hubs: the approved points with their limits. One per account that is not closed.
-- * nx_hub_events: who did what and when (add only).
-- Additive: no existing table, order, amount or balance changes. Safe to run more than once.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('nx-hub-documents', 'nx-hub-documents', false, 10485760, array['application/pdf','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.nx_hub_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  status text not null default 'PENDING' check (status in ('PENDING','CHANGES_REQUESTED','APPROVED','REJECTED','CANCELLED')),
  country_code varchar(2) not null check (country_code in ('DO','HT')),
  point_name text not null check (length(point_name) between 2 and 120),
  contact_name text not null check (length(contact_name) between 2 and 120),
  phone text not null check (length(phone) between 7 and 20),
  region text check (region is null or length(region) <= 100),
  city text not null check (length(city) between 2 and 100),
  sector text not null check (length(sector) between 2 and 100),
  address_line text not null check (length(address_line) between 3 and 200),
  reference text check (reference is null or length(reference) <= 200),
  hours jsonb not null check (jsonb_typeof(hours) = 'array' and jsonb_array_length(hours) between 1 and 21),
  capacity_packages integer not null check (capacity_packages between 1 and 10000),
  submissions integer not null default 1 check (submissions > 0),
  submitted_at timestamptz not null default now(),
  -- Review. Checks and internal note are never shown to the applicant.
  checks jsonb not null default '{}'::jsonb check (jsonb_typeof(checks) = 'object'),
  internal_note text check (internal_note is null or length(internal_note) <= 2000),
  decision_reason text check (decision_reason is null or decision_reason in ('PHOTOS','DOCUMENT','ADDRESS','CONTACT','HOURS_CAPACITY','UNVERIFIED','MISMATCH','REQUIREMENTS','AREA_COVERED','OTHER')),
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nx_hub_app_review_chk check (status not in ('APPROVED','REJECTED','CHANGES_REQUESTED') or reviewed_at is not null),
  constraint nx_hub_app_reason_chk check (status not in ('REJECTED','CHANGES_REQUESTED') or decision_reason is not null)
);
create unique index if not exists nx_hub_app_one_open on public.nx_hub_applications (user_id) where status in ('PENDING','CHANGES_REQUESTED');
create index if not exists nx_hub_app_user on public.nx_hub_applications (user_id, created_at desc);
create index if not exists nx_hub_app_status on public.nx_hub_applications (status, submitted_at);
create index if not exists nx_hub_app_phone on public.nx_hub_applications (phone);

create table if not exists public.nx_hub_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  -- Null while the person is still filling in the form; those are deleted the next day if never sent.
  application_id uuid references public.nx_hub_applications(id) on delete cascade,
  kind text not null check (kind in ('EXTERIOR','INTERIOR','ID_DOCUMENT','CONTACT_PHOTO')),
  storage_key text not null unique,
  original_filename text not null,
  mime_type text not null check (mime_type in ('application/pdf','image/webp')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  purge_after timestamptz,
  deleted_at timestamptz
);
create index if not exists nx_hub_files_application on public.nx_hub_files (application_id) where application_id is not null;
create index if not exists nx_hub_files_user on public.nx_hub_files (user_id);
create index if not exists nx_hub_files_purge on public.nx_hub_files (purge_after) where deleted_at is null and purge_after is not null;

create table if not exists public.nx_hub_declarations (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.nx_hub_applications(id) on delete cascade,
  submission integer not null check (submission > 0),
  locale text not null check (locale in ('es','en','fr','ht','pt')),
  declaration_text text not null,
  text_sha256 text not null check (text_sha256 ~ '^[0-9a-f]{64}$'),
  declared jsonb not null,
  accepted_at timestamptz not null default now(),
  ip text,
  user_agent text,
  constraint nx_hub_declarations_once unique (application_id, submission)
);

create table if not exists public.nx_hubs (
  id uuid primary key default gen_random_uuid(),
  public_number bigint generated always as identity (start with 1001),
  application_id uuid not null unique references public.nx_hub_applications(id),
  user_id uuid not null references public.users(id),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','SUSPENDED','CLOSED')),
  country_code varchar(2) not null check (country_code in ('DO','HT')),
  name text not null,
  contact_name text not null,
  phone text not null,
  region text,
  city text not null,
  sector text not null,
  address_line text not null,
  reference text,
  hours jsonb not null,
  capacity_packages integer not null check (capacity_packages between 1 and 10000),
  currency_code varchar(3) not null,
  max_package_value numeric(12,2) not null check (max_package_value > 0),
  max_held_value numeric(12,2) not null check (max_held_value >= max_package_value),
  status_reason text check (status_reason is null or length(status_reason) <= 500),
  status_changed_at timestamptz not null default now(),
  approved_by uuid,
  approved_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists nx_hubs_one_per_user on public.nx_hubs (user_id) where status <> 'CLOSED';
create index if not exists nx_hubs_place on public.nx_hubs (country_code, city) where status = 'ACTIVE';
create index if not exists nx_hubs_phone on public.nx_hubs (phone);

create table if not exists public.nx_hub_events (
  id bigint generated always as identity primary key,
  application_id uuid not null references public.nx_hub_applications(id) on delete cascade,
  hub_id uuid references public.nx_hubs(id) on delete cascade,
  file_id uuid,
  actor_id uuid,
  action text not null check (action in ('SUBMIT','RESUBMIT','CANCEL','VIEW_FILE','CHECKS','REQUEST_CHANGES','APPROVE','REJECT','LIMITS','SUSPEND','REACTIVATE','CLOSE','PURGE_FILE')),
  details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists nx_hub_events_application on public.nx_hub_events (application_id, created_at);

alter table public.nx_hub_applications enable row level security;
alter table public.nx_hub_files enable row level security;
alter table public.nx_hub_declarations enable row level security;
alter table public.nx_hubs enable row level security;
alter table public.nx_hub_events enable row level security;
revoke all on public.nx_hub_applications, public.nx_hub_files, public.nx_hub_declarations, public.nx_hubs, public.nx_hub_events from anon, authenticated;
grant select, insert, update on public.nx_hub_applications, public.nx_hub_files, public.nx_hubs to nexovax_api_runtime;
-- Evidence: the API adds rows and reads them, nothing else.
grant select, insert on public.nx_hub_declarations, public.nx_hub_events to nexovax_api_runtime;

-- Account deletion (Admin → Usuarios): applications that never became a Hub disappear whole; for a closed Hub the
-- point and its history stay without the person's data. The API deletes the stored files before calling it.
create or replace function public.nx_hub_forget_user(p_user uuid)
returns integer
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare n integer;
begin
  if exists (select 1 from public.nx_hubs where user_id = p_user and status <> 'CLOSED') then
    raise exception 'HUB_NOT_CLOSED' using errcode = '55000';
  end if;
  if exists (select 1 from public.nx_hub_files where user_id = p_user and deleted_at is null) then
    raise exception 'HUB_FILES_PENDING' using errcode = '55000';
  end if;
  delete from public.nx_hub_files where user_id = p_user;
  delete from public.nx_hub_applications a where a.user_id = p_user and not exists (select 1 from public.nx_hubs h where h.application_id = a.id);
  get diagnostics n = row_count;
  update public.nx_hub_declarations d
     set declared = d.declared - 'contactName' - 'phone', ip = null, user_agent = null
    from public.nx_hub_applications a where a.id = d.application_id and a.user_id = p_user;
  update public.nx_hub_applications set contact_name = 'Usuario eliminado', phone = '0000000', internal_note = null, updated_at = now() where user_id = p_user;
  update public.nx_hubs set contact_name = 'Usuario eliminado', phone = '0000000', updated_at = now() where user_id = p_user;
  return n;
end $function$;
-- Supabase grants new functions to the browser roles by default: only the API may run this one.
revoke all on function public.nx_hub_forget_user(uuid) from public, anon, authenticated;
grant execute on function public.nx_hub_forget_user(uuid) to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('hubs.program', 'Hubs (puntos de recogida): países donde se aceptan solicitudes, documentos que se piden, límites iniciales y texto de la declaración.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
