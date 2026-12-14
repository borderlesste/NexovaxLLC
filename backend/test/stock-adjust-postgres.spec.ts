// RACE_TEST_POSTGRES=1 enables this suite (see test/support/disposable-postgres.ts for where the
// database comes from). It loads test/fixtures/stock-postgres.sql, which carries production's
// apply_inventory_adjustment, and drives SellerService.adjustStock through separate pool
// connections, so the locks are PostgreSQL's own and two requests really overlap.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { SellerService } from '../src/seller/seller.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('seller stock adjustments in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let seller: SellerService;
  const sellerId = randomUUID(), locationId = randomUUID(), user = { id: randomUUID() } as any;

  async function variant(onHand?: number, reserved = 0) {
    const id = randomUUID();
    await pool.query(`insert into public.product_variants (id, seller_id) values ($1,$2)`, [id, sellerId]);
    if (onHand !== undefined)
      await pool.query(`insert into public.inventory_items (seller_id, variant_id, location_id, on_hand, reserved) values ($1,$2,$3,$4,$5)`,
        [sellerId, id, locationId, onHand, reserved]);
    return id;
  }
  async function stock(variantId: string) {
    const r = await pool.query(
      `select ii.on_hand::int as on_hand,
              (select count(*)::int from public.inventory_movements m where m.inventory_item_id = ii.id) as movements
         from public.inventory_items ii where ii.variant_id = $1`, [variantId]);
    return r.rows[0];
  }

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 10 });
    pool.on('error', () => undefined); // a connection closed by the server while idle is not a test failure
    await pool.query(readFileSync(resolve(__dirname, 'fixtures/stock-postgres.sql'), 'utf8'));
    await pool.query(`insert into public.inventory_locations (id, seller_id) values ($1,$2)`, [locationId, sellerId]);
    const db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
    seller = Object.assign(Object.create(SellerService.prototype), { db }) as SellerService;
  });
  afterAll(async () => {
    try { await pool?.end(); } finally { await pg?.stop(); }
  });

  it('applies two simultaneous "+1" from 10 as 12, with two movements', async () => {
    const v = await variant(10);
    await Promise.all([1, 2].map(() => seller.adjustStock(user, sellerId, { variantId: v, mode: 'ADD', quantity: 1 })));
    expect(await stock(v)).toEqual({ on_hand: 12, movements: 2 });
  });

  it('applies many simultaneous additions and removals exactly', async () => {
    const v = await variant(50);
    await Promise.all([
      ...Array.from({ length: 6 }, () => seller.adjustStock(user, sellerId, { variantId: v, mode: 'ADD', quantity: 3 })),
      ...Array.from({ length: 4 }, () => seller.adjustStock(user, sellerId, { variantId: v, mode: 'REMOVE', quantity: 2, reason: 'DAMAGE' })),
    ]);
    expect(await stock(v)).toEqual({ on_hand: 50 + 18 - 8, movements: 10 });
  });

  it('never removes more than what is left when removals overlap', async () => {
    const v = await variant(10);
    const results = await Promise.allSettled([1, 2].map(() =>
      seller.adjustStock(user, sellerId, { variantId: v, mode: 'REMOVE', quantity: 6, reason: 'LOSS' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'STOCK_REMOVE_TOO_MUCH' } });
    expect(await stock(v)).toEqual({ on_hand: 4, movements: 1 });
  });

  it('creates the stock row once when the first two adjustments of a variant overlap', async () => {
    const v = await variant();
    await Promise.all([1, 2].map(() => seller.adjustStock(user, sellerId, { variantId: v, mode: 'ADD', quantity: 1 })));
    expect(await stock(v)).toEqual({ on_hand: 2, movements: 2 });
  });

  it('applies a retried request (same requestId) only once, even when both copies overlap', async () => {
    const v = await variant(10);
    const requestId = randomUUID();
    const first = await Promise.all([1, 2].map(() => seller.adjustStock(user, sellerId, { variantId: v, mode: 'ADD', quantity: 1, requestId })));
    expect(first.filter((r: any) => r.replayed)).toHaveLength(1);
    expect(await seller.adjustStock(user, sellerId, { variantId: v, mode: 'ADD', quantity: 1, requestId })).toEqual({ ok: true, replayed: true });
    expect(await stock(v)).toEqual({ on_hand: 11, movements: 1 });
  });

  it('keeps refusing to go below the reserved units', async () => {
    const v = await variant(10, 8);
    await expect(seller.adjustStock(user, sellerId, { variantId: v, mode: 'REMOVE', quantity: 3, reason: 'LOSS' }))
      .rejects.toMatchObject({ code: 'STOCK_BELOW_RESERVED' });
    expect(await stock(v)).toEqual({ on_hand: 10, movements: 0 });
  });
});
