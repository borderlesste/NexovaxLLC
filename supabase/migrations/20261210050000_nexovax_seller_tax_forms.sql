-- NEXOVAX: US tax documentation of stores (W-9 / W-8BEN / W-8BEN-E) and Form 1099-K tracking.
--
-- * nx_seller_tax_forms: the tax form a store signs electronically from Vendedor → Finanzas → Datos
--   fiscales. One current form per store (SUBMITTED or APPROVED); a new one supersedes it. The taxpayer
--   identification number is stored encrypted by the API (AES-256-GCM, same key as other tax ids): only
--   its last 4 characters are readable here. The e-signature trail (signer, time, IP, user agent and the
--   certification text version) is kept with the form. W-8 forms expire at the end of the third calendar
--   year after signing.
-- * nx_seller_tax_reports: the team records that a Form 1099-K was filed for a store and tax year
--   (Admin → Finanzas → Impuestos), with the totals that were reported.
-- * Setting finance.tax_forms (Admin → Configuración → Comisiones → Formularios fiscales): payout gate,
--   1099-K thresholds (federal and per state), warning level and reminders.
-- Only the API (role nexovax_api_runtime) reads these tables; anon/authenticated have no access.
-- Idempotent: safe to run more than once.

create table if not exists public.nx_seller_tax_forms (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.sellers(id) on delete cascade,
  form_type text not null check (form_type in ('W9', 'W8BEN', 'W8BENE')),
  form_revision text not null,
  status text not null default 'SUBMITTED' check (status in ('SUBMITTED', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
  name text not null,
  business_name text,
  tax_classification text,
  fatca_status text,
  country_code varchar(2) not null,
  address_line1 text not null,
  address_line2 text,
  city text not null,
  region text,
  postal_code text,
  address_country_code varchar(2) not null,
  tin_type text not null check (tin_type in ('SSN', 'EIN', 'ITIN', 'FOREIGN')),
  tin_ciphertext bytea not null,
  tin_last4 text not null,
  encryption_key_version integer not null,
  us_tin_type text check (us_tin_type in ('SSN', 'EIN', 'ITIN')),
  us_tin_ciphertext bytea,
  us_tin_last4 text,
  birth_date date,
  backup_withholding boolean not null default false,
  signer_name text not null,
  signer_capacity text,
  signed_by uuid not null,
  signed_at timestamptz not null default now(),
  signer_ip text,
  signer_user_agent text,
  certification_version text not null,
  expires_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists nx_seller_tax_forms_one_current on public.nx_seller_tax_forms (seller_id) where status in ('SUBMITTED', 'APPROVED');
create index if not exists nx_seller_tax_forms_seller on public.nx_seller_tax_forms (seller_id, created_at desc);
create index if not exists nx_seller_tax_forms_queue on public.nx_seller_tax_forms (status, created_at) where status = 'SUBMITTED';

create table if not exists public.nx_seller_tax_reports (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.sellers(id) on delete cascade,
  tax_year integer not null check (tax_year between 2000 and 2100),
  form_code text not null default '1099K' check (form_code in ('1099K')),
  gross_amount numeric(18, 2) not null,
  transactions integer not null,
  currency_code varchar(3) not null,
  reference text,
  filed_by uuid not null,
  filed_at timestamptz not null default now(),
  unique (seller_id, tax_year, form_code)
);

alter table public.nx_seller_tax_forms enable row level security;
alter table public.nx_seller_tax_reports enable row level security;
revoke all on public.nx_seller_tax_forms from anon, authenticated;
revoke all on public.nx_seller_tax_reports from anon, authenticated;
grant select, insert, update on public.nx_seller_tax_forms to nexovax_api_runtime;
grant select, insert, update, delete on public.nx_seller_tax_reports to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.tax_forms', 'Formularios fiscales de las tiendas (W-9 / W-8BEN): requisito para retirar, umbrales del 1099-K y recordatorios.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
