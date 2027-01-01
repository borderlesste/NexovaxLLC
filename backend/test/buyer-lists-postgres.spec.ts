// Real PostgreSQL: the lists of «Mi cuenta» (orders by tab, notifications by page, shared links and stock alerts).
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI), in its own throwaway
// database. Tables keep only the columns these paths use.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AlertsService } from '../src/analytics/alerts.service';
import { DbService } from '../src/db/db.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { OrdersService } from '../src/orders/orders.service';
import { SharesService } from '../src/promotions/shares.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;

const FIXTURE = `
create table public.users (id uuid primary key, email text);
create table public.user_profiles (user_id uuid, display_name text, first_name text, last_name text);
create table public.sellers (id uuid primary key, slug text, status text default 'ACTIVE');
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.products (id uuid primary key, slug text, title text, status text default 'ACTIVE', seller_id uuid);
create table public.product_variants (id uuid primary key default gen_random_uuid(), product_id uuid, title text);
create table public.inventory_items (variant_id uuid, available_to_sell int, status text default 'ACTIVE');
create table public.product_media (product_id uuid, asset_id uuid, media_role text default 'GALLERY', is_primary boolean, sort_order int, created_at timestamptz default now());
create table public.orders (id uuid primary key, public_number bigint generated always as identity, customer_id uuid, placed_at timestamptz, paid_at timestamptz, payment_status text, lifecycle_status text, fulfillment_status text, currency_code text default 'USD');
create table public.payments (order_id uuid, environment text, created_at timestamptz);
create table public.seller_orders (id uuid primary key, public_number bigint generated always as identity, order_id uuid, seller_id uuid, lifecycle_status text, fulfillment_status text);
create table public.nx_order_cancellations (seller_order_id uuid, status text);
create table public.seller_order_financial_snapshots (seller_order_id uuid, customer_total numeric(18,4), product_net_amount numeric(18,4), shipping_amount numeric(18,4), tax_amount numeric(18,4),
  platform_commission_total numeric(18,4) default 0, referral_commission_total numeric(18,4) default 0, seller_entitlement_estimate numeric(18,4) default 0);
create table public.order_items (id uuid primary key, seller_order_id uuid, order_id uuid, product_id uuid, quantity int, cancelled_quantity int default 0, refunded_quantity int default 0, created_at timestamptz);
create table public.order_item_snapshots (order_item_id uuid, product_title text);
create table public.refunds (id uuid primary key default gen_random_uuid(), seller_order_id uuid, status text, refund_amount numeric(18,4));
create table public.notifications (id uuid primary key default gen_random_uuid(), user_id uuid, category_code text, event_type text, title text, body text, payload jsonb, status text, visible_at timestamptz, read_at timestamptz);
create table public.nx_share_links (id uuid primary key default gen_random_uuid(), user_id uuid, product_id uuid, code text, clicks int default 0, created_at timestamptz default now(), last_shared_at timestamptz default now(), last_click_at timestamptz);
create table public.nx_share_attributions (link_id uuid, customer_id uuid, attributed_at timestamptz, expires_at timestamptz, primary key (link_id, customer_id));
create table public.nx_product_alerts (id uuid primary key default gen_random_uuid(), user_id uuid, product_id uuid, variant_id uuid, status text, created_at timestamptz, notified_at timestamptz);
`;

withPostgres('lists of the buyer account in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let orders: OrdersService;
  let notifications: NotificationsService;
  let shares: SharesService;
  let alerts: AlertsService;
  const store = randomUUID();
  const settings: any = { get: async (k: string) => (k === 'catalog.listing' ? { sellerStats: { accountListRows: 5 } } : false) };
  const person = async () => {
    const id = randomUUID();
    await pool.query(`insert into public.users values ($1, $2)`, [id, `${id}@example.test`]);
    return id;
  };
  const product = async (title: string, o: { status?: string; seller?: string; stock?: number } = {}) => {
    const id = randomUUID();
    await pool.query(`insert into public.products (id, slug, title, status, seller_id) values ($1,$2,$2,$3,$4)`, [id, title, o.status ?? 'ACTIVE', o.seller ?? store]);
    const v = await pool.query(`insert into public.product_variants (product_id, title) values ($1, 'Única') returning id`, [id]);
    await pool.query(`insert into public.inventory_items (variant_id, available_to_sell) values ($1,$2)`, [v.rows[0].id, o.stock ?? 5]);
    return id;
  };
  const order = async (buyer: string, products: string[], o: { at?: string; payment?: string; seller?: string; fulfillment?: string; cancel?: string; refunded?: number; backUnits?: number } = {}) => {
    const [id, so] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.orders (id, customer_id, placed_at, paid_at, payment_status, lifecycle_status) values ($1,$2,$3::timestamptz,$3::timestamptz,$4,'PROCESSING')`, [id, buyer, o.at ?? new Date().toISOString(), o.payment ?? 'PAID']);
    await pool.query(`insert into public.seller_orders (id, order_id, seller_id, lifecycle_status, fulfillment_status) values ($1,$2,$3,$4,$5)`, [so, id, store, o.seller ?? 'PROCESSING', o.fulfillment ?? 'UNFULFILLED']);
    await pool.query(`insert into public.seller_order_financial_snapshots (seller_order_id, customer_total) values ($1, 20)`, [so]);
    if (o.cancel) await pool.query(`insert into public.nx_order_cancellations values ($1,$2)`, [so, o.cancel]);
    if (o.refunded) await pool.query(`insert into public.refunds (seller_order_id, status, refund_amount) values ($1,'COMPLETED',$2), ($1,'FAILED',999)`, [so, o.refunded]);
    for (const [i, p] of products.entries()) {
      const item = randomUUID();
      await pool.query(`insert into public.order_items (id, seller_order_id, order_id, product_id, quantity, refunded_quantity, created_at) values ($1,$2,$3,$4,1,$5,now() + $6 * interval '1 second')`, [item, so, id, p, o.backUnits ?? 0, i]);
      await pool.query(`insert into public.order_item_snapshots select $1, title from public.products where id = $2`, [item, p]);
    }
    return { id, so };
  };

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool(pg.connection);
    await pool.query(FIXTURE);
    const db = Object.assign(Object.create(DbService.prototype), { pool });
    orders = Object.assign(Object.create(OrdersService.prototype), { db, settings });
    notifications = Object.assign(Object.create(NotificationsService.prototype), { db, settings });
    shares = Object.assign(Object.create(SharesService.prototype), { db });
    alerts = Object.assign(Object.create(AlertsService.prototype), { db, settings });
    await pool.query(`insert into public.sellers values ($1,'lakay')`, [store]);
  });
  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('orders: every purchase is in exactly one tab and says what was refunded', async () => {
    const me = await person();
    const [lamp, cup] = [await product('Lámpara'), await product('Taza')];
    const [lampPhoto, cupPhoto] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.product_media (product_id, asset_id, is_primary, sort_order) values ($1,$2,false,1), ($3,$4,true,0)`, [lamp, lampPhoto, cup, cupPhoto]);
    await order(me, [lamp], { payment: 'PENDING' });
    const first = await order(me, [lamp, cup]);
    await order(me, [lamp], { seller: 'CLOSED' });
    await order(me, [lamp], { fulfillment: 'FULFILLED' });
    await order(me, [lamp], { fulfillment: 'PARTIALLY_SHIPPED' });
    await order(me, [lamp], { fulfillment: 'DELIVERED', refunded: 7.5 });
    await order(me, [lamp], { fulfillment: 'PARTIALLY_RETURNED' });
    await order(me, [lamp], { fulfillment: 'RETURNED' });
    await order(me, [lamp], { seller: 'CANCELLED' });
    await order(me, [lamp], { cancel: 'REQUESTED' });
    await order(me, [lamp], { cancel: 'APPROVED' });
    await order(await person(), [lamp]);
    const list = (q: any) => orders.list({ kind: 'customer', userId: me } as any, q);
    const all = await list({});
    expect(all).toMatchObject({ total: 11, page: 1, pageSize: 5 });
    const tabs = await Promise.all(['PENDING_PAYMENT', 'PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'CANCELLED'].map((status) => list({ status, pageSize: 50 })));
    expect(tabs.map((x) => x.total)).toEqual([1, 2, 1, 1, 3, 3]);
    expect(new Set(tabs.flatMap((x) => x.items.map((i: any) => i.sellerOrderId))).size).toBe(11);
    expect(tabs[4].items.find((i: any) => i.status === 'DELIVERED')).toMatchObject({ refunded: '7.5000' });
    // The photo is the one of the product named in the row, not the cover of another one.
    expect(tabs[1].items.find((i: any) => i.sellerOrderId === first.so)).toMatchObject({ firstTitle: 'Lámpara', imageUrl: `/api/media/${lampPhoto}`, itemLines: 2 });
    expect(await list({ page: 9 })).toMatchObject({ page: 3, total: 11 });
  });

  it('notifications: notices of the same instant are not skipped between pages', async () => {
    const me = await person();
    await pool.query(
      `insert into public.notifications (user_id, category_code, event_type, title, payload, status, visible_at, read_at)
       select $1, case when n <= 3 then 'MESSAGES' else 'ORDERS' end, 'X', 'Aviso ' || n, '{}', case when n = 1 then 'DISMISSED' when n = 2 then 'READ' else 'VISIBLE' end, '2026-12-30T10:00:00.123456Z', now() from generate_series(1, 13) n`,
      [me],
    );
    const pages = await Promise.all([1, 2, 3].map((page) => notifications.list(me, { page })));
    expect(pages.map((p: any) => p.items.length)).toEqual([5, 5, 2]);
    expect(new Set(pages.flatMap((p) => p.items.map((i: any) => i.id))).size).toBe(12);
    expect(pages[0]).toMatchObject({ total: 12, page: 1, pageSize: 5, unread: 11 });
    expect(pages[0].items[0]).not.toHaveProperty('total');
    expect(await notifications.list(me, { page: 8, unread: true, category: 'MESSAGES' })).toMatchObject({ page: 1, total: 1 });
    // The bell keeps asking without a page.
    expect(await notifications.list(me, { limit: 4 })).toMatchObject({ hasMore: true, unread: 11 });
  });

  it('shared links: sales survive a second visit, an order counts once, and few buyers say nothing', async () => {
    const owner = { id: await person() } as any;
    const [lamp, cup, lone] = [await product('farol'), await product('Plato'), await product('Solo')];
    const links = Object.fromEntries(await Promise.all([lamp, cup, lone].map(async (p, i) => [p, (await pool.query(`insert into public.nx_share_links (user_id, product_id, code) values ($1,$2,$3) returning id`, [owner.id, p, `CODE000${i + 2}`])).rows[0].id])));
    const buyers = await Promise.all(Array.from({ length: 6 }, person));
    for (const b of buyers) for (const p of [lamp, cup])
      await pool.query(`insert into public.nx_share_attributions values ($1,$2, now() - interval '10 days', now() + interval '20 days')`, [links[p], b]);
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    await order(buyers[0], [lamp, cup], { at: ago(5) });
    await order(buyers[1], [lamp], { at: ago(5), backUnits: 1 }); // everything given back
    await order(buyers[2], [lamp], { at: ago(5), seller: 'CANCELLED' });
    await order(buyers[3], [lamp], { at: ago(5), payment: 'PENDING' });
    await pool.query(`insert into public.nx_share_attributions values ($1,$2, now() - interval '9 days', now() + interval '20 days')`, [links[lone], buyers[0]]);
    await order(buyers[0], [lone], { at: ago(2) });

    // The buyer opens the link again after buying.
    await shares.track({ id: buyers[0] } as any, ['CODE0002@farol']);
    const r = await shares.mine(owner);
    expect(r.totals).toMatchObject({ links: 3, withSales: 2, orders: 1 });
    const by = Object.fromEntries(r.links.map((l: any) => [l.product.title, l]));
    expect(by.farol).toMatchObject({ visitors: 6, salesKnown: true, orders: 1, units: 1 });
    expect(by.Solo).toMatchObject({ visitors: 1, salesKnown: false, orders: 0, units: 0 });
    expect(by.Solo).not.toHaveProperty('hidden');
  });

  it('shared links: an old visit without a purchase starts again', async () => {
    const [owner, buyer] = [await person(), await person()];
    const p = await product('mesa');
    const link = (await pool.query(`insert into public.nx_share_links (user_id, product_id, code) values ($1,$2,'CODE0009') returning id`, [owner, p])).rows[0].id;
    const at = async () => (await pool.query(`select attributed_at > now() - interval '1 day' as fresh, expires_at > now() + interval '29 days' as extended from public.nx_share_attributions where link_id = $1`, [link])).rows[0];
    await pool.query(`insert into public.nx_share_attributions values ($1,$2, now() - interval '60 days', now() - interval '30 days')`, [link, buyer]);
    await shares.track({ id: buyer } as any, ['CODE0009@mesa']);
    expect(await at()).toEqual({ fresh: true, extended: true });
    await pool.query(`update public.nx_share_attributions set attributed_at = now() - interval '20 days', expires_at = now() + interval '10 days' where link_id = $1`, [link]);
    await shares.track({ id: buyer } as any, ['CODE0009@mesa']);
    expect(await at()).toEqual({ fresh: false, extended: true });
  });

  it('stock alerts: one row per request, with the stock and whether the page still opens', async () => {
    const me = await person();
    const closed = randomUUID();
    await pool.query(`insert into public.sellers values ($1,'cerrada','SUSPENDED')`, [closed]);
    const [back, gone, again] = [await product('Vuelve', { stock: 0 }), await product('Retirado', { seller: closed }), await product('Otra vez', { stock: 0 })];
    await pool.query(
      `insert into public.nx_product_alerts (user_id, product_id, status, created_at, notified_at) values
        ($1,$2,'SENT', now() - interval '9 days', now() - interval '3 days'), ($1,$3,'ACTIVE', now() - interval '2 days', null),
        ($1,$4,'SENT', now() - interval '9 days', now() - interval '3 days'), ($1,$4,'ACTIVE', now() - interval '1 day', null)`,
      [me, back, gone, again],
    );
    const rows = await alerts.list(me);
    expect(rows.map((r) => [r.title, r.status, r.stock, r.available])).toEqual([['Otra vez', 'ACTIVE', 0, true], ['Retirado', 'ACTIVE', 5, false], ['Vuelve', 'SENT', 0, true]]);
  });
});
