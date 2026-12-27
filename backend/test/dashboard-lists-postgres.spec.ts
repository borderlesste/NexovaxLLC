// RACE_TEST_POSTGRES=1 enables this suite (see test/support/disposable-postgres.ts).
// Vendedor → Dashboard: pages of «Actividad reciente» (orders + product reviews in one list).
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { SellerService } from '../src/seller/seller.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('seller dashboard activity in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let seller: SellerService;
  const sellerId = randomUUID(), other = randomUUID();
  let number = 0;

  async function order(owner: string, minutesAgo: number, total: string | null = '106.33') {
    const o = randomUUID(), so = randomUUID();
    await pool.query(`insert into public.orders values ($1, $2, now() - $3 * interval '1 minute')`, [o, ++number, minutesAgo]);
    await pool.query(`insert into public.seller_orders values ($1, $2, $3, 'USD')`, [so, owner, o]);
    if (total) await pool.query(`insert into public.seller_order_financial_snapshots values ($1, $2)`, [so, total]);
  }
  async function review(owner: string, title: string, statuses: string[], minutesAgo: number) {
    const p = randomUUID();
    await pool.query(`insert into public.products values ($1, $2, $3)`, [p, owner, title]);
    for (const s of statuses) await pool.query(`insert into public.product_status_history (product_id, to_status, created_at) values ($1, $2, now() - $3 * interval '1 minute')`, [p, s, minutesAgo]);
  }

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 4 });
    pool.on('error', () => undefined);
    // Column types as in production.
    await pool.query(`
      create table public.orders (id uuid primary key, public_number bigint, placed_at timestamptz);
      create table public.seller_orders (id uuid primary key, seller_id uuid, order_id uuid, currency_code varchar);
      create table public.seller_order_financial_snapshots (seller_order_id uuid primary key, customer_total numeric);
      create table public.payments (order_id uuid, environment text, created_at timestamptz);
      create table public.products (id uuid primary key, seller_id uuid, title text);
      create table public.product_status_history (id uuid primary key default gen_random_uuid(), product_id uuid, to_status text, created_at timestamptz);`);
    await order(sellerId, 1);
    await order(sellerId, 50, null);
    // Many reviews at the same instant: only the id can keep the order stable between pages.
    for (let i = 0; i < 7; i++) await review(sellerId, `p${i}`, ['ACTIVE'], 10);
    await review(sellerId, 'rechazado', ['PENDING_REVIEW', 'REJECTED', 'ARCHIVED', 'DRAFT'], 20);
    await order(other, 0);
    await review(other, 'ajeno', ['ACTIVE'], 0);
    const db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
    const settings = { get: async () => ({ sellerStats: { dashboardActivityRows: 5 } }) };
    seller = Object.assign(Object.create(SellerService.prototype), { db, settings }) as SellerService;
  });
  afterAll(async () => {
    try { await pool?.end(); } finally { await pg?.stop(); }
  });

  it('covers every order and review of the store once, newest first', async () => {
    const pages = await Promise.all([1, 2, 3].map((p) => seller.dashboardActivity(sellerId, p)));
    expect(pages.map((p) => p.items.length)).toEqual([5, 5, 1]);
    expect(pages.every((p) => p.total === 11 && p.pageSize === 5)).toBe(true);
    const all: any[] = pages.flatMap((p) => p.items);
    expect(new Set(all.map((a) => a.id)).size).toBe(11);
    expect(all.some((a) => a.detail === 'ajeno')).toBe(false);
    expect(all.map((a) => +new Date(a.at))).toEqual(all.map((a) => +new Date(a.at)).sort((a, b) => b - a));
    expect(all[0]).toMatchObject({ kind: 'ORDER', number: '1', amount: '106.33', currency: 'USD', title: 'Nuevo pedido #RD-1', detail: 'Compra por 106.33' });
    expect(all[10]).toMatchObject({ kind: 'ORDER', amount: '0.00' });
    expect(all.filter((a) => a.detail === 'rechazado').map((a) => a.status).sort()).toEqual(['PENDING_REVIEW', 'REJECTED']);
  });

  it('stays inside the pages that exist, whatever is asked', async () => {
    for (const bad of [undefined, 'x', '-2', '0', NaN]) expect((await seller.dashboardActivity(sellerId, bad)).page).toBe(1);
    expect(await seller.dashboardActivity(sellerId, '999')).toMatchObject({ page: 3 });
    expect(await seller.dashboardActivity(randomUUID(), 2)).toEqual({ items: [], total: 0, page: 1, pageSize: 5 });
  });
});
