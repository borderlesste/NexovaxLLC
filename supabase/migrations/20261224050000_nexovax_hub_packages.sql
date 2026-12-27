-- Pickup points («Hubs»), second part: the package and its delivery code (2026-12-24).
--
-- The buyer may choose a Hub as the delivery method; the store writes a box code on the parcel and photographs it
-- before sending it; the Hub receives it with a photo and hands it over only with the buyer's 6-digit code.
-- Nothing changes until an administrator opens a country in Admin → Hubs → Ajustes (setting hubs.delivery, no
-- countries by default). This file moves no money: the Hub's share is not paid by anything here.
--
-- * nx_product_hub_size: package size (S/M/L) the store declares for a product. Without it no Hub is offered.
-- * nx_hub_checkout_choices: the Hub, size and price terms the buyer accepted, written with the checkout. The Hub's
--   address is copied so the order keeps it even if the Hub changes later.
-- * nx_hub_packages: one per store order. The buyer's code never leaves the API except to the buyer.
-- * nx_hub_package_files: photo of the box before sending it (store) and on arrival (Hub), in the PRIVATE bucket
--   nx-hub-documents; deleted some days after the package ends.
-- * nx_hub_package_events: who did what and when (add only).
-- Run after 20261224030000. Additive: no existing order, amount or balance changes. Safe to run more than once.

do $$
begin
  if to_regclass('public.nx_hubs') is null then
    raise exception 'Run 20261224030000_nexovax_hub_applications.sql first.';
  end if;
end $$;

create table if not exists public.nx_product_hub_size (
  product_id uuid primary key references public.products(id) on delete cascade,
  seller_id uuid not null references public.sellers(id) on delete cascade,
  size text not null check (size in ('S','M','L')),
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists nx_product_hub_size_seller on public.nx_product_hub_size (seller_id);

create table if not exists public.nx_hub_checkout_choices (
  checkout_session_id uuid not null references public.checkout_sessions(id) on delete cascade,
  seller_id uuid not null references public.sellers(id) on delete cascade,
  hub_id uuid not null references public.nx_hubs(id),
  size text not null check (size in ('S','M','L')),
  units integer not null check (units > 0),
  currency_code varchar(3) not null,
  -- What the store's products cost the buyer after the coupon: base of the fee and value the Hub answers for.
  declared_value numeric(12,2) not null check (declared_value >= 0),
  fee numeric(12,2) not null check (fee >= 0),
  fee_terms jsonb not null check (jsonb_typeof(fee_terms) = 'object'),
  hub_snapshot jsonb not null check (jsonb_typeof(hub_snapshot) = 'object'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (checkout_session_id, seller_id)
);
create index if not exists nx_hub_choices_hub on public.nx_hub_checkout_choices (hub_id, created_at);

create table if not exists public.nx_hub_packages (
  id uuid primary key default gen_random_uuid(),
  seller_order_id uuid not null unique references public.seller_orders(id),
  order_id uuid not null references public.orders(id),
  seller_id uuid not null references public.sellers(id),
  hub_id uuid not null references public.nx_hubs(id),
  status text not null default 'CREATED' check (status in ('CREATED','SENT','AT_HUB','DELIVERED','TO_RETURN','RETURNED','CANCELLED','LOST')),
  -- Seven characters without look-alikes; the last one checks the other six (typing errors are caught).
  box_code text not null unique check (box_code ~ '^[2-9A-HJKMNP-RT-Y]{7}$'),
  size text not null check (size in ('S','M','L')),
  received_size text check (received_size is null or received_size in ('S','M','L')),
  currency_code varchar(3) not null,
  declared_value numeric(12,2) not null check (declared_value >= 0),
  fee numeric(12,2) not null check (fee >= 0),
  fee_terms jsonb not null,
  hub_snapshot jsonb not null,
  -- Buyer's code: only while the package waits at the Hub, and shown to nobody else.
  pickup_code text check (pickup_code is null or pickup_code ~ '^[0-9]{6}$'),
  pickup_attempts integer not null default 0 check (pickup_attempts >= 0),
  locked_at timestamptz,
  -- Store's code to take back a package nobody collected.
  return_code text check (return_code is null or return_code ~ '^[0-9]{6}$'),
  return_attempts integer not null default 0 check (return_attempts >= 0),
  condition text check (condition is null or condition in ('OK','DAMAGED')),
  condition_note text check (condition_note is null or length(condition_note) <= 300),
  resolution_note text check (resolution_note is null or length(resolution_note) <= 500),
  pickup_deadline timestamptz,
  reminded_at timestamptz,
  sent_at timestamptz,
  received_at timestamptz,
  delivered_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nx_hub_pkg_waiting_chk check (status <> 'AT_HUB' or (received_at is not null and pickup_code is not null and pickup_deadline is not null)),
  constraint nx_hub_pkg_return_chk check ((status = 'TO_RETURN') = (return_code is not null)),
  constraint nx_hub_pkg_code_gone_chk check (pickup_code is null or status = 'AT_HUB')
);
create index if not exists nx_hub_packages_hub on public.nx_hub_packages (hub_id, status);
create index if not exists nx_hub_packages_order on public.nx_hub_packages (order_id);
create index if not exists nx_hub_packages_seller on public.nx_hub_packages (seller_id);
create index if not exists nx_hub_packages_open on public.nx_hub_packages (status, pickup_deadline) where status in ('CREATED','SENT','AT_HUB','TO_RETURN');

create table if not exists public.nx_hub_package_files (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.nx_hub_packages(id) on delete cascade,
  kind text not null check (kind in ('DROPOFF','CHECKIN')),
  storage_key text not null unique,
  mime_type text not null check (mime_type = 'image/webp'),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid,
  created_at timestamptz not null default now(),
  purge_after timestamptz,
  deleted_at timestamptz
);
create index if not exists nx_hub_package_files_package on public.nx_hub_package_files (package_id);
create index if not exists nx_hub_package_files_purge on public.nx_hub_package_files (purge_after) where deleted_at is null and purge_after is not null;

create table if not exists public.nx_hub_package_events (
  id bigint generated always as identity primary key,
  package_id uuid not null references public.nx_hub_packages(id) on delete cascade,
  actor_id uuid,
  actor_role text not null check (actor_role in ('SYSTEM','SELLER','HUB','ADMIN')),
  action text not null check (action in ('CREATE','PHOTO','SEND','CHECKIN','CODE_WRONG','LOCK','UNLOCK','DELIVER','REMIND','EXPIRE','EXTEND','RETURN_CODE_WRONG','RETURN','LOST','CANCEL','VIEW_FILE','PURGE_FILE')),
  details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists nx_hub_package_events_package on public.nx_hub_package_events (package_id, id);

alter table public.nx_product_hub_size enable row level security;
alter table public.nx_hub_checkout_choices enable row level security;
alter table public.nx_hub_packages enable row level security;
alter table public.nx_hub_package_files enable row level security;
alter table public.nx_hub_package_events enable row level security;
revoke all on public.nx_product_hub_size, public.nx_hub_checkout_choices, public.nx_hub_packages, public.nx_hub_package_files, public.nx_hub_package_events from anon, authenticated;
grant select, insert, update, delete on public.nx_product_hub_size to nexovax_api_runtime;
-- What the buyer accepted is evidence: written once, with the checkout.
grant select, insert on public.nx_hub_checkout_choices, public.nx_hub_package_events to nexovax_api_runtime;
grant select, insert, update on public.nx_hub_packages, public.nx_hub_package_files to nexovax_api_runtime;

-- An approved Hub's address, phone, hours and capacity can now be corrected: the change is kept in its history.
alter table public.nx_hub_events drop constraint if exists nx_hub_events_action_check;
alter table public.nx_hub_events add constraint nx_hub_events_action_check
  check (action in ('SUBMIT','RESUBMIT','CANCEL','VIEW_FILE','CHECKS','REQUEST_CHANGES','APPROVE','REJECT','LIMITS','SUSPEND','REACTIVATE','CLOSE','PURGE_FILE','EDIT'));

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('hubs.delivery', 'Hubs (puntos de recogida): países donde se puede elegir un Hub en la compra, tarifas por tamaño, intentos del código y días de espera.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
