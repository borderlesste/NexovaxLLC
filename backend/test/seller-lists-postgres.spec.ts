// Real PostgreSQL: the lists and figures of the seller panel (pages, searches, order statuses, days of the account
// statement and sales of the statistics). Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create
// databases (CI), in its own throwaway database. Tables keep only the columns these paths use.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AnalyticsService } from '../src/analytics/analytics.service';
import { DbService } from '../src/db/db.service';
import { SellerBalanceService } from '../src/seller/seller-balance.service';
import { SellerService } from '../src/seller/seller.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;

const FIXTURE = `
create table public.categories (id uuid primary key, name text);
create table public.sellers (id uuid primary key, slug text);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.seller_legal_profiles (seller_id uuid, legal_name text, registration_country_code text);
create table public.products (id uuid primary key, slug text, title text, status text, category_id uuid, seller_id uuid, updated_at timestamptz default '2026-01-01', published_at timestamptz, created_at timestamptz default '2026-01-01');
create table public.product_variants (id uuid primary key default gen_random_uuid(), product_id uuid, sku text, is_default boolean default true, status text default 'ACTIVE', created_at timestamptz default now());
create table public.variant_price_versions (variant_id uuid, amount numeric, compare_at_amount numeric, status text, currency_code text);
create table public.inventory_items (variant_id uuid, on_hand int, available_to_sell int, status text default 'ACTIVE');
create table public.product_media (product_id uuid, asset_id uuid, is_primary boolean, sort_order int);
create table public.product_moderation_reviews (product_id uuid, decision_reason text, created_at timestamptz);
create table public.orders (id uuid primary key, public_number bigint generated always as identity, customer_id uuid, placed_at timestamptz, paid_at timestamptz, payment_status text, lifecycle_status text);
create table public.payments (order_id uuid, environment text, created_at timestamptz);
create table public.seller_orders (id uuid primary key, public_number bigint generated always as identity, order_id uuid, seller_id uuid, currency_code text default 'USD', lifecycle_status text, fulfillment_status text);
create table public.nx_order_cancellations (seller_order_id uuid, status text);
create table public.seller_order_financial_snapshots (seller_order_id uuid, customer_total numeric(18,4), platform_commission_total numeric(18,4) default 0, referral_commission_total numeric(18,4) default 0);
create table public.order_items (id uuid primary key, seller_order_id uuid, order_id uuid, product_id uuid, quantity numeric);
create table public.order_item_financial_snapshots (order_item_id uuid, product_net_amount numeric(18,4));
create table public.refunds (id uuid primary key, seller_order_id uuid, status text, refund_amount numeric(18,4) default 0, product_refund_amount numeric(18,4) default 0, tax_refund_amount numeric(18,4) default 0,
  shipping_refund_amount numeric(18,4) default 0, platform_commission_reversal_amount numeric(18,4) default 0, seller_clawback_amount numeric(18,4) default 0, referral_clawback_amount numeric(18,4) default 0);
create table public.refund_items (refund_id uuid, order_item_id uuid, product_refund_amount numeric(18,4));
create table public.nx_product_daily_stats (seller_id uuid, product_id uuid, day date, views int default 0, unique_visitors int default 0, add_to_cart int default 0, favorites int default 0, unfavorites int default 0, dwell_ms_total bigint default 0, dwell_samples int default 0);
create table public.customer_favorites (product_id uuid);
create table public.nx_product_alerts (product_id uuid, status text);
create table public.business_rule_groups (id uuid, rule_type_code text, scope_seller_id uuid);
create table public.business_rule_versions (id uuid, rule_group_id uuid, status text, version_number int, conditions jsonb);
create table public.promotion_codes (id uuid, rule_group_id uuid, status text, ends_at timestamptz);
create table public.ledger_batches (id uuid primary key, public_number bigint generated always as identity, batch_type text, description text, metadata jsonb, seller_order_id uuid, order_id uuid);
create table public.seller_balance_transactions (seller_id uuid, currency_code text, occurred_at timestamptz, ledger_batch_id uuid, pending_delta numeric default 0, available_delta numeric default 0, reserve_delta numeric default 0, receivable_delta numeric default 0);
create table public.payouts (id uuid, public_number bigint, seller_id uuid, reserve_ledger_batch_id uuid, settlement_ledger_batch_id uuid, release_ledger_batch_id uuid, reversal_ledger_batch_id uuid);
`;

withPostgres('lists and figures of the seller panel in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let seller: SellerService;
  let balance: SellerBalanceService;
  let analytics: AnalyticsService;
  const [store, category] = [randomUUID(), randomUUID()];
  const settings: any = {
    currency: async () => 'USD',
    get: async (k: string) => (k === 'catalog.listing' ? { sellerStats: { sellerListRows: 5 } } : k === 'finance.period_close' ? { timeZone: 'America/New_York' } : false),
  };
  const product = async (title: string, status = 'ACTIVE') => {
    const id = randomUUID();
    await pool.query(`insert into public.products (id, slug, title, status, category_id, seller_id) values ($1,$2,$2,$3,$4,$5)`, [id, title, status, category, store]);
    return id;
  };
  const order = async (items: [string, number, number][], o: { payment?: string; lifecycle?: string; seller?: string; fulfillment?: string; cancel?: string } = {}) => {
    const [id, so] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.orders (id, placed_at, paid_at, payment_status, lifecycle_status) values ($1, now(), now(), $2, $3)`, [id, o.payment ?? 'PAID', o.lifecycle ?? 'PROCESSING']);
    await pool.query(`insert into public.seller_orders (id, order_id, seller_id, lifecycle_status, fulfillment_status) values ($1,$2,$3,$4,$5)`, [so, id, store, o.seller ?? 'PROCESSING', o.fulfillment ?? 'UNFULFILLED']);
    await pool.query(`insert into public.seller_order_financial_snapshots (seller_order_id, customer_total) values ($1,$2)`, [so, items.reduce((a, [, , n]) => a + n, 0)]);
    if (o.cancel) await pool.query(`insert into public.nx_order_cancellations values ($1,$2)`, [so, o.cancel]);
    const ids: string[] = [];
    for (const [p, qty, net] of items) {
      const item = randomUUID();
      ids.push(item);
      await pool.query(`insert into public.order_items values ($1,$2,$3,$4,$5)`, [item, so, id, p, qty]);
      await pool.query(`insert into public.order_item_financial_snapshots values ($1,$2)`, [item, net]);
    }
    return { so, ids };
  };
  const movement = async (at: string, amount: number) => {
    const b = randomUUID();
    await pool.query(`insert into public.ledger_batches (id, batch_type, description, metadata) values ($1,'SALE','x','{}')`, [b]);
    await pool.query(`insert into public.seller_balance_transactions (seller_id, currency_code, occurred_at, ledger_batch_id, pending_delta) values ($1,'USD',$2,$3,$4)`, [store, at, b, amount]);
  };

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool(pg.connection);
    await pool.query(FIXTURE);
    const db = Object.assign(Object.create(DbService.prototype), { pool });
    seller = Object.assign(Object.create(SellerService.prototype), { db, settings });
    balance = Object.assign(Object.create(SellerBalanceService.prototype), { db, settings });
    analytics = Object.assign(Object.create(AnalyticsService.prototype), { db, settings, lastTodayAggregation: Date.now() });
    await pool.query(`insert into public.categories values ($1,'Hogar')`, [category]);
    await pool.query(`insert into public.sellers values ($1,'lakay')`, [store]);
  });
  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('products: every row once, the last page instead of an empty one, and literal searches', async () => {
    for (let i = 0; i < 6; i++) await product(`Lámpara ${i}`);
    await product('Oferta 100% lino', 'PAUSED');
    await product('Archivado', 'ARCHIVED');
    const pages = await Promise.all([1, 2].map((page) => seller.listProducts(store, { page })));
    expect(pages.map((p: any) => p.items.length)).toEqual([5, 2]);
    expect(new Set(pages.flatMap((p: any) => p.items.map((x: any) => x.id))).size).toBe(7);
    expect(pages[0]).toMatchObject({ total: 7, page: 1, pageSize: 5, counts: { total: 7, active: 6, paused: 1 } });
    expect(await seller.listProducts(store, { page: 9 })).toMatchObject({ page: 2, total: 7 });
    expect((await seller.listProducts(store, { search: '100%' })).items.map((x: any) => x.title)).toEqual(['Oferta 100% lino']);
    expect((await seller.listProducts(store, { search: '%' })).total).toBe(1);
  });

  it('dashboard: each order counts with the status Pedidos shows, and only paid ones wait for the store', async () => {
    const p = await product('Mesa');
    await order([[p, 1, 10]]);
    await order([[p, 1, 10]], { payment: 'PENDING', lifecycle: 'PENDING_PAYMENT' });
    await order([[p, 1, 10]], { seller: 'CANCELLED' });
    await order([[p, 1, 10]], { cancel: 'REQUESTED' });
    await order([[p, 1, 10]], { fulfillment: 'FULFILLED' });
    Object.assign(seller, { inventory: async () => ({ items: [] }), dashboardActivity: async () => ({ items: [] }) });
    const d = await seller.dashboard(store, 30);
    expect(Object.fromEntries(d.statusMix.map((m: any) => [m.status, m.count]))).toEqual({ PAID: 1, PENDING_PAYMENT: 1, CANCELLED: 1, CANCEL_REQUESTED: 1, PREPARING: 1 });
    expect(d.kpis.pendingOrders).toBe(2);
    await pool.query('truncate public.orders, public.seller_orders, public.nx_order_cancellations, public.seller_order_financial_snapshots, public.order_items, public.order_item_financial_snapshots');
  });

  it('statistics: an order with two products is one order, net of refunds and without unpaid or cancelled ones', async () => {
    const [a, b] = [await product('Silla'), await product('Cuadro')];
    const { so, ids } = await order([[a, 2, 40], [b, 1, 30]]);
    const r = randomUUID();
    await pool.query(`insert into public.refunds (id, seller_order_id, status) values ($1,$2,'COMPLETED')`, [r, so]);
    await pool.query(`insert into public.refund_items values ($1,$2,15)`, [r, ids[0]]);
    await order([[a, 1, 500]], { seller: 'CANCELLED' });
    await order([[a, 1, 500]], { payment: 'REFUNDED' });
    const s = await analytics.sellerStats(store, 30);
    expect(s.summary).toMatchObject({ orders: 1, units: 3, revenue: '55.00' });
    expect(Number(s.products.find((x: any) => x.id === a)!.revenue)).toBe(25);
    expect(s.series.reduce((n: number, x: any) => n + x.orders, 0)).toBe(1);
  });

  it('account statement: the days are cut in the accounting time zone', async () => {
    await movement('2026-11-01T03:30:00Z', 5); // 31 October, 23:30 in New York
    await movement('2026-11-15T12:00:00Z', 7);
    await movement('2026-12-01T04:30:00Z', 11); // 30 November, 23:30
    await movement('2026-12-01T05:30:00Z', 13); // 1 December
    const d = await balance.statement(store, { from: '2026-11-01', to: '2026-11-30' });
    expect(d.rows.map((x: any) => x.amount)).toEqual(['7.00', '11.00']);
    expect([d.opening!.balance, d.closing.balance]).toEqual(['5.00', '23.00']);
  });
});
