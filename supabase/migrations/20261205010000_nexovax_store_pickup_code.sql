-- Store pickup: the buyer shows a code at the store and the seller confirms the pickup with it.
-- Every shipment gets its own random 6-digit code (existing rows included); only the buyer sees it.
alter table public.shipments
  add column if not exists pickup_code text not null default lpad((floor(random() * 1000000))::int::text, 6, '0'),
  add column if not exists pickup_code_attempts integer not null default 0;

alter table public.shipments drop constraint if exists chk_shipments_pickup_code;
alter table public.shipments add constraint chk_shipments_pickup_code
  check (pickup_code ~ '^[0-9]{6}$' and pickup_code_attempts >= 0);

-- picked_up_at now means "the buyer collected it at the store" (not a carrier pickup).
drop index if exists public.idx_shipments_awaiting_pickup;
comment on column public.shipments.picked_up_at is 'Store pickup: when the seller confirmed, with the buyer''s code, that the buyer collected the order.';
