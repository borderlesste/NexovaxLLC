-- Seller confirms the carrier picked up the package (or it left the store).
-- Records when and who; the shipment status itself keeps following the carrier.
alter table public.shipments
  add column if not exists picked_up_at timestamptz,
  add column if not exists picked_up_by_user_id uuid references public.users(id) on delete set null;

alter table public.shipments drop constraint if exists chk_shipments_picked_up_after_shipped;
alter table public.shipments add constraint chk_shipments_picked_up_after_shipped
  check (picked_up_at is null or shipped_at is not null);

create index if not exists idx_shipments_awaiting_pickup
  on public.shipments (seller_id, shipped_at)
  where picked_up_at is null and status in ('SHIPPED','IN_TRANSIT');
