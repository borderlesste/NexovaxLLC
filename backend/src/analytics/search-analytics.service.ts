import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { currentClientIp } from '../common/client-ip';
import { isIgnoredTerm, normalizeSearchTerm } from '../common/search-analytics-settings';
import { MailService } from '../mail/mail.service';

/** TYPED: written in a search box and left without pressing Buscar or opening a suggestion. */
export const SEARCH_SOURCES = ['HOME', 'CATALOG', 'HEADER', 'SHORTCUT', 'SUGGEST', 'TYPED'] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|monitor|curl|wget|python-requests|axios\//i;
/** A search counts as clicked / bought only within these windows. */
const CLICK_WINDOW_HOURS = 24;
const PURCHASE_WINDOW_DAYS = 7;
/** Ignored words also hide searches saved before they were added ($IGN = the parameter with the list). */
const notIgnoredSql = (ign: string) => `not exists (select 1 from unnest(${ign}::text[]) w where q.term = w or position(' ' || w || ' ' in ' ' || q.term || ' ') > 0)`;
/** Categories where the store has active products. */
const sellerCategoriesSql = (seller: string) => `(select distinct category_id from public.products where seller_id = ${seller} and status = 'ACTIVE' and category_id is not null)`;

/**
 * What people search for in the marketplace (Admin → Búsquedas). Stores the normalized term, its
 * language, the country the edge estimated and the number of products found. Never stores who
 * searched: no user, visitor id or IP. Each search can later be marked as clicked and as bought.
 */
@Injectable()
export class SearchAnalyticsService {
  private readonly logger = new Logger(SearchAnalyticsService.name);
  private readonly limiter = new SearchLimiter();

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  async record(
    input: { term: string; results: number; source: SearchSource },
    ctx: { locale: string | null; country: string | null; userAgent?: string; staff?: boolean },
  ) {
    const cfg = await this.settings.get('search.analytics');
    if (!cfg.enabled || !ctx.userAgent || BOT_UA.test(ctx.userAgent)) return { id: null };
    if (cfg.excludeStaff && ctx.staff) return { id: null };
    const source = (SEARCH_SOURCES as readonly string[]).includes(input.source) ? input.source : 'CATALOG';
    if (source === 'TYPED' && !cfg.logTyped) return { id: null };
    const term = normalizeSearchTerm(input.term);
    if (term.length < (source === 'TYPED' ? cfg.typedMinChars : 2) || isIgnoredTerm(term, cfg.ignoredTerms)) return { id: null };
    const ip = currentClientIp()?.ip ?? 'unknown';
    if (!this.limiter.allowed(ip, term, cfg.dedupeMinutes * 60_000, cfg.ipHourlyLimit)) return { id: null };
    const results = Math.min(Math.max(Math.round(Number(input.results) || 0), 0), 1_000_000);
    const locale = ['es', 'en', 'fr', 'ht', 'pt'].includes(ctx.locale ?? '') ? ctx.locale : null;
    const country = /^[A-Z]{2}$/.test(ctx.country ?? '') && !['XX', 'T1'].includes(ctx.country!) ? ctx.country : null;
    const r = await this.db
      .one<{ id: string }>(
        `insert into public.nx_search_queries (term, locale, country, results, source) values ($1, $2, $3, $4, $5) returning id`,
        [term, locale, country, results, source],
      )
      .catch((e) => {
        this.logger.warn(`search: ${e.message}`);
        return null;
      });
    return { id: r?.id ?? null };
  }

  /** First product opened from a search (only active products, within a day of the search). */
  async click(searchId: string, productId: string) {
    await this.db
      .exec(
        `update public.nx_search_queries q set clicked_product_id = p.id, clicked_at = now()
           from public.products p
          where q.id = $1 and p.id = $2 and p.status = 'ACTIVE' and q.clicked_at is null
            and q.occurred_at > now() - make_interval(hours => ${CLICK_WINDOW_HOURS})`,
        [searchId, productId],
      )
      .catch((e) => this.logger.warn(`search click: ${e.message}`));
    return { ok: true };
  }

  /**
   * Marks searches whose clicked product is in this order as bought. The order must exist, have been
   * placed after the search and within a week of it; the order itself is never stored with the search.
   */
  async purchase(searchIds: string[], orderId: string) {
    const r = await this.db
      .one<{ n: number }>(
        `with done as (
           update public.nx_search_queries q set purchased_at = now()
             from public.orders o
            where q.id = any($1::uuid[]) and o.id = $2 and q.purchased_at is null and q.clicked_product_id is not null
              and coalesce(o.placed_at, o.created_at) >= q.occurred_at
              and coalesce(o.placed_at, o.created_at) < q.occurred_at + make_interval(days => ${PURCHASE_WINDOW_DAYS})
              and exists (select 1 from public.order_items oi where oi.order_id = o.id and oi.product_id = q.clicked_product_id)
           returning 1)
         select count(*)::int as n from done`,
        [searchIds.slice(0, 20), orderId],
      )
      .catch((e) => {
        this.logger.warn(`search purchase: ${e.message}`);
        return { n: 0 };
      });
    return { marked: r?.n ?? 0 };
  }

  async purge() {
    const cfg = await this.settings.get('search.analytics');
    const r = await this.db.one<{ n: number }>(
      `with gone as (delete from public.nx_search_queries where occurred_at < now() - make_interval(days => $1::int) returning 1) select count(*)::int as n from gone`,
      [cfg.retentionDays],
    );
    return r?.n ?? 0;
  }

  // ------------------------------------------------------------------ store report
  /**
   * What buyers search for, seen by a store (Vendedor → Estadísticas). Only terms searched at least
   * sellerMinSearches times appear, so a store never sees a single person's search.
   * · own: searches that led to opening one of the store's products (with clicks and purchases).
   * · category: terms whose opened product is in a category where the store sells (any store), and
   *   how many of those ended in the store's own products.
   * · opportunities: marketplace-wide terms whose latest search found nothing.
   */
  async sellerInsights(sellerId: string, days: number) {
    const cfg = await this.settings.get('search.analytics');
    if (!cfg.sellersEnabled) return { enabled: false, days, minSearches: cfg.sellerMinSearches, own: [], category: [], opportunities: [] };
    const limit = cfg.reportLimit;
    const span = `q.occurred_at > now() - make_interval(days => $2::int)`;
    const args = [sellerId, days, cfg.ignoredTerms, cfg.sellerMinSearches];
    const [own, category, opportunities] = await Promise.all([
      this.db.many(
        `select q.term, count(*)::int as clicks, count(*) filter (where q.purchased_at is not null)::int as purchased
           from public.nx_search_queries q join public.products p on p.id = q.clicked_product_id
          where p.seller_id = $1 and ${span} and ${notIgnoredSql('$3')}
          group by q.term having count(*) >= $4 order by clicks desc, q.term limit ${limit}`,
        args,
      ),
      this.db.many(
        `select q.term, count(*)::int as searches, count(*) filter (where p.seller_id = $1)::int as yours,
                (array_agg(c.name order by q.occurred_at desc))[1] as category
           from public.nx_search_queries q join public.products p on p.id = q.clicked_product_id
           left join public.categories c on c.id = p.category_id
          where p.category_id in ${sellerCategoriesSql('$1')} and ${span} and ${notIgnoredSql('$3')}
          group by q.term having count(*) >= $4 order by searches desc, q.term limit ${limit}`,
        args,
      ),
      this.db.many(
        `select term, searches from (
           select q.term, count(*)::int as searches, (array_agg(q.results order by q.occurred_at desc))[1] as last_results
             from public.nx_search_queries q where ${span} and ${notIgnoredSql('$3')} and $1::uuid is not null
            group by q.term) t
          where last_results = 0 and searches >= $4 order by searches desc, term limit ${limit}`,
        args,
      ),
    ]);
    return { enabled: true, days, minSearches: cfg.sellerMinSearches, own, category, opportunities };
  }

  /**
   * Weekly notice to each active store with products: the most searched terms of the last 7 days in its
   * categories (bell + e-mail, store notification preferences apply). One per store and ISO week.
   */
  async weeklySellerNotices() {
    const cfg = await this.settings.get('search.analytics');
    if (!cfg.sellersEnabled || !cfg.sellerWeeklyNotice) return 0;
    const rows = await this.db.many<{ seller_id: string; owner_user_id: string; terms: { term: string; searches: number }[] }>(
      `with stores as (
         select s.id as seller_id, s.owner_user_id from public.sellers s
          where s.status = 'ACTIVE' and s.owner_user_id is not null
            and exists (select 1 from public.products p where p.seller_id = s.id and p.status = 'ACTIVE')),
       hits as (
         select st.seller_id, q.term, count(*)::int as searches
           from stores st
           join public.products p on p.category_id in ${sellerCategoriesSql('st.seller_id')}
           join public.nx_search_queries q on q.clicked_product_id = p.id
          where q.occurred_at > now() - interval '7 days' and ${notIgnoredSql('$1')}
          group by st.seller_id, q.term having count(*) >= $2)
       select st.seller_id, st.owner_user_id,
              (select json_agg(json_build_object('term', h.term, 'searches', h.searches) order by h.searches desc, h.term)
                 from (select * from hits h where h.seller_id = st.seller_id order by h.searches desc, h.term limit 3) h) as terms
         from stores st
        where exists (select 1 from hits h where h.seller_id = st.seller_id)`,
      [cfg.ignoredTerms, cfg.sellerMinSearches],
    );
    const week = isoWeek(new Date());
    let sent = 0;
    for (const r of rows) {
      if (!r.terms?.length) continue;
      await this.mail
        .sellerSearchInsights(r.owner_user_id, r.seller_id, r.terms, `search-insights:${r.seller_id}:${week}`)
        .then(() => sent++)
        .catch((e) => this.logger.warn(`search insights ${r.seller_id}: ${e.message}`));
    }
    return sent;
  }

  // ------------------------------------------------------------------ admin report
  /** Report for the last `hours` hours compared with the same span just before it. */
  async report(hours: number) {
    const cfg = await this.settings.get('search.analytics');
    const limit = cfg.reportLimit;
    // Ignored words also hide searches saved before they were added.
    const ignored = cfg.ignoredTerms;
    const notIgnored = `not exists (select 1 from unnest($2::text[]) w where q.term = w or position(' ' || w || ' ' in ' ' || q.term || ' ') > 0)`;
    const span = `q.occurred_at > now() - make_interval(hours => $1::int)`;
    const args = [hours, ignored];
    const [totals, top, zero, trending, series, countries, sources, status] = await Promise.all([
      this.db.one(
        `select count(*)::int as searches, count(distinct term)::int as terms,
                count(*) filter (where results = 0)::int as zero_results,
                count(*) filter (where clicked_at is not null)::int as clicked,
                count(*) filter (where purchased_at is not null)::int as purchased,
                (select count(*)::int from public.nx_search_queries q
                  where q.occurred_at <= now() - make_interval(hours => $1::int) and q.occurred_at > now() - make_interval(hours => $1::int * 2) and ${notIgnored}) as previous
           from public.nx_search_queries q where ${span} and ${notIgnored}`,
        args,
      ),
      this.db.many(
        `select term, count(*)::int as searches, round(avg(results))::int as avg_results,
                (array_agg(results order by occurred_at desc))[1] as last_results,
                count(*) filter (where clicked_at is not null)::int as clicked,
                count(*) filter (where purchased_at is not null)::int as purchased,
                max(occurred_at) as last_at
           from public.nx_search_queries q where ${span} and ${notIgnored}
          group by term order by searches desc, last_at desc limit ${limit}`,
        args,
      ),
      // Terms whose latest search in the period still found nothing: demand without supply.
      this.db.many(
        `select * from (
           select term, count(*)::int as searches, count(*) filter (where results = 0)::int as zero_searches,
                  (array_agg(results order by occurred_at desc))[1] as last_results, max(occurred_at) as last_at,
                  array_remove(array_agg(distinct country), null) as countries
             from public.nx_search_queries q where ${span} and ${notIgnored}
            group by term) t
          where last_results = 0 order by zero_searches desc, last_at desc limit ${limit}`,
        args,
      ),
      this.db.many(
        `with cur as (select term, count(*)::int as n from public.nx_search_queries q where ${span} and ${notIgnored} group by term),
              prev as (select term, count(*)::int as n from public.nx_search_queries q
                        where q.occurred_at <= now() - make_interval(hours => $1::int) and q.occurred_at > now() - make_interval(hours => $1::int * 2) and ${notIgnored}
                        group by term)
         select cur.term, cur.n as searches, coalesce(prev.n, 0) as previous
           from cur left join prev using (term)
          where cur.n >= $3 and cur.n > coalesce(prev.n, 0)
          order by (cur.n - coalesce(prev.n, 0)) desc, cur.n desc limit ${limit}`,
        [...args, cfg.trendingMinSearches],
      ),
      this.db.many(
        `select to_char(date_trunc($3, q.occurred_at), $4) as day, count(*)::int as searches,
                count(*) filter (where results = 0)::int as zero_results
           from public.nx_search_queries q where ${span} and ${notIgnored}
          group by 1 order by 1`,
        [...args, hours <= 24 ? 'hour' : 'day', hours <= 24 ? 'YYYY-MM-DD"T"HH24:00:00"Z"' : 'YYYY-MM-DD'],
      ),
      this.db.many(
        `select country, count(*)::int as searches from public.nx_search_queries q
          where ${span} and ${notIgnored} and country is not null group by country order by searches desc limit 10`,
        args,
      ),
      this.db.many(
        `select source, count(*)::int as searches, count(*) filter (where results = 0)::int as zero_results
           from public.nx_search_queries q where ${span} and ${notIgnored} group by source order by searches desc`,
        args,
      ),
      // Whether the log is working at all: everything kept and the latest search saved (any period).
      this.db.one(`select count(*)::int as stored, max(occurred_at) as last_at from public.nx_search_queries`),
    ]);
    return {
      hours,
      enabled: cfg.enabled,
      logTyped: cfg.logTyped,
      excludeStaff: cfg.excludeStaff,
      retentionDays: cfg.retentionDays,
      trendingMinSearches: cfg.trendingMinSearches,
      totals,
      top,
      zero,
      trending,
      series,
      countries,
      sources,
      status,
    };
  }
}

function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - start.getTime()) / 86400000 + 1) / 7)).padStart(2, '0')}`;
}

/**
 * Same term from the same IP counts once per `termTtl` ms; at most `ipHourly` searches per IP and hour
 * (both from Admin → Búsquedas → Ajustes: dedupeMinutes, ipHourlyLimit).
 */
class SearchLimiter {
  private seen = new Map<string, number>();
  private perIp = new Map<string, { n: number; at: number }>();

  allowed(ip: string, term: string, termTtl: number, ipHourly: number) {
    const now = Date.now();
    if (this.seen.size > 50_000 || this.perIp.size > 20_000) {
      for (const [k, at] of this.seen) if (now - at > termTtl) this.seen.delete(k);
      for (const [k, v] of this.perIp) if (now - v.at > 3_600_000) this.perIp.delete(k);
    }
    const key = `${ip}\u0000${term}`;
    const last = this.seen.get(key);
    if (last && now - last < termTtl) return false;
    let c = this.perIp.get(ip);
    if (!c || now - c.at > 3_600_000) this.perIp.set(ip, (c = { n: 0, at: now }));
    if (c.n >= ipHourly) return false;
    c.n++;
    this.seen.set(key, now);
    return true;
  }
}
