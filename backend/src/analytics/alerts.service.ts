import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { isColorOption } from '../common/variant-options-i18n';
import { DbService } from '../db/db.service';
import { badRequest, conflict, notFound } from '../common/errors';
import { MailService } from '../mail/mail.service';
import { SettingsService } from '../settings/settings.service';

/** A drop must be at least this much (relative) to be worth telling the buyer. */
const MIN_DROP = 0.01;
const PRICE_NOTICE_DAYS = 7;
const MAX_PRICE_NOTICES_PER_USER_RUN = 5;
/** Products named in the photos-without-color notice (the rest are counted). */
const PHOTO_NOTICE_LIST = 5;

export type PhotoNoticeRow = {
  id: string; seller_id: string; title: string; media_ids: string[];
  options: { name: string; display_type: string | null; values: number }[];
};

/**
 * Products that need the notice: sold in two or more colors (the color option, found like the product page
 * finds it: a color word, else swatches) and with photos the store can't match to a color.
 */
export function photoNoticeProducts(rows: PhotoNoticeRow[]): PhotoNoticeRow[] {
  return rows.filter((r) => {
    const color = r.options.find((o) => isColorOption(o.name)) ?? r.options.find((o) => o.display_type === 'SWATCH');
    return !!color && color.values >= 2 && r.media_ids.length > 0;
  });
}

/** Same products with the same unmatched photos → same key: the store hears about them once, again only if they change. */
export function photoNoticeKey(sellerId: string, products: PhotoNoticeRow[]): string {
  const fingerprint = products.map((p) => `${p.id}:${[...p.media_ids].sort().join(',')}`).sort().join('|');
  return `photos-no-color:${sellerId}:${createHash('sha256').update(fingerprint).digest('hex').slice(0, 24)}`;
}

/** Current price of a product: its cheapest active variant price. */
const PRICE_SQL = (p: string) => `(select min(vpv.amount) from public.product_variants v join public.variant_price_versions vpv on vpv.variant_id = v.id and vpv.status = 'ACTIVE'
                                   where v.product_id = ${p})`;
const STOCK_SQL = (p: string, variant: string) => `(select coalesce(sum(ii.available_to_sell),0) from public.inventory_items ii join public.product_variants v on v.id = ii.variant_id
                                   where v.product_id = ${p} and ii.status = 'ACTIVE' and (${variant} is null or v.id = ${variant}))`;

/**
 * Buyer product alerts (phase 2): back in stock on request, and price drops on the
 * products in the buyer's favorites or cart. Runs on a schedule and right after a store
 * changes a product or its stock.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly db: DbService,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------ store owners / followers
  /**
   * Daily notice to each active store with variants at or below their «Stock mínimo», counting all their addresses (Vendedor → Inventario).
   * One per store and day; the store's STORE notification preferences apply. Admin switch: features.low_stock_notices.
   */
  async lowStockNotices() {
    if (!(await this.settings.get('features.low_stock_notices'))) return 0;
    const rows = await this.db.many<{ seller_id: string; total: number; items: { title: string; variant: string | null; available: number }[] }>(
      `with low as (
         select v.seller_id, p.title, v.title as variant, ii.available::int as available
           from (select variant_id, coalesce(sum(available_to_sell), 0) as available, coalesce(max(low_stock_threshold), 5) as minimum
                   from public.inventory_items where status = 'ACTIVE' group by variant_id) ii
           join public.product_variants v on v.id = ii.variant_id and v.status = 'ACTIVE'
           join public.products p on p.id = v.product_id and p.status in ('ACTIVE', 'OUT_OF_STOCK')
           join public.sellers s on s.id = v.seller_id and s.status = 'ACTIVE' and s.owner_user_id is not null
          where ii.available <= ii.minimum)
       select l.seller_id, count(*)::int as total,
              (select json_agg(x) from (select title, variant, available from low l2 where l2.seller_id = l.seller_id order by available, title limit 5) x) as items
         from low l group by l.seller_id`,
    );
    const day = new Date().toISOString().slice(0, 10);
    let sent = 0;
    for (const r of rows) {
      await this.mail
        .sellerLowStock(r.seller_id, r.items ?? [], r.total, `low-stock:${r.seller_id}:${day}`)
        .then(() => sent++)
        .catch((e) => this.logger.warn(`low stock ${r.seller_id}: ${e.message}`));
    }
    return sent;
  }

  /**
   * Daily notice (bell + e-mail) to each store with published products sold in two or more colors whose photos
   * have no color: when the buyer moves through the photos, the page can't tell which color those show, so
   * «Comprar» keeps the last color chosen. Products whose photos changed in the last `photoNoticeGraceHours`
   * wait (the AI «Fotos por color» or the seller may still link them). Admin: Asistente de IA → Fotos por color.
   */
  async photosWithoutColorNotices() {
    const s = await this.settings.get('catalog.ai_assistant');
    if (!s.photoNoticeEnabled) return 0;
    const rows = await this.db.many<PhotoNoticeRow>(
      `select p.id, p.seller_id, p.title,
              (select coalesce(json_agg(m.id order by m.sort_order, m.id), '[]') from public.product_media m
                where m.product_id = p.id and m.media_role in ('COVER','GALLERY')
                  and not exists (select 1 from public.product_variants v where v.id = m.variant_id and v.status = 'ACTIVE')) as media_ids,
              (select coalesce(json_agg(json_build_object('name', o.name, 'display_type', o.display_type,
                        'values', (select count(distinct a.option_value_id) from public.product_option_values ov
                                     join public.variant_option_assignments a on a.option_value_id = ov.id
                                     join public.product_variants v on v.id = a.variant_id and v.status = 'ACTIVE'
                                    where ov.option_id = o.id)) order by o.sort_order, o.id), '[]')
                 from public.product_options o where o.product_id = p.id) as options
         from public.products p
         join public.sellers s on s.id = p.seller_id and s.status = 'ACTIVE' and s.owner_user_id is not null
        where p.status in ('ACTIVE', 'OUT_OF_STOCK')
          and (select count(*) from public.product_variants v where v.product_id = p.id and v.status = 'ACTIVE') > 1
          and exists (select 1 from public.product_media m where m.product_id = p.id and m.media_role in ('COVER','GALLERY')
                        and not exists (select 1 from public.product_variants v where v.id = m.variant_id and v.status = 'ACTIVE'))
          and not exists (select 1 from public.product_media m where m.product_id = p.id
                            and greatest(m.created_at, m.updated_at) > now() - make_interval(hours => $1::int))`,
      [s.photoNoticeGraceHours],
    );
    const bySeller = new Map<string, PhotoNoticeRow[]>();
    for (const r of photoNoticeProducts(rows)) bySeller.set(r.seller_id, [...(bySeller.get(r.seller_id) ?? []), r]);
    let sent = 0;
    for (const [sellerId, products] of bySeller) {
      const items = products.slice(0, PHOTO_NOTICE_LIST).map((p) => ({ id: p.id, title: p.title, photos: p.media_ids.length }));
      await this.mail
        .sellerPhotosWithoutColor(sellerId, items, products.length, photoNoticeKey(sellerId, products))
        .then((r) => { if (r !== 'DUPLICATE') sent++; })
        .catch((e) => this.logger.warn(`photos without color ${sellerId}: ${e.message}`));
    }
    return sent;
  }

  /**
   * Followers hear when a store publishes a product for the first time: at most one notice per store,
   * follower and day (it names the first new product and counts the rest). Buyers' PRODUCT_ALERTS
   * preferences apply. Admin switch: features.follower_new_product_notices.
   */
  async followerNewProductNotices() {
    if (!(await this.settings.get('features.follower_new_product_notices'))) return 0;
    const stores = await this.db.many<{ seller_id: string; store: string; store_slug: string; owner_user_id: string | null; product_slug: string; product_title: string; count: number }>(
      `select s.id as seller_id, coalesce(ssp.display_name, s.slug) as store, s.slug as store_slug, s.owner_user_id,
              (array_agg(p.slug order by p.published_at))[1] as product_slug, (array_agg(p.title order by p.published_at))[1] as product_title,
              count(*)::int as count
         from public.products p join public.sellers s on s.id = p.seller_id and s.status = 'ACTIVE'
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where p.status = 'ACTIVE' and p.published_at > now() - interval '2 hours'
        group by s.id, ssp.display_name`,
    );
    const day = new Date().toISOString().slice(0, 10);
    let sent = 0;
    for (const st of stores) {
      const followers = await this.db.many<{ user_id: string }>(
        `select f.user_id from public.seller_followers f join public.users u on u.id = f.user_id and u.status = 'ACTIVE'
          where f.seller_id = $1 and f.user_id is distinct from $2::uuid
            and not exists (select 1 from public.seller_members m where m.seller_id = $1 and m.user_id = f.user_id and m.status = 'ACTIVE')
            and not exists (select 1 from public.email_deliveries d where d.dedupe_key = 'followed-store:' || $1 || ':' || f.user_id || ':' || $3)`,
        [st.seller_id, st.owner_user_id, day],
      );
      for (const f of followers) {
        await this.mail
          .followedStoreNewProduct(f.user_id, { sellerId: st.seller_id, store: st.store, storeSlug: st.store_slug, productSlug: st.product_slug, productTitle: st.product_title, count: st.count },
            `followed-store:${st.seller_id}:${f.user_id}:${day}`)
          .then(() => sent++)
          .catch((e) => this.logger.warn(`followed store ${st.seller_id}: ${e.message}`));
      }
    }
    return sent;
  }

  // ------------------------------------------------------------------ buyer
  async list(userId: string, productId?: string) {
    const rows = await this.db.many(
      `select a.id, a.product_id, a.variant_id, a.status, a.created_at, a.notified_at, p.slug, p.title, v.title as variant_title,
              ${STOCK_SQL('p.id', 'a.variant_id')}::int as stock,
              p.status in ('ACTIVE','OUT_OF_STOCK') and exists (select 1 from public.sellers s where s.id = p.seller_id and s.status = 'ACTIVE') as available
         from public.nx_product_alerts a join public.products p on p.id = a.product_id left join public.product_variants v on v.id = a.variant_id
        where a.user_id = $1 and ($2::uuid is null or a.product_id = $2) and (a.status = 'ACTIVE' or a.notified_at > now() - interval '30 days')
          -- Asked again after the last notice: only the one still waiting.
          and (a.status = 'ACTIVE' or not exists (select 1 from public.nx_product_alerts n where n.user_id = a.user_id and n.product_id = a.product_id
                                                   and n.variant_id is not distinct from a.variant_id and n.created_at > a.created_at and (n.status = 'ACTIVE' or n.notified_at is not null)))
        order by a.created_at desc, a.id limit 500`,
      [userId, productId ?? null],
    );
    return rows.map((r: any) => ({ id: r.id, productId: r.product_id, variantId: r.variant_id, status: r.status, createdAt: r.created_at, notifiedAt: r.notified_at, slug: r.slug, title: r.title, variant: r.variant_title, stock: r.stock, available: r.available }));
  }

  async create(userId: string, productId: string, variantId?: string | null) {
    const p = await this.db.one(
      `select p.id, p.seller_id, p.status, ${STOCK_SQL('p.id', '$2::uuid')}::int as stock,
              (select 1 from public.product_variants v where v.id = $2 and v.product_id = p.id) as variant_ok
         from public.products p where p.id = $1`,
      [productId, variantId ?? null],
    );
    if (!p || !['ACTIVE', 'OUT_OF_STOCK', 'PAUSED'].includes(p.status)) throw notFound('Producto');
    if (variantId && !p.variant_ok) throw badRequest('VARIANT_INVALID', 'La variante no pertenece a este producto.');
    if (p.stock > 0 && p.status === 'ACTIVE') throw conflict('PRODUCT_IN_STOCK', 'Este producto ya está disponible: puedes comprarlo ahora.');
    const own = await this.db.one(`select 1 from public.sellers where id = $1 and owner_user_id = $2`, [p.seller_id, userId]);
    if (own) throw badRequest('ALERT_OWN_PRODUCT', 'No puedes pedir avisos de tus propios productos.');
    await this.db.exec(
      `insert into public.nx_product_alerts (user_id, product_id, variant_id) values ($1,$2,$3)
       on conflict (user_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'ACTIVE' do nothing`,
      [userId, productId, variantId ?? null],
    );
    return this.list(userId, productId);
  }

  async cancel(userId: string, id: string) {
    const r = await this.db.one(`update public.nx_product_alerts set status = 'CANCELLED' where id = $1 and user_id = $2 and status = 'ACTIVE' returning product_id`, [id, userId]);
    if (!r) throw notFound('Aviso');
    return { ok: true };
  }

  /** Starts watching the price of a product the buyer saved or put in the cart. */
  async watch(userId: string, productId: string, source: 'FAVORITE' | 'CART') {
    await this.db.exec(
      `insert into public.nx_price_watches (user_id, product_id, reference_price, source)
       select $1, $2, ${PRICE_SQL('$2::uuid')}, $3 where ${PRICE_SQL('$2::uuid')} is not null
       on conflict (user_id, product_id) do nothing`,
      [userId, productId, source],
    ).catch((e) => this.logger.warn(`watch: ${e.message}`));
  }

  /** People waiting for each of a store's products to be back (aggregate, for its statistics). */
  async waitingBySeller(sellerId: string) {
    const rows = await this.db.many(
      `select a.product_id, count(*)::int as n from public.nx_product_alerts a join public.products p on p.id = a.product_id
        where p.seller_id = $1 and a.status = 'ACTIVE' group by a.product_id`,
      [sellerId],
    );
    return new Map(rows.map((r: any) => [r.product_id as string, r.n as number]));
  }

  // ------------------------------------------------------------------ detection
  /** Full run (schedule) or only some products (right after a store changes them). */
  async scan(productIds?: string[]) {
    const ids = productIds?.length ? productIds : null;
    const stock = await this.backInStock(ids);
    const price = await this.priceDrops(ids);
    return { stock, price };
  }

  /** Fire-and-forget check after a store edits a product or adjusts stock. */
  touch(productIds: string[]) {
    if (!productIds.length) return;
    setImmediate(() => this.scan(productIds).catch((e) => this.logger.warn(`alerts touch: ${e.message}`)));
  }

  /** Free preorder reservations wait for the inventory like a back-in-stock request (also covers older reservations). */
  private async syncPreorders(ids: string[] | null) {
    await this.db.exec(
      `insert into public.nx_product_alerts (user_id, product_id, variant_id)
       select distinct r.buyer_id, v.product_id, v.id
         from public.nx_preorder_reservations r join public.nx_preorder_offers o on o.id = r.offer_id
         join public.product_variants v on v.id = o.variant_id
        where r.cancelled_at is null and o.status in ('OPEN','IN_STOCK','EXPIRED') and ($1::uuid[] is null or v.product_id = any($1))
          and not exists (select 1 from public.nx_product_alerts a where a.user_id = r.buyer_id and a.variant_id = v.id and a.created_at >= r.created_at)
       on conflict (user_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'ACTIVE' do nothing`,
      [ids],
    ).catch((e) => this.logger.warn(`preorder alerts: ${e.message}`));
  }

  private async backInStock(ids: string[] | null) {
    const currency = await this.settings.currency();
    await this.syncPreorders(ids);
    const due = await this.db.many(
      `select a.id, a.user_id, p.id as product_id, p.slug, p.title, ${PRICE_SQL('p.id')}::text as price,
              coalesce(ssp.display_name, s.slug) as store,
              exists (select 1 from public.nx_preorder_reservations r join public.nx_preorder_offers o on o.id = r.offer_id
                       join public.product_variants pv on pv.id = o.variant_id
                      where r.buyer_id = a.user_id and r.cancelled_at is null and pv.product_id = p.id
                        and (a.variant_id is null or pv.id = a.variant_id)) as preorder
         from public.nx_product_alerts a join public.products p on p.id = a.product_id and p.status = 'ACTIVE'
         join public.sellers s on s.id = p.seller_id and s.status = 'ACTIVE' left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where a.status = 'ACTIVE' and ($1::uuid[] is null or a.product_id = any($1)) and ${STOCK_SQL('p.id', 'a.variant_id')} > 0
        limit 500`,
      [ids],
    );
    for (const a of due) {
      const claimed = await this.db.one(`update public.nx_product_alerts set status = 'SENT', notified_at = now() where id = $1 and status = 'ACTIVE' returning id`, [a.id]);
      if (!claimed) continue;
      const prod = { id: a.product_id, slug: a.slug, title: a.title, price: a.price ?? '0', currency, store: a.store };
      await (a.preorder ? this.mail.preorderAvailable(a.user_id, prod, `alert-stock:${a.id}`) : this.mail.productAlert(a.user_id, 'STOCK', prod, `alert-stock:${a.id}`))
        .catch((e) => this.logger.warn(`stock alert ${a.id}: ${e.message}`));
    }
    return due.length;
  }

  private async priceDrops(ids: string[] | null) {
    const currency = await this.settings.currency();
    // Watch favorites and active cart lines (new watches start at today's price); forget the rest.
    await this.db.exec(
      `insert into public.nx_price_watches (user_id, product_id, reference_price, source)
       select w.user_id, w.product_id, ${PRICE_SQL('w.product_id')}, min(w.source)
         from (select cf.user_id, cf.product_id, 'FAVORITE' as source from public.customer_favorites cf
               union all
               select c.customer_id, ci.product_id, 'CART' from public.cart_items ci join public.carts c on c.id = ci.cart_id
                where ci.status = 'ACTIVE' and c.customer_id is not null) w
        where ($1::uuid[] is null or w.product_id = any($1)) and ${PRICE_SQL('w.product_id')} is not null
        group by w.user_id, w.product_id
       on conflict (user_id, product_id) do nothing`,
      [ids],
    );
    await this.db.exec(
      `delete from public.nx_price_watches pw where ($1::uuid[] is null or pw.product_id = any($1))
         and not exists (select 1 from public.customer_favorites cf where cf.user_id = pw.user_id and cf.product_id = pw.product_id)
         and not exists (select 1 from public.cart_items ci join public.carts c on c.id = ci.cart_id
                          where ci.status = 'ACTIVE' and c.customer_id = pw.user_id and ci.product_id = pw.product_id)`,
      [ids],
    );
    // A price that went up becomes the new reference (the next drop is measured from it).
    await this.db.exec(
      `update public.nx_price_watches pw set reference_price = ${PRICE_SQL('pw.product_id')}, updated_at = now()
        where ($1::uuid[] is null or pw.product_id = any($1)) and ${PRICE_SQL('pw.product_id')} > pw.reference_price`,
      [ids],
    );
    const drops = await this.db.many(
      `select pw.user_id, pw.product_id, pw.reference_price::text as previous, ${PRICE_SQL('p.id')}::text as price, p.slug, p.title,
              coalesce(ssp.display_name, s.slug) as store
         from public.nx_price_watches pw join public.products p on p.id = pw.product_id and p.status = 'ACTIVE'
         join public.sellers s on s.id = p.seller_id and s.status = 'ACTIVE' left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where ($1::uuid[] is null or pw.product_id = any($1))
          and ${PRICE_SQL('p.id')} <= pw.reference_price * (1 - $2::numeric) and ${PRICE_SQL('p.id')} < pw.reference_price - 0.009
          and ${STOCK_SQL('p.id', 'null::uuid')} > 0
          and (pw.last_notified_at is null or pw.last_notified_at < now() - make_interval(days => $3::int))
          and s.owner_user_id <> pw.user_id
        order by pw.user_id, (pw.reference_price - ${PRICE_SQL('p.id')}) / nullif(pw.reference_price, 0) desc
        limit 1000`,
      [ids, MIN_DROP, PRICE_NOTICE_DAYS],
    );
    const perUser = new Map<string, number>();
    let sent = 0;
    for (const d of drops) {
      const n = perUser.get(d.user_id) ?? 0;
      if (n >= MAX_PRICE_NOTICES_PER_USER_RUN) continue;
      const claimed = await this.db.one(
        `update public.nx_price_watches set reference_price = $3, last_notified_at = now(), updated_at = now()
          where user_id = $1 and product_id = $2 and reference_price = $4 returning user_id`,
        [d.user_id, d.product_id, d.price, d.previous],
      );
      if (!claimed) continue;
      perUser.set(d.user_id, n + 1);
      sent++;
      await this.mail.productAlert(d.user_id, 'PRICE', { id: d.product_id, slug: d.slug, title: d.title, price: d.price, previous: d.previous, currency, store: d.store },
        `alert-price:${d.user_id}:${d.product_id}:${Date.now()}`).catch((e) => this.logger.warn(`price alert: ${e.message}`));
    }
    return sent;
  }
}
