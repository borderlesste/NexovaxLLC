// RACE_TEST_POSTGRES=1 enables this suite (see test/support/disposable-postgres.ts).
// Vendedor → Inventario: pages of «Movimientos recientes» and the last day of «Tendencia de stock».
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { SellerService } from '../src/seller/seller.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('seller inventory page in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let seller: SellerService;
  const sellerId = randomUUID(), other = randomUUID(), locationId = randomUUID();

  async function variant(owner: string, title: string, moves: number[], product = 'ACTIVE', status = 'ACTIVE') {
    const p = randomUUID(), v = randomUUID(), ii = randomUUID();
    const total = moves.reduce((a, n) => a + n, 0);
    await pool.query(`insert into public.products (id, seller_id, title, status) values ($1,$2,$3,$4)`, [p, owner, title, product]);
    await pool.query(`insert into public.product_variants (id, seller_id, product_id, sku, status) values ($1,$2,$3,$4,$5)`, [v, owner, p, title, status]);
    await pool.query(`insert into public.inventory_items (id, seller_id, variant_id, location_id, on_hand) values ($1,$2,$3,$4,$5)`, [ii, owner, v, locationId, total]);
    // All at the same instant: only the id can keep the order stable between pages.
    for (const n of moves)
      await pool.query(`insert into public.inventory_movements (inventory_item_id, seller_id, movement_type, quantity_delta_on_hand, quantity_delta_reserved, resulting_on_hand, resulting_reserved, occurred_at)
        values ($1,$2,$3,$4,$5,0,0,now() - interval '1 minute')`, [ii, owner, n > 0 ? 'STOCK_IN' : n < 0 ? 'SALE_COMMIT' : 'RESERVATION', n, n === 0 ? 1 : 0]);
  }

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 4 });
    pool.on('error', () => undefined);
    await pool.query(readFileSync(resolve(__dirname, 'fixtures/stock-postgres.sql'), 'utf8'));
    await pool.query(`
      create table public.products (id uuid primary key, seller_id uuid not null, title text not null, status text not null, category_id uuid);
      alter table public.product_variants add product_id uuid, add sku text, add title text;
      alter table public.inventory_items add available_to_sell bigint generated always as (on_hand - reserved) stored;
      create table public.seller_ship_from_addresses (id uuid primary key default gen_random_uuid(), seller_id uuid, label text, is_default boolean, line1 text, line2 text, city text, region text, postal_code text, country_code text, status text, created_at timestamptz default now());
      create table public.variant_price_versions (variant_id uuid, amount numeric, status text, effective_from timestamptz);
      create table public.product_media (product_id uuid, asset_id uuid, is_primary boolean, sort_order int);`);
    await pool.query(`insert into public.inventory_locations (id, seller_id) values ($1,$2)`, [locationId, sellerId]);
    await variant(sellerId, 'a', [10, -3, 0, 5]);
    await variant(sellerId, 'b', [1, 1, 1, 1, 1]);
    await variant(sellerId, 'archivado', [20, -1], 'ARCHIVED');
    await variant(sellerId, 'variante retirada', [7], 'ACTIVE', 'INACTIVE');
    await variant(other, 'ajeno', [100]);
    const db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
    const settings = { get: async () => ({ sellerStats: { movementRows: 4 } }) };
    seller = Object.assign(Object.create(SellerService.prototype), { db, settings }) as SellerService;
  });
  afterAll(async () => {
    try { await pool?.end(); } finally { await pg?.stop(); }
  });

  it('covers every stock movement of the store once, without reservations or other stores', async () => {
    const pages = await Promise.all([1, 2, 3].map((p) => seller.inventoryMovements(sellerId, p)));
    expect(pages.map((p) => p.items.length)).toEqual([4, 4, 3]);
    expect(pages.every((p) => p.total === 11 && p.pageSize === 4)).toBe(true);
    const all = pages.flatMap((p) => p.items);
    expect(new Set(all.map((m: any) => m.id)).size).toBe(11);
    expect(all.some((m: any) => m.title === 'ajeno' || m.delta === 0)).toBe(false);
  });

  it('stays inside the pages that exist, whatever is asked', async () => {
    for (const bad of [undefined, 'x', '-2', '0', NaN]) expect((await seller.inventoryMovements(sellerId, bad)).page).toBe(1);
    expect(await seller.inventoryMovements(sellerId, '999')).toMatchObject({ page: 3 });
    expect(await seller.inventoryMovements(randomUUID(), 2)).toEqual({ items: [], total: 0, page: 1, pageSize: 4 });
  });

  it('ends the trend at the stock the table shows', async () => {
    const r = await seller.inventory(sellerId, {});
    expect(r.trend).toHaveLength(30);
    expect(r.trend[29].stock).toBe(17);
    expect(r.items.reduce((a: number, i: any) => a + i.onHand, 0)).toBe(17);
    expect(r.movements).toHaveLength(4);
  });
});
