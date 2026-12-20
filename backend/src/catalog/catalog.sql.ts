import { realOrder } from '../common/live-orders';
import { productHasPreorderSql } from '../preorders/preorders.sql';
import { activeAffiliateProgramSql } from '../promotions/affiliates.sql';
import { SELLER_TRUST_SQL, sellerTrust } from '../common/seller-trust';
/**
 * Shared SQL fragments for catalog read models.
 * Prices come from the pricing domain (active variant_price_versions); stock is
 * the sum of available_to_sell across ACTIVE inventory items.
 */
export const ACTIVE_PRICE_LATERAL = (variantAlias: string, currencyParam: string) => `
  select vpv.id as price_version_id, vpv.amount, vpv.compare_at_amount
    from public.variant_price_versions vpv
   where vpv.variant_id = ${variantAlias}.id
     and vpv.currency_code = ${currencyParam}
     and vpv.status in ('ACTIVE','SCHEDULED') -- SCHEDULED: due price the minute job hasn't activated yet (flash deal start/end)
     and vpv.effective_from <= now()
     and (vpv.effective_to is null or vpv.effective_to > now())
   order by vpv.effective_from desc
   limit 1`;

/** End of the product's running flash deal (a store's own sale with a countdown), or null. */
export const FLASH_ENDS_SQL = (p: string) =>
  `(select min(fd.ends_at) from public.nx_flash_deals fd
     where fd.product_id = ${p}.id and fd.status = 'ACTIVE' and fd.starts_at <= now() and fd.ends_at > now())`;

/** Product views of the last 30 days, from the daily totals of product analytics (0 when it has none). */
export const MOST_VIEWED_SQL = (p: string) =>
  `coalesce((select sum(ds.views) from public.nx_product_daily_stats ds where ds.product_id = ${p}.id and ds.day > current_date - 30), 0)`;

/** Card-level projection for a product (one row per product). */
/** Commission rate (fraction, as text) the product's store pays affiliates on it, or null when none applies. */
export const AFFILIATE_RATE_SQL = (alias: string) => `(
    select affiliate.rate from (${activeAffiliateProgramSql(`${alias}.seller_id`)}) affiliate
     where affiliate.product_ids is null or affiliate.product_ids ? ${alias}.id::text
     limit 1)`;

export const PRODUCT_CARD_SELECT = (currencyParam: string) => `
  p.id, p.slug, p.title, p.short_description, p.status, p.created_at, p.published_at,
  p.category_id, c.name as category_name, c.slug as category_slug,
  s.id as seller_id, s.slug as seller_slug, coalesce(ssp.display_name, s.slug) as seller_name,
  ${SELLER_TRUST_SQL('s', 'seller_')},
  pr.min_amount as price, pr.compare_at as compare_at_price,
  (select pm.asset_id from public.product_media pm
     where pm.product_id = p.id and pm.media_role in ('COVER','GALLERY')
     order by pm.is_primary desc, pm.sort_order, pm.created_at limit 1) as image_id,
  coalesce(rv.avg_rating, 0)::numeric(3,2)::text as rating,
  coalesce(rv.review_count, 0)::int as review_count,
  coalesce(st.available, 0)::int as stock,
  coalesce(sold.qty, 0)::int as sold_count,
  (p.status in ('ACTIVE','OUT_OF_STOCK') and s.status = 'ACTIVE' and coalesce(st.available, 0) <= 0
    and ${productHasPreorderSql('p')}) as preorder_available,
  (case when p.status in ('ACTIVE','OUT_OF_STOCK') then ${AFFILIATE_RATE_SQL('p')} end) as affiliate_rate,
  ${FLASH_ENDS_SQL('p')} as flash_ends_at`;

export const PRODUCT_CARD_JOINS = (currencyParam: string) => `
  join public.sellers s on s.id = p.seller_id
  left join public.seller_store_profiles ssp on ssp.seller_id = s.id
  join public.categories c on c.id = p.category_id
  left join lateral (
    select min(ap.amount) as min_amount,
           (array_agg(ap.compare_at_amount order by ap.amount))[1] as compare_at
      from public.product_variants v
      cross join lateral (${ACTIVE_PRICE_LATERAL('v', currencyParam)}) ap
     where v.product_id = p.id and v.status = 'ACTIVE'
  ) pr on true
  left join lateral (
    select avg(r.rating) as avg_rating, count(*) as review_count
      from public.product_reviews r where r.product_id = p.id and r.status = 'PUBLISHED'
  ) rv on true
  left join lateral (
    select sum(ii.available_to_sell) as available
      from public.inventory_items ii
      join public.product_variants v2 on v2.id = ii.variant_id and v2.status = 'ACTIVE'
     where v2.product_id = p.id and ii.status = 'ACTIVE'
  ) st on true
  left join lateral (
    select sum(oi.quantity) as qty from public.order_items oi where oi.product_id = p.id and ${realOrder('oi.order_id')}
  ) sold on true`;

export function mapProductCard(r: any) {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    shortDescription: r.short_description,
    status: r.status,
    category: { id: r.category_id, name: r.category_name, slug: r.category_slug },
    seller: { id: r.seller_id, slug: r.seller_slug, name: r.seller_name, trust: sellerTrust(r, 'seller_') },
    price: r.price,
    compareAtPrice: r.compare_at_price,
    discountPercent:
      r.price && r.compare_at_price && Number(r.compare_at_price) > Number(r.price)
        ? Math.round((1 - Number(r.price) / Number(r.compare_at_price)) * 100)
        : null,
    imageUrl: r.image_id ? mediaUrl(r.image_id) : null,
    rating: Number(r.rating),
    reviewCount: r.review_count,
    stock: r.stock,
    preorderAvailable: r.preorder_available === true,
    soldCount: r.sold_count,
    affiliateCommissionEnabled: r.affiliate_rate != null,
    /** Store's configured affiliate commission (percent), shown on the card badge. */
    affiliateRatePercent: r.affiliate_rate != null ? Number((Number(r.affiliate_rate) * 100).toFixed(2)) : null,
    flashEndsAt: r.flash_ends_at ?? null,
    createdAt: r.created_at,
  };
}

export const mediaUrl = (assetId: string) => `/api/media/${assetId}`;
