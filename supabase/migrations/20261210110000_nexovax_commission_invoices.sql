-- NEXOVAX: monthly commission invoice for each store.
--
-- Once a month ends, every store that paid commission gets an invoice from the marketplace operator for the
-- commission charged in that month (less commission returned on refunds) and, if the setting says so, the
-- charges the team made to its balance. Figures come from the ledger (PLATFORM_COMMISSION_REVENUE and
-- SELLER_ADJUSTMENT_REVENUE), months are cut in the time zone of finance.period_close.
-- An issued invoice is never edited: the team can void it with a reason and issue a new one (new number).
--
-- * nx_commission_invoices: the invoice with copies of the issuer and store details and its lines.
-- * nx_commission_invoice_counters: gapless numbering per prefix and year (PREFIX-YYYY-000001).
-- * Setting finance.commission_invoices (Admin → Configuración → Comisiones → Facturas de comisión).
-- Only the API (role nexovax_api_runtime) reads and writes these tables. Idempotent: safe to run more than once.

create table if not exists public.nx_commission_invoice_counters (
  prefix text not null,
  year integer not null,
  last_number integer not null default 0,
  primary key (prefix, year)
);

create table if not exists public.nx_commission_invoices (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  seller_id uuid not null references public.sellers(id) on delete restrict,
  period_month date not null check (extract(day from period_month) = 1),
  currency_code varchar(3) not null,
  status text not null default 'ISSUED' check (status in ('ISSUED', 'VOID')),
  subtotal numeric(18, 2) not null,
  tax_rate numeric(7, 4) not null default 0 check (tax_rate >= 0 and tax_rate < 1),
  tax_label text,
  tax_amount numeric(18, 2) not null default 0,
  total numeric(18, 2) not null,
  lines jsonb not null default '[]'::jsonb,
  issuer jsonb not null default '{}'::jsonb,
  bill_to jsonb not null default '{}'::jsonb,
  notes text,
  period_starts_at timestamptz not null,
  period_ends_at timestamptz not null,
  issued_at timestamptz not null default now(),
  issued_by uuid,
  emailed_at timestamptz,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  replaces_invoice_id uuid references public.nx_commission_invoices(id),
  created_at timestamptz not null default now()
);
-- One valid invoice per store, month and currency.
create unique index if not exists nx_commission_invoices_one_active on public.nx_commission_invoices (seller_id, period_month, currency_code) where status = 'ISSUED';
create index if not exists nx_commission_invoices_seller on public.nx_commission_invoices (seller_id, period_month desc);
create index if not exists nx_commission_invoices_month on public.nx_commission_invoices (period_month desc);

alter table public.nx_commission_invoice_counters enable row level security;
alter table public.nx_commission_invoices enable row level security;
revoke all on public.nx_commission_invoice_counters from anon, authenticated;
revoke all on public.nx_commission_invoices from anon, authenticated;
grant select, insert, update on public.nx_commission_invoice_counters to nexovax_api_runtime;
grant select, insert, update on public.nx_commission_invoices to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.commission_invoices', 'Facturas mensuales de comisión a las tiendas: emisión automática, numeración, impuesto y aviso.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
