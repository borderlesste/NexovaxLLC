-- Mark of a tax class picked by the seller that staff have not approved yet (2026-12-25).
--
-- The seller can give a product its own tax class. The mark stays until Admin → Moderación approves the product, so
-- it can't be published with an unreviewed class, whatever the order of the steps (draft, pause, resume).
-- Additive: no product has its own class today, so none is marked and nothing goes to review.
-- Safe to run more than once. Run it before deploying the API.

set lock_timeout = '5s';

alter table public.products add column if not exists tax_class_pending boolean not null default false;

comment on column public.products.tax_class_pending is 'The seller changed tax_class and staff have not approved it yet: the product can''t be published until they do.';

reset lock_timeout;
