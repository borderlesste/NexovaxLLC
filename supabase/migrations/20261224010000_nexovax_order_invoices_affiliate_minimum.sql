-- Per-order invoices for the stores and the affiliate payout minimum (2026-12-24).
--
-- * nx_order_invoice_shares: which order invoices the team sent to a store (Admin → Pedidos → pedido → Factura →
--   «Enviar al vendedor») and when. Invoices show the commission, so a store opens one only if it is here or if
--   «Mostrar el desglose de comisión al vendedor» is on. The invoice itself is not stored: it is always built from
--   the amounts frozen with the order and its completed refunds.
-- * Setting finance.affiliate_payouts (Admin → Configuración → Comisiones → Pagos a afiliados): smallest amount paid
--   to an affiliate. Until an admin saves it, the API uses 25; this row is only needed to save another amount.
-- Additive: no existing table, amount, balance or ledger entry changes. Safe to run more than once.
create table if not exists public.nx_order_invoice_shares (
  seller_order_id uuid primary key references public.seller_orders(id),
  seller_id uuid not null references public.sellers(id),
  first_sent_at timestamptz not null default now(),
  last_sent_at timestamptz not null default now(),
  emailed_at timestamptz,
  times_sent integer not null default 1 check (times_sent > 0),
  sent_by uuid
);
create index if not exists nx_order_invoice_shares_seller on public.nx_order_invoice_shares (seller_id, last_sent_at desc);

alter table public.nx_order_invoice_shares enable row level security;
revoke all on public.nx_order_invoice_shares from anon, authenticated;
grant select, insert, update on public.nx_order_invoice_shares to nexovax_api_runtime;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.affiliate_payouts', 'Pagos a afiliados: monto mínimo disponible para pagarles (0 = sin mínimo).', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
