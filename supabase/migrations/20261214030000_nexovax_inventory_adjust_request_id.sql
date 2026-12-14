-- Seller stock adjustments carry the request id of the screen that sent them (correlation_id), so a
-- retried request is applied once (SellerService.adjustStock). This index keeps that lookup fast.
-- Optional for correctness: the API works without it, only slower on stores with many adjustments.
create index if not exists idx_inventory_adjustments_seller_correlation
  on public.inventory_adjustments (seller_id, correlation_id)
  where correlation_id is not null;
