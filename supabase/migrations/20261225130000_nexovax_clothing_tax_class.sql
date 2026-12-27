-- New tax class CLOTHING («Ropa» in Admin → Categorías): everyday clothing and shoes (2026-12-25).
--
-- Stripe Tax applies the clothing rule of each US state to it; everywhere else it pays the standard rate.
-- Only the list of allowed values changes: no category, product, order or amount is modified.
-- Safe to run more than once. Run it before deploying the API.

begin;

set local lock_timeout = '5s';

alter table public.categories
  drop constraint if exists chk_categories_tax_class,
  add constraint chk_categories_tax_class check (tax_class in ('STANDARD','REDUCED','EXEMPT','CLOTHING'));

alter table public.products
  drop constraint if exists chk_products_tax_class,
  add constraint chk_products_tax_class check (tax_class is null or tax_class in ('STANDARD','REDUCED','EXEMPT','CLOTHING'));

comment on column public.categories.tax_class is 'Default tax class of products in the category: STANDARD, REDUCED, EXEMPT or CLOTHING.';
comment on column public.products.tax_class is 'Tax class override (STANDARD, REDUCED, EXEMPT, CLOTHING); null = the category''s class.';

commit;
