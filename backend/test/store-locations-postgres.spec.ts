// RACE_TEST_POSTGRES=1 enables this suite (see test/support/disposable-postgres.ts). It uses production's
// apply_inventory_adjustment (test/fixtures/stock-postgres.sql) and the real SQL of the services.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/geo', () => ({
  ...jest.requireActual('../src/common/geo'),
  normalizeAddress: async (_db: unknown, a: any) => ({ countryCode: a.countryCode, city: a.city, region: a.region ?? null, postalCode: a.postalCode ?? null, phone: a.phone }),
  resolveCityId: async () => null,
}));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { CheckoutService } from '../src/checkout/checkout.service';
import { DbService } from '../src/db/db.service';
import { SellerLocationsService } from '../src/seller/seller-locations.service';
import { SellerService } from '../src/seller/seller.service';
import { PickupDistanceService } from '../src/geo/pickup-distance.service';
import { restockRow, RETURN_ADDRESS_SQL } from '../src/shipping/store-locations';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('several addresses per store in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  let seller: SellerService;
  let places: SellerLocationsService;
  let cfg = { enabled: true, maxPerStore: 3 };
  const user = { id: randomUUID() } as any;
  const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
  const address = (label: string, countryCode = 'US', extra = {}) => ({ label, contactName: 'Ana Pérez', line1: 'Calle 1', countryCode, city: 'Ciudad', phone: '+17175550100', pickupEnabled: false, ...extra });

  async function store() {
    const id = randomUUID(), addr = randomUUID(), main = randomUUID();
    await pool.query(`insert into public.sellers values ($1,'ACTIVE')`, [id]);
    await pool.query(`insert into public.seller_store_profiles values ($1,'Tienda')`, [id]);
    await pool.query(`insert into public.seller_ship_from_addresses (id, seller_id, label, warehouse_code, contact_name, line1, city, country_code, is_default) values ($1,$2,'Almacén principal','MAIN','Ana','Calle 0','Harrisburg','US',true)`, [addr, id]);
    await pool.query(`insert into public.inventory_locations (id, seller_id, ship_from_address_id, code, fulfillment_priority) values ($1,$2,$3,'MAIN',10)`, [main, id, addr]);
    return { id, main, addr };
  }
  async function variant(sellerId: string, stock: Record<string, number> = {}, reserved = 0) {
    const id = randomUUID(), product = randomUUID();
    await pool.query(`insert into public.products (id, seller_id, title) values ($1,$2,'Taza')`, [product, sellerId]);
    await pool.query(`insert into public.product_variants (id, seller_id, product_id, sku) values ($1,$2,$3,$4)`, [id, sellerId, product, id.slice(0, 8)]);
    for (const [loc, n] of Object.entries(stock)) await pool.query(`insert into public.inventory_items (seller_id, variant_id, location_id, on_hand, reserved, low_stock_threshold) values ($1,$2,$3,$4,$5,5)`, [sellerId, id, loc, n, reserved]);
    return id;
  }
  const stockOf = async (variantId: string) => Object.fromEntries((await pool.query(`select location_id, on_hand::int as n from public.inventory_items where variant_id = $1`, [variantId])).rows.map((r) => [r.location_id, r.n]));
  const added = async (s: { id: string }, label: string, country = 'US') => (await places.create(s.id, address(label, country))).locations.find((l) => l.label === label)!.id;
  const code = async (p: Promise<unknown>) => p.then(() => 'OK', (e) => e.code ?? e.message);

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 10 });
    pool.on('error', () => undefined);
    await pool.query(readFileSync(resolve(__dirname, 'fixtures/stock-postgres.sql'), 'utf8'));
    await pool.query(`
      alter table public.inventory_locations alter id set default gen_random_uuid();
      alter table public.inventory_items add available_to_sell bigint generated always as (on_hand - reserved) stored;
      alter table public.product_variants add product_id uuid, add sku text, add title text;
      create table public.products (id uuid primary key, seller_id uuid, title text, status text default 'ACTIVE', category_id uuid);
      create table public.product_media (product_id uuid, asset_id uuid, is_primary boolean, sort_order int);
      create table public.variant_price_versions (variant_id uuid, amount numeric, status text, effective_from timestamptz);
      create table public.sellers (id uuid primary key, status text);
      create table public.seller_store_profiles (seller_id uuid, display_name text);
      create table public.seller_ship_from_addresses (id uuid primary key default gen_random_uuid(), seller_id uuid, label text, warehouse_code text, contact_name text, company_name text, line1 text, line2 text,
        city text, city_id uuid, region text, postal_code text, country_code text, phone text, status text not null default 'ACTIVE', is_default boolean not null default false, validation_status text, validated_at timestamptz,
        created_at timestamptz default now(), updated_at timestamptz, archived_at timestamptz, check ((status = 'ARCHIVED') = (archived_at is not null)), check (not is_default or status = 'ACTIVE'));
      create unique index on public.seller_ship_from_addresses (seller_id) where is_default and status = 'ACTIVE';
      create unique index on public.inventory_locations (ship_from_address_id) where status = 'ACTIVE';
      alter table public.inventory_locations add check ((status = 'ARCHIVED') = (archived_at is not null)), add check (not fulfillment_enabled or status = 'ACTIVE'), add unique (seller_id, code);
      create table public.seller_orders (id uuid primary key default gen_random_uuid(), seller_id uuid, lifecycle_status text, fulfillment_status text);
      create table public.order_shipping_groups (id uuid primary key default gen_random_uuid(), seller_order_id uuid, inventory_location_id uuid, ship_from_address_id uuid, created_at timestamptz default now());
      create table public.order_shipping_group_items (order_item_id uuid, order_shipping_group_id uuid, quantity bigint);
      create table public.shipments (id uuid primary key default gen_random_uuid(), order_shipping_group_id uuid, actual_carrier_code text, shipped_at timestamptz, picked_up_at timestamptz, status text);
      create table public.return_requests (id uuid primary key, seller_id uuid);
      create table public.return_items (return_request_id uuid, order_item_id uuid);
      create table public.destination_restrictions (seller_id uuid, product_id uuid, mode text);
    `);
    db = Object.assign(Object.create(DbService.prototype), { pool }) as DbService;
    const settings = {
      get: async (k: string) => (k === 'shipping.locations' ? cfg : { sellerStats: { movementRows: 10 } }),
      all: async () => ({ 'shipping.locations': cfg, 'shipping.pickup': { collectDays: 7 }, 'shipping.rates': [{ code: 'PICKUP' }] }),
    } as any;
    seller = Object.assign(Object.create(SellerService.prototype), { db, settings }) as SellerService;
    places = new SellerLocationsService(db, settings, seller);
  });
  beforeEach(() => { cfg = { enabled: true, maxPerStore: 3 }; });
  afterAll(async () => {
    try { await pool?.end(); } finally { await pg?.stop(); }
  });

  it('adds addresses only while the administrator allows it, up to the limit and with different names', async () => {
    const s = await store();
    cfg = { enabled: false, maxPerStore: 3 };
    expect(await code(places.create(s.id, address('Santo Domingo', 'DO')))).toBe('STORE_LOCATIONS_OFF');
    expect(await places.list(s.id, true)).toMatchObject({ enabled: false, canAdd: false, locations: [{ id: s.main, main: true }] });
    cfg = { enabled: true, maxPerStore: 3 };
    const list = await places.create(s.id, address('Santo Domingo', 'DO', { pickupEnabled: true, pickupHours: ' Lun a vie ' }));
    expect(list.locations.map((l) => [l.label, l.main, l.countryCode, l.pickup.enabled, l.pickup.hours])).toEqual([['Almacén principal', true, 'US', true, ''], ['Santo Domingo', false, 'DO', true, 'Lun a vie']]);
    expect(await code(places.create(s.id, address('santo domingo ')))).toBe('STORE_LOCATION_NAME_TAKEN');
    // Two at once with room for one: only one gets in.
    expect((await Promise.all(['A1', 'A2'].map((l) => code(places.create(s.id, address(l)))))).sort()).toEqual(['OK', 'STORE_LOCATIONS_LIMIT']);
    // Turned off again: what the store already has can still be edited.
    cfg = { enabled: false, maxPerStore: 3 };
    const rd = list.locations[1].id;
    expect((await places.update(s.id, rd, address('Santiago', 'DO'))).locations.find((l) => l.id === rd)).toMatchObject({ label: 'Santiago', pickup: { enabled: false } });
    expect(await code(places.update((await store()).id, rd, address('Ajena')))).toBe('NOT_FOUND');
  });

  it('without the store settings permission the street and the phone are not sent', async () => {
    const s = await store();
    const [l] = (await places.list(s.id, false)).locations;
    expect(l).not.toHaveProperty('line1');
    expect(l).not.toHaveProperty('phone');
  });

  it('changes the main address: it goes first and stays the only default one', async () => {
    const s = await store();
    const b = await added(s, 'B'), c = await added(s, 'C');
    expect((await places.makeMain(s.id, c)).locations.map((l) => [l.id, l.main])).toEqual([[c, true], [s.main, false], [b, false]]);
    expect((await seller.locations(s.id)).map((l) => l.id)).toEqual([c, s.main, b]);
    expect(await db.tx((k) => seller.stockLocation(k, s.id))).toBe(c);
  });

  it('adjusts and moves stock at each address, once per request', async () => {
    const s = await store();
    const b = await added(s, 'B');
    const v = await variant(s.id, { [s.main]: 10 });
    await seller.adjustStock(user, s.id, { variantId: v, locationId: b, mode: 'ADD', quantity: 2, minStock: 3 });
    expect(await stockOf(v)).toEqual({ [s.main]: 10, [b]: 2 });
    const requestId = randomUUID();
    const move = { variantId: v, fromLocationId: s.main, toLocationId: b, quantity: 4, requestId };
    const sent = await Promise.all([places.transfer(user, s.id, move), places.transfer(user, s.id, move)]);
    expect(sent.filter((r) => 'replayed' in r)).toHaveLength(1);
    expect(await stockOf(v)).toEqual({ [s.main]: 6, [b]: 6 });
    expect(await code(places.transfer(user, s.id, { ...move, requestId: randomUUID(), quantity: 7 }))).toBe('TRANSFER_TOO_MUCH');
    // Opposite moves at the same time: no deadlock and no unit lost.
    await Promise.all(Array.from({ length: 6 }, (_, i) => places.transfer(user, s.id, { variantId: v, fromLocationId: i % 2 ? b : s.main, toLocationId: i % 2 ? s.main : b, quantity: 1 })));
    expect(await stockOf(v)).toEqual({ [s.main]: 6, [b]: 6 });
    expect(await code(seller.adjustStock(user, s.id, { variantId: v, locationId: randomUUID(), mode: 'SET', quantity: 1 }))).toBe('NOT_FOUND');

    const inv = await seller.inventory(s.id, {});
    expect(inv.items).toHaveLength(1);
    expect(inv.items[0]).toMatchObject({ onHand: 12, available: 12, minStock: 3, state: 'OK', places: [{ locationId: s.main, onHand: 6 }, { locationId: b, onHand: 6 }] });
    expect(inv.summary).toMatchObject({ activeSkus: 1, low: 0 });
    expect(inv.movements[0]).toMatchObject({ movement_type: 'TRANSFER' });
    expect((await seller.inventory(s.id, { locationId: b })).items[0]).toMatchObject({ onHand: 6, location: 'B', places: [{ locationId: b }] });
  });

  it('keeps reserved units where the order holds them', async () => {
    const s = await store();
    const b = await added(s, 'B');
    const v = await variant(s.id, { [s.main]: 5 }, 4);
    expect(await code(places.transfer(user, s.id, { variantId: v, fromLocationId: s.main, toLocationId: b, quantity: 2 }))).toBe('TRANSFER_TOO_MUCH');
    await places.transfer(user, s.id, { variantId: v, fromLocationId: s.main, toLocationId: b, quantity: 1 });
    expect(await stockOf(v)).toEqual({ [s.main]: 4, [b]: 1 });
  });

  it('the product editor writes each address, and a total alone never becomes extra stock', async () => {
    const s = await store();
    const b = await added(s, 'B');
    const save = (v: string, input: object, at?: string) => db.tx((c) => (seller as any).saveStock(c, user.id, s.id, v, [s.main, b], input, at));
    const v = await variant(s.id, { [s.main]: 10, [b]: 5 });
    await save(v, { stock: 15 }); // an older screen saves without touching the stock
    expect(await stockOf(v)).toEqual({ [s.main]: 10, [b]: 5 });
    await save(v, { stock: 12 });
    expect(await stockOf(v)).toEqual({ [s.main]: 7, [b]: 5 });
    expect(await code(save(v, { stock: 2 }))).toBe('STOCK_BY_LOCATION_REQUIRED');
    await save(v, { stock: 9, stocks: [{ locationId: s.main, stock: 1 }, { locationId: b, stock: 8 }] });
    expect(await stockOf(v)).toEqual({ [s.main]: 1, [b]: 8 });
    await save(v, { stock: 20 }, b); // Excel: the file says how many there are at B
    expect(await stockOf(v)).toEqual({ [s.main]: 1, [b]: 20 });
    const fresh = await variant(s.id);
    await save(fresh, { stock: 3, stocks: [{ locationId: s.main, stock: 3 }, { locationId: b, stock: 0 }] });
    expect(await stockOf(fresh)).toEqual({ [s.main]: 3 }); // no empty row at B
    expect(await code(save(v, { stock: 1, stocks: [{ locationId: randomUUID(), stock: 1 }] }))).toBe('NOT_FOUND');
  });

  it('closes an address: not the main one nor with orders, and its stock moves to another', async () => {
    const s = await store();
    const b = await added(s, 'B'), c = await added(s, 'C');
    const [v1, v2, held] = [await variant(s.id, { [b]: 4, [s.main]: 1 }), await variant(s.id, { [b]: 7 }), await variant(s.id, { [b]: 2 }, 1)];
    expect(await code(places.close(user, s.id, s.main, b))).toBe('STORE_LOCATION_IS_MAIN');
    expect(await code(places.close(user, s.id, b, s.main))).toBe('STORE_LOCATION_HAS_ORDERS'); // reserved unit
    await pool.query(`update public.inventory_items set reserved = 0 where variant_id = $1`, [held]);
    const so = (await one(`insert into public.seller_orders (seller_id, lifecycle_status, fulfillment_status) values ($1,'PROCESSING','UNFULFILLED') returning id`, [s.id])).id;
    const g = (await one(`insert into public.order_shipping_groups (seller_order_id, inventory_location_id) values ($1,$2) returning id`, [so, b])).id;
    expect((await places.list(s.id, true)).locations.find((l) => l.id === b)).toMatchObject({ units: 13, skus: 3, pending: 1 });
    expect(await code(places.close(user, s.id, b, s.main))).toBe('STORE_LOCATION_HAS_ORDERS');
    // Shipped, but it is a pickup nobody collected yet: still to hand over from there.
    await pool.query(`update public.seller_orders set fulfillment_status = 'SHIPPED' where id = $1`, [so]);
    await pool.query(`insert into public.shipments (order_shipping_group_id, actual_carrier_code, shipped_at, status) values ($1,'PICKUP',now(),'SHIPPED')`, [g]);
    expect(await code(places.close(user, s.id, b, s.main))).toBe('STORE_LOCATION_HAS_ORDERS');
    await pool.query(`update public.shipments set status = 'DELIVERED', picked_up_at = now()`);
    expect(await code(places.close(user, s.id, b))).toBe('STORE_LOCATION_HAS_STOCK');
    expect(await code(places.close(user, s.id, b, b))).toBe('STORE_LOCATION_HAS_STOCK');
    expect((await places.close(user, s.id, b, s.main)).locations.map((l) => l.id)).toEqual([s.main, c]);
    expect(await stockOf(v1)).toEqual({ [b]: 0, [s.main]: 5 });
    expect(await stockOf(v2)).toEqual({ [b]: 0, [s.main]: 7 });
    expect((await one(`select sum(quantity_delta_on_hand)::int as n, count(*)::int as rows from public.inventory_movements where seller_id = $1 and reason_code = 'TRANSFER'`, [s.id]))).toEqual({ n: 0, rows: 6 });
    // An empty address closes without a destination; its name can be used again.
    await places.close(user, s.id, c);
    await added(s, 'B');
    expect(await code(places.close(user, s.id, b, s.main))).toBe('NOT_FOUND');
  });

  it('closing an address while stock is being added to it never leaves units behind', async () => {
    for (let i = 0; i < 5; i++) {
      const s = await store();
      const b = await added(s, 'B');
      const v = await variant(s.id, { [b]: 3 });
      const [, adjusted] = await Promise.all([places.close(user, s.id, b, s.main), code(seller.adjustStock(user, s.id, { variantId: v, locationId: b, mode: 'ADD', quantity: 2 }))]);
      expect(await stockOf(v)).toEqual({ [b]: 0, [s.main]: adjusted === 'OK' ? 5 : 3 });
    }
  });

  it('units of a cancelled or returned order go back to an open address', async () => {
    const s = await store();
    const b = await added(s, 'B');
    const v = await variant(s.id, { [b]: 1, [s.main]: 9 });
    const only = await variant(s.id, { [b]: 0 });
    const row = (variantId: string, loc: string | null) => db.tx(async (c) => (await one(`select location_id as l from public.inventory_items where id = $1`, [(await restockRow(db, c, s.id, variantId, loc))!.id]))?.l);
    expect(await row(v, b)).toBe(b);
    expect(await row(v, null)).toBe(s.main);
    await places.close(user, s.id, b, s.main);
    expect(await row(v, b)).toBe(s.main);
    // Never had stock at the main one: the row is created there instead of adding units to a closed address.
    await db.tx(async (c) => { await restockRow(db, c, s.id, only, b); });
    expect(await stockOf(only)).toEqual({ [b]: 0, [s.main]: 0 });
  });

  it('a return goes to the address the product left from while the store keeps it', async () => {
    const s = await store();
    const b = await added(s, 'B');
    const [rr, item] = [randomUUID(), randomUUID()];
    const from = (await one(`select ship_from_address_id as id from public.inventory_locations where id = $1`, [b])).id;
    const g = (await one(`insert into public.order_shipping_groups (inventory_location_id, ship_from_address_id) values ($1,$2) returning id`, [b, from])).id;
    await pool.query(`insert into public.order_shipping_group_items values ($1,$2,1)`, [item, g]);
    await pool.query(`insert into public.return_requests values ($1,$2)`, [rr, s.id]);
    const to = async () => (await one(`select a.id from public.return_requests rr join lateral (${RETURN_ADDRESS_SQL('rr')}) a on true where rr.id = $1`, [rr])).id;
    expect(await to()).toBe(s.addr); // a return without items: the main one
    await pool.query(`insert into public.return_items values ($1,$2)`, [rr, item]);
    expect(await to()).toBe(from);
    await places.close(user, s.id, b);
    expect(await to()).toBe(s.addr);
  });

  it('the checkout takes the units of the buyer’s country, also for what is only sold inside it', async () => {
    const s = await store();
    const rd = await added(s, 'RD', 'DO');
    const v = await variant(s.id, { [s.main]: 5, [rd]: 1 });
    const checkout: any = Object.assign(Object.create(CheckoutService.prototype), { db });
    const plan = async (qty: number, country: string) => {
      const m: Map<string, any[]> = (await checkout.originPlan([{ seller_id: s.id, variant_id: v, qty }], country)).get(s.id);
      const names = new Map((await pool.query(`select id::text, label from public.seller_ship_from_addresses where seller_id = $1`, [s.id])).rows.map((r) => [r.id, r.label]));
      return Object.fromEntries([...m].map(([id, lines]) => [names.get(id) ?? 'missing', lines[0].qty]));
    };
    expect(await plan(1, 'DO')).toEqual({ RD: 1 });
    expect(await plan(1, 'US')).toEqual({ 'Almacén principal': 1 });
    expect(await plan(2, 'DO')).toEqual({ 'Almacén principal': 2 });
    await pool.query(`insert into public.destination_restrictions values ($1,null,'DOMESTIC')`, [s.id]);
    expect(await plan(2, 'DO')).toEqual({ RD: 1, missing: 1 });
  });

  it('the buyer can only choose an address of their country, with pickup on and with the whole order', async () => {
    const s = await store();
    const b = await added(s, 'B'), off = await added(s, 'Sin retiro'), rd = await added(await store(), 'Ajena');
    cfg = { enabled: true, maxPerStore: 9 };
    const dr = (await places.create(s.id, address('RD', 'DO', { pickupEnabled: true }))).locations.find((l) => l.label === 'RD')!.id;
    await pool.query(`update public.inventory_locations set pickup_enabled = (id <> $1), pickup_hours = case when id = $2 then 'Lun a vie' end where seller_id = $3`, [off, b, s.id]);
    const all = { [s.main]: 5, [b]: 5, [off]: 5, [dr]: 5 };
    const v1 = await variant(s.id, all), v2 = await variant(s.id, { ...all, [s.main]: 1 });
    const checkout: any = Object.assign(Object.create(CheckoutService.prototype), { db, shipping: { pickupOption: async () => ({ code: 'PICKUP', amount: '0.00' }) } });
    const points = async (lines: [string, number][], country: string | null) =>
      [...(await checkout.pickupPoints(lines.map(([variant_id, qty]) => ({ seller_id: s.id, variant_id, qty })), country, 'USD')).get(s.id).keys()];
    expect(await points([[v1, 1], [v2, 1]], 'US')).toEqual([`PICKUP:${s.main}`, `PICKUP:${b}`]);
    expect(await points([[v1, 1], [v2, 2]], 'US')).toEqual([`PICKUP:${b}`]);
    expect(await points([[v1, 3], [v1, 3]], 'US')).toEqual([]); // the same variant twice is added up
    expect(await points([[v1, 1]], 'DO')).toEqual([`PICKUP:${dr}`]);
    expect(await points([[v1, 1]], null)).toEqual([]);
    expect(await points([[v1, 1]], 'US')).not.toContain(`PICKUP:${rd}`);
    await pool.query(`update public.inventory_items set reserved = 5 where variant_id = $1 and location_id = $2`, [v1, b]);
    expect(await points([[v1, 1]], 'US')).toEqual([`PICKUP:${s.main}`]);
  });

  it('migration of the distance: runs twice, keeps a place once and only with both coordinates', async () => {
    // Roles belong to the whole server, which other suites share: these get names of their own.
    const roles = ['anon', 'authenticated', 'nexovax_api_runtime'].map((r) => `${r}_sl${process.pid}`);
    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261227010000_nexovax_pickup_point_distance.sql'), 'utf8')
      .replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_sl${process.pid}`);
    await pool.query(`create table if not exists public.countries (alpha2 varchar(2) primary key); insert into public.countries values ('US') on conflict do nothing`);
    for (const r of roles) await pool.query(`create role ${r}`);
    await pool.query(sql);
    await pool.query(sql);
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (url: any) => (String(url).endsWith('/17101') ? { ok: true, status: 200, json: async () => [{ countryCode: 'US', latitude: 40.2618, longitude: -76.8831 }] } : { ok: false, status: 404 })) as any;
    try {
      const svc: any = new PickupDistanceService(db, { get: async () => ({ chooseLocation: true }) } as any);
      const keys = [{ kind: 'POSTAL', country: 'US', code: '17101' }, { kind: 'CITY', country: 'US', code: '1' }];
      for (let i = 0; i < 2; i++) expect([...(await svc.coordinates(keys))]).toEqual([['POSTAL:US:17101', { lat: 40.2618, lng: -76.8831 }]]);
      expect(global.fetch).toHaveBeenCalledTimes(2);
      // An unknown place is asked for again after a while.
      await pool.query(`update public.nx_geo_coordinates set fetched_at = now() - interval '31 days'`);
      await svc.coordinates(keys);
      expect(global.fetch).toHaveBeenCalledTimes(3);
      expect((await one(`select count(*)::int as n from public.nx_geo_coordinates`)).n).toBe(2);
    } finally { global.fetch = realFetch; }
    await expect(pool.query(`insert into public.nx_geo_coordinates (kind, country_code, code, latitude) values ('CITY','US','2',1)`)).rejects.toMatchObject({ code: '23514' });
    for (const r of roles) await pool.query(`drop owned by ${r}; drop role ${r}`);
  });
});
