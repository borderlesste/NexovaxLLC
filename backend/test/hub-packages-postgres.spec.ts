// Real PostgreSQL: packages delivered through a Hub (pickup point), from the price at checkout to the buyer's code,
// with the two Hub migrations and the production functions for tracking and fund release (fixtures/pickup-postgres.sql).
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI). Storage and mail are doubles.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/audit', () => ({ recordAudit: jest.fn(async () => undefined) }));

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { toMinor } from '../src/common/money';
import { DbService } from '../src/db/db.service';
import { boxCodeText, DEFAULT_HUB_DELIVERY, HubDeliverySettings } from '../src/hubs/hub-delivery';
import { HubDeliveryService } from '../src/hubs/hub-delivery.service';
import { HubPackagesService } from '../src/hubs/hub-packages.service';
import { DEFAULT_HUB_PROGRAM } from '../src/hubs/hub-program';
import { HubsAdminService } from '../src/hubs/hubs-admin.service';
import { HubsService } from '../src/hubs/hubs.service';
import { MailService } from '../src/mail/mail.service';
import { OrdersService } from '../src/orders/orders.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_hpk${process.pid}`);
const file = (path: string) => withRoles(readFileSync(resolve(__dirname, path), 'utf8'));
const MIGRATION = file('../../supabase/migrations/20261224050000_nexovax_hub_packages.sql');

// What the pickup fixture leaves out. The three shipment functions are simplified stand-ins.
const FIXTURE = `
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
alter table public.users add email text, add locale text default 'es', add status text default 'ACTIVE', add created_at timestamptz default now(), add email_verified_at timestamptz;
create table public.user_profiles (user_id uuid, first_name text, last_name text, display_name text);
create table public.roles (id uuid primary key, code text);
create table public.user_roles (user_id uuid, role_id uuid, revoked_at timestamptz);
alter table public.sellers add slug text, add identity_verified_at timestamptz;
create table public.seller_store_profiles (seller_id uuid, display_name text, support_email text);
create table public.countries (alpha2 text primary key, name text, is_active boolean default true, phone_prefix text, postal_format text, postal_regex text);
create table public.geo_regions (code text, country_code text, name text, ascii_name text, short_code text);
create table public.city_references (country_code text, name text, ascii_name text, admin1_code text, population int);
insert into public.countries (alpha2, name, phone_prefix) values ('DO', 'Dominican Republic', '1'), ('HT', 'Haiti', '509');
create table public.products (id uuid primary key, seller_id uuid);
create table public.checkout_sessions (id uuid primary key, status text not null default 'COMPLETED');
alter table public.payments add checkout_session_id uuid;
create sequence public.order_number start 100001;
alter table public.orders add public_number bigint default nextval('public.order_number'), add lifecycle_status text default 'OPEN';
create table public.order_address_snapshots (order_id uuid, address_type text, recipient_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text);
create table public.nx_order_cancellations (seller_order_id uuid, status text);
create table public.seller_ship_from_addresses (id uuid primary key, seller_id uuid, contact_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text);
create table public.order_shipping_groups (id uuid primary key default gen_random_uuid(), seller_order_id uuid, service_token text, service_name text, carrier_code text, carrier_name text, shipping_provider_code text,
  ship_from_address_id uuid, source_checkout_fulfillment_group_id uuid, created_at timestamptz default now());
create table public.fulfillments (id uuid primary key default gen_random_uuid(), seller_order_id uuid, order_shipping_group_id uuid, status text default 'READY');
create table public.fulfillment_items (fulfillment_id uuid, order_item_id uuid, quantity int);
create table public.checkout_package_plans (id uuid, fulfillment_group_id uuid, status text);
create table public.checkout_packages (package_plan_id uuid, package_sequence int, weight_value numeric, weight_unit text, length_value numeric, width_value numeric, height_value numeric, dimension_unit text, declared_value_amount numeric, declared_value_currency text);
alter table public.shipments alter id set default gen_random_uuid(), alter status set default 'PENDING', alter quantities_shipped_applied_at drop default, add created_at timestamptz default clock_timestamp(), add fulfillment_id uuid,
  add order_shipping_group_id uuid, add shipping_provider_code text, add requested_carrier_code text, add requested_service_token text, add requested_service_name text, add actual_carrier_name text, add actual_service_token text, add actual_service_name text;
create table public.shipment_address_snapshots (shipment_id uuid, address_type text, recipient_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text, email text);
create table public.shipment_packages (id uuid primary key default gen_random_uuid(), shipment_id uuid, package_sequence int, weight_value numeric, weight_unit text, length_value numeric, width_value numeric, height_value numeric,
  dimension_unit text, declared_value_amount numeric, declared_value_currency text);
create table public.shipment_package_items (shipment_package_id uuid, shipment_id uuid, order_item_id uuid, quantity int);
alter table public.shipment_trackings alter id set default gen_random_uuid(), alter current_status set default 'UNKNOWN', add tracking_number text, add carrier_code text;
create function public.mark_shipment_ready(p uuid) returns void language sql as $$ update public.shipments set status = 'READY_TO_SHIP' where id = p $$;
create function public.register_external_tracking(p uuid, p_provider text, p_carrier text, p_number text, p_url text, p_source text) returns uuid language sql as $$
  insert into public.shipment_trackings (shipment_id, tracking_number, carrier_code) values (p, p_number, p_carrier) returning id $$;
create function public.dispatch_shipment(p uuid) returns void language sql as $$ update public.shipments set status = 'SHIPPED', shipped_at = now() where id = p $$;
`;

withPostgres('Hub packages in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  let hubs: HubsService;
  let delivery: HubDeliveryService;
  let packages: HubPackagesService;
  let admin: HubsAdminService;
  let orders: OrdersService;
  let realMail: any;
  let cfg: HubDeliverySettings;
  const ON: HubDeliverySettings = { ...DEFAULT_HUB_DELIVERY, countries: ['DO'] };
  const stored = new Map<string, Buffer>();
  const mails: string[] = [];
  const sent: any[] = [];
  const notices: { userId: string; type: string }[] = [];
  let storageUp = true;
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const HOURS = [{ day: 1, open: '08:00', close: '18:00' }];
  const settings: any = {
    get: async (k: string) => ({ 'hubs.delivery': cfg, 'hubs.program': DEFAULT_HUB_PROGRAM, 'security.controls': { payoutHoldDays: 2, identityDocRetentionDays: 30 } } as any)[k],
    currency: async () => 'USD',
  };
  const storage: any = {
    uploadPrivateDocument: async (_b: string, prefix: string, f: any) => {
      const key = `${prefix}/${randomUUID()}.webp`;
      stored.set(key, f.buffer);
      return { key, name: 'x.webp', mime: 'image/webp', size: f.buffer.length, sha256: createHash('sha256').update(f.buffer).digest('hex') };
    },
    purgePrivateObject: async (_b: string, key: string) => storageUp && (stored.delete(key), true),
    removeObjects: async (_b: string, keys: string[]) => keys.forEach((k) => stored.delete(k)),
    download: async (_b: string, key: string) => stored.get(key),
  };
  const jobs: Promise<unknown>[] = [];
  const mail: any = {
    fire: (f: () => Promise<unknown>) => void jobs.push(f()),
    hubPackageBuyer: async (_id: string, e: string) => mails.push(`BUYER_${e}`),
    hubPackageSeller: async (_id: string, e: string) => mails.push(`SELLER_${e}`),
    shipmentDelivered: async () => mails.push('DELIVERED'),
    sellerOrderShipped: async () => mails.push('SHIPPED'),
    hubStatusChanged: async () => undefined,
  };
  const settle = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
  const code = (c: string) => expect.objectContaining({ code: c });
  const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
  const PHOTO = (text: string = randomUUID()) => ({ originalname: 'caja.jpg', mimetype: 'image/jpeg', size: 10, buffer: Buffer.from(text) });

  async function newUser(name = 'Ana Pérez') {
    const id = randomUUID();
    await pool.query(`insert into public.users (id, email) values ($1, $2)`, [id, `${id}@example.com`]);
    await pool.query(`insert into public.user_profiles values ($1, $2, null, $2)`, [id, name]);
    return { id, roles: ['CUSTOMER'] } as any;
  }
  async function newStore(owner?: any) {
    const id = randomUUID();
    const o = owner ?? (await newUser('Tienda'));
    await pool.query(`insert into public.sellers (id, owner_user_id, slug) values ($1,$2,$3)`, [id, o.id, id.slice(0, 8)]);
    await pool.query(`insert into public.seller_store_profiles values ($1, 'Moda Sur', null)`, [id]);
    const from = randomUUID();
    await pool.query(`insert into public.seller_ship_from_addresses (id, seller_id, contact_name, city, country_code) values ($1,$2,'Tienda','Moca','DO')`, [from, id]);
    return { id, owner: o, from };
  }
  async function product(sellerId: string, size: 'S' | 'M' | 'L' | null = 'S') {
    const id = randomUUID();
    await pool.query(`insert into public.products values ($1,$2)`, [id, sellerId]);
    if (size) await delivery.setProductSize(sellerId, id, size, ADMIN.id);
    return id;
  }
  async function newHub(over: Record<string, unknown> = {}, owner?: any) {
    const u = owner ?? (await newUser('Hub Ana'));
    const h = { country_code: 'DO', name: 'Colmado Ana', city: 'Santiago', region: 'Santiago', capacity_packages: 30, max_package_value: 100, max_held_value: 500, status: 'ACTIVE', ...over };
    const app = await one(
      `insert into public.nx_hub_applications (user_id, country_code, point_name, contact_name, phone, region, city, sector, address_line, hours, capacity_packages, status, reviewed_by, reviewed_at)
       values ($1,$2,$3,'Ana Pérez','+18095550101',$4,$5,'Los Jardines','Calle 5 #12',$6::jsonb,$7,'APPROVED',$8,now()) returning id`,
      [u.id, h.country_code, h.name, h.region, h.city, JSON.stringify(HOURS), h.capacity_packages, ADMIN.id],
    );
    const r = await one(
      `insert into public.nx_hubs (application_id, user_id, country_code, name, contact_name, phone, region, city, sector, address_line, reference, hours, capacity_packages, currency_code, max_package_value, max_held_value, approved_by, status)
       values ($1,$2,$3,$4,'Ana Pérez','+18095550101',$5,$6,'Los Jardines','Calle 5 #12','Frente al parque',$7::jsonb,$8,'USD',$9,$10,$11,$12) returning id`,
      [app.id, u.id, h.country_code, h.name, h.region, h.city, JSON.stringify(HOURS), h.capacity_packages, h.max_package_value, h.max_held_value, ADMIN.id, h.status],
    );
    return { id: r.id as string, user: u, applicationId: app.id as string };
  }
  const reservation = (buyer: any, sellerId: string, hubId: string, productId: string, value = '40', fee = '2.00', sessionId = randomUUID()) => ({
    sessionId, userId: buyer.id, countryCode: 'DO', currency: 'USD', expiresAt: new Date(Date.now() + 3_600_000),
    groups: [{ sellerId, hubId, lines: [{ productId, quantity: 1 }], value: toMinor(value), fee: toMinor(fee) }],
  });
  const reserve = async (r: ReturnType<typeof reservation>) => {
    await pool.query(`insert into public.checkout_sessions (id) values ($1) on conflict do nothing`, [r.sessionId]);
    await db.tx((c) => delivery.reserve(c, r));
  };
  /** A paid order with delivery at the Hub, ready to be sent by the store. */
  async function paidOrder(o: { hub?: Awaited<ReturnType<typeof newHub>>; buyer?: any; store?: Awaited<ReturnType<typeof newStore>>; value?: string; fee?: string } = {}) {
    const hub = o.hub ?? (await newHub()), buyer = o.buyer ?? (await newUser('Luis Gómez Rosario')), store = o.store ?? (await newStore());
    const r = reservation(buyer, store.id, hub.id, await product(store.id), o.value, o.fee);
    await reserve(r);
    const order = randomUUID(), so = randomUUID();
    await pool.query(`insert into public.orders (id, customer_id) values ($1,$2)`, [order, buyer.id]);
    await pool.query(`insert into public.payments (order_id, checkout_session_id, environment) values ($1,$2,'LIVE')`, [order, r.sessionId]);
    await pool.query(`insert into public.seller_orders (id, order_id, seller_id, fulfillment_status) values ($1,$2,$3,'FULFILLED')`, [so, order, store.id]);
    const item = await one(`insert into public.order_items (order_id, seller_order_id, shipped_quantity) values ($1,$2,0) returning id`, [order, so]);
    await pool.query(`insert into public.order_address_snapshots (order_id, address_type, recipient_name, line1, city, country_code) values ($1,'SHIPPING','Luis Gómez Rosario','Casa 1','Moca','DO')`, [order]);
    const g = await one(
      `insert into public.order_shipping_groups (seller_order_id, service_token, service_name, carrier_code, carrier_name, shipping_provider_code, ship_from_address_id) values ($1,'NX_HUB','Colmado Ana','HUB','Hub NexovaX','MARKETPLACE',$2) returning id`,
      [so, store.from]);
    const f = await one(`insert into public.fulfillments (seller_order_id, order_shipping_group_id) values ($1,$2) returning id`, [so, g.id]);
    await pool.query(`insert into public.fulfillment_items values ($1,$2,1)`, [f.id, item.id]);
    return { hub, buyer, store, order, so, sessionId: r.sessionId };
  }
  const pkg = (so: string) => one(`select * from public.nx_hub_packages where seller_order_id = $1`, [so]);
  async function sentPackage(o: Parameters<typeof paidOrder>[0] = {}) {
    const p = await paidOrder(o);
    await packages.sellerPhoto(p.store.id, p.so, p.store.owner.id, PHOTO());
    await orders.ship(p.store.id, p.so, p.store.owner.id, {});
    return { ...p, k: await pkg(p.so) };
  }
  async function atHub(o: Parameters<typeof paidOrder>[0] = {}) {
    const p = await sentPackage(o);
    await packages.checkIn(p.hub.user, p.k.id, { size: 'S' }, PHOTO());
    return { ...p, k: await pkg(p.so) };
  }
  const wrong = (c: string) => (c === '000000' ? '111111' : '000000');
  const actions = async (id: string) => (await pool.query(`select action from public.nx_hub_package_events where package_id = $1 order by id`, [id])).rows.map((r) => r.action);

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 20 });
    pool.on('error', () => undefined);
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    await pool.query(file('fixtures/pickup-postgres.sql'));
    await pool.query(FIXTURE);
    await pool.query(`insert into public.currencies values ('USD', 2)`);
    await pool.query(`insert into public.payout_policy_definitions (rule_version_id, release_trigger_code, hold_period_seconds) values ($1,'DELIVERED',0)`, [randomUUID()]);
    const role = randomUUID();
    await pool.query(`insert into public.roles values ($1, 'ADMIN')`, [role]);
    await pool.query(`insert into public.users (id, email) values ($1, 'admin@example.com')`, [ADMIN.id]);
    await pool.query(`insert into public.user_roles values ($1, $2, null)`, [ADMIN.id, role]);
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const make = () => {
      hubs = new HubsService(db, storage, settings, mail, { notify: async (userId: string, n: any) => void notices.push({ userId, type: n.eventType }) } as any);
      delivery = new HubDeliveryService(db, settings, hubs);
      orders = new OrdersService(db, mail, null!, null!, null!, settings, delivery);
      // The full order page is not under test: only what a Hub adds to it.
      orders.detail = (async (scope: any, id: string) => [...(await delivery.forOrder(id, scope.kind)).values()]) as any;
      (orders as any).logger = { warn() {}, log() {}, error() {} };
      packages = new HubPackagesService(db, hubs, delivery, orders, storage, mail);
      admin = new HubsAdminService(db, hubs, storage, settings, mail, delivery);
    };
    make();
    cfg = ON;
    // Before the migrations nothing is offered and nothing breaks.
    expect(await delivery.offers({ userId: ADMIN.id, address: { country_code: 'DO' }, currency: 'USD', groups: [{ sellerId: randomUUID(), lines: [], value: 0n }] })).toEqual(new Map());
    expect([await delivery.sync(), await packages.tick(), await packages.purgePhotos(), await delivery.attentionCount(), (await delivery.forOrder(randomUUID(), 'customer')).size]).toEqual([0, 0, 0, 0, 0]);
    await expect(packages.panel(ADMIN)).rejects.toEqual(code('HUBS_UNAVAILABLE'));
    await expect(pool.query(MIGRATION)).rejects.toThrow('Run 20261224030000');
    await pool.query(file('../../supabase/migrations/20261224030000_nexovax_hub_applications.sql'));
    await pool.query(MIGRATION);
    await pool.query(MIGRATION);
    make();
    realMail = Object.assign(Object.create(MailService.prototype), { db, send: async (i: any) => void sent.push(i) });
  });
  beforeEach(() => {
    cfg = ON;
    storageUp = true;
    mails.length = notices.length = sent.length = 0;
  });
  afterEach(settle);
  afterAll(async () => {
    try {
      await settle();
      for (const r of ['nexovax_api_runtime', 'authenticated', 'anon']) await pool?.query(withRoles(`drop owned by ${r}; drop role ${r}`)).catch(() => undefined);
      await pool?.end();
    } finally {
      await pg?.stop();
    }
  });

  it('is private, and what the buyer accepted and the history cannot be changed by the API', async () => {
    const r = await pool.query(withRoles(`
      select c.relname, c.relrowsecurity as rls, has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select') as public,
             has_table_privilege('nexovax_api_runtime', c.oid, 'insert') as ins, has_table_privilege('nexovax_api_runtime', c.oid, 'update') or has_table_privilege('nexovax_api_runtime', c.oid, 'delete') as change
        from pg_class c where c.relkind = 'r' and (c.relname like 'nx_hub_package%' or c.relname in ('nx_product_hub_size','nx_hub_checkout_choices')) order by 1`));
    expect(r.rows).toHaveLength(5);
    for (const t of r.rows) expect([t.relname, t.rls, t.public, t.ins, t.change]).toEqual([t.relname, true, false, true, !/choices|events/.test(t.relname)]);
  });

  describe('checkout', () => {
    const offers = async (buyer: any, sellerId: string, productId: string, value = '40', chosen?: string) =>
      (await delivery.offers({ userId: buyer.id, address: { country_code: 'DO', city: 'Santiago', region: null }, currency: 'USD', groups: [{ sellerId, lines: [{ productId, quantity: 1 }], value: toMinor(value), chosen }] })).get(sellerId) ?? [];

    it('offers only Hubs that can take the package, with its price, and none while it is off', async () => {
      const store = await newStore(), buyer = await newUser(), p = await product(store.id);
      const near = await newHub({ name: 'Z cerca' }), far = await newHub({ name: 'A lejos', city: 'Moca' });
      const closed = await newHub({ status: 'SUSPENDED' }), small = await newHub({ max_package_value: 30 }), haiti = await newHub({ country_code: 'HT' });
      const own = await newHub({}, buyer), storeHub = await newHub({}, store.owner);
      const list = await offers(buyer, store.id, p);
      const ids = list.map((o) => o.hub!.id);
      expect(ids.indexOf(near.id)).toBeLessThan(ids.indexOf(far.id));
      for (const h of [closed, small, haiti, own, storeHub]) expect(ids).not.toContain(h.id);
      expect(list[0]).toMatchObject({ code: `HUB:${ids[0]}`, carrierCode: 'HUB', serviceToken: 'NX_HUB', amount: '2.00', currency: 'USD', hub: { size: 'S', storageDays: 7 } });
      // A product without a size, or with its size removed, is not sent through Hubs.
      expect(await offers(buyer, store.id, await product(store.id, null))).toEqual([]);
      await delivery.setProductSize(store.id, p, null, store.owner.id);
      expect(await offers(buyer, store.id, p)).toEqual([]);
      cfg = DEFAULT_HUB_DELIVERY;
      expect(await offers(buyer, store.id, await product(store.id))).toEqual([]);
      await expect(reserve(reservation(buyer, store.id, near.id, p))).rejects.toEqual(code('SHIPPING_OPTION_UNAVAILABLE'));
    });

    it('two buyers cannot take the last place, nor pass the value the Hub may hold', async () => {
      const store = await newStore(), p = await product(store.id), hub = await newHub({ capacity_packages: 1 });
      const rs = await Promise.allSettled([1, 2, 3].map(async () => reserve(reservation(await newUser(), store.id, hub.id, p))));
      expect(rs.map((r) => (r.status === 'fulfilled' ? 'OK' : r.reason.code)).sort()).toEqual(['HUB_FULL', 'HUB_FULL', 'OK']);
      expect((await one(`select count(*)::int as n from public.nx_hub_checkout_choices where hub_id = $1`, [hub.id])).n).toBe(1);
      const rich = await newHub({ max_package_value: 60, max_held_value: 100 });
      await reserve(reservation(await newUser(), store.id, rich.id, p, '60', '3.00'));
      await expect(reserve(reservation(await newUser(), store.id, rich.id, p, '41', '2.05'))).rejects.toEqual(code('HUB_FULL'));
      await reserve(reservation(await newUser(), store.id, rich.id, p, '40', '2.00'));
      expect(await delivery.load(rich.id)).toEqual({ packages: 2, value: 100 });
      // An abandoned checkout gives its place back.
      await pool.query(`update public.checkout_sessions set status = 'EXPIRED' where id in (select checkout_session_id from public.nx_hub_checkout_choices where hub_id = $1)`, [rich.id]);
      expect(await delivery.load(rich.id)).toEqual({ packages: 0, value: 0 });
    });

    it('checks price, size and who is who again when the order is placed', async () => {
      const store = await newStore(), buyer = await newUser(), p = await product(store.id), hub = await newHub();
      await expect(reserve(reservation(buyer, store.id, hub.id, p, '40', '1.99'))).rejects.toEqual(code('CHECKOUT_TOTAL_CHANGED'));
      await expect(reserve(reservation(hub.user, store.id, hub.id, p))).rejects.toEqual(code('SHIPPING_OPTION_UNAVAILABLE'));
      await expect(reserve(reservation(buyer, store.id, hub.id, await product(store.id, null)))).rejects.toEqual(code('SHIPPING_OPTION_UNAVAILABLE'));
      const other = await newStore();
      await expect(delivery.setProductSize(other.id, p, 'L', other.owner.id)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('the store sends it', () => {
    it('gives the order one package, asks for the photo and ships to the Hub with the box code', async () => {
      const p = await paidOrder();
      const counts = await Promise.all([delivery.sync(p.order), delivery.sync(p.order), delivery.sync(p.order)]);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
      const k = await pkg(p.so);
      expect(k).toMatchObject({ status: 'CREATED', size: 'S', fee: '2.00', declared_value: '40.00', pickup_code: null });
      await expect(orders.ship(p.store.id, p.so, p.store.owner.id, {})).rejects.toEqual(code('HUB_PHOTO_REQUIRED'));
      await expect(packages.sellerPhoto(p.store.id, p.so, p.store.owner.id)).rejects.toEqual(code('HUB_BOX_PHOTO_REQUIRED'));
      await expect(packages.sellerPhoto((await newStore()).id, p.so, p.store.owner.id, PHOTO())).rejects.toMatchObject({ status: 404 });
      await packages.sellerPhoto(p.store.id, p.so, p.store.owner.id, PHOTO('one'));
      const [view] = (await packages.sellerPhoto(p.store.id, p.so, p.store.owner.id, PHOTO('two'))) as any;
      expect(view.files).toHaveLength(1);
      expect((await packages.file({ kind: 'seller', sellerId: p.store.id, userId: p.store.owner.id }, k.id, view.files[0].id)).buffer.toString()).toBe('two');
      await pool.query(`update public.nx_hubs set status = 'SUSPENDED' where id = $1`, [p.hub.id]);
      await expect(orders.ship(p.store.id, p.so, p.store.owner.id, {})).rejects.toEqual(code('HUB_NOT_ACTIVE'));
      await pool.query(`update public.nx_hubs set status = 'ACTIVE' where id = $1`, [p.hub.id]);

      // Whatever carrier the request names, it goes to the Hub.
      const r = await orders.ship(p.store.id, p.so, p.store.owner.id, { mode: 'MANUAL', carrierCode: 'PICKUP', trackingNumber: 'X' });
      expect(r.shipments).toEqual([expect.objectContaining({ trackingNumber: boxCodeText(k.box_code), carrier: 'Colmado Ana' })]);
      await settle();
      expect((await pkg(p.so)).status).toBe('SENT');
      expect(mails).toEqual(['SHIPPED']);
      expect(notices).toEqual([{ userId: p.hub.user.id, type: 'HUB_PACKAGE_INCOMING' }]);
      expect(await one(`select a.recipient_name, a.line1, a.city, a.phone, a.email, s.status, s.actual_carrier_code from public.shipments s join public.shipment_address_snapshots a on a.shipment_id = s.id and a.address_type = 'TO' where s.seller_order_id = $1`, [p.so]))
        .toEqual({ recipient_name: 'Luis Gómez Rosario', line1: 'Calle 5 #12', city: 'Santiago', phone: '+18095550101', email: null, status: 'IN_TRANSIT', actual_carrier_code: 'HUB' });
      await expect(packages.sellerPhoto(p.store.id, p.so, p.store.owner.id, PHOTO())).rejects.toEqual(code('HUB_PACKAGE_ALREADY_SENT'));
      // Neither the store nor the buyer can say it was delivered: only the code does.
      const sh = await one(`select id from public.shipments where seller_order_id = $1`, [p.so]);
      await expect(orders.updateTracking({ kind: 'customer', userId: p.buyer.id } as any, sh.id, 'DELIVERED')).rejects.toEqual(code('HUB_SHIPMENT'));
      await expect(orders.updateTracking({ kind: 'seller', sellerId: p.store.id, userId: p.store.owner.id } as any, sh.id, 'OUT_FOR_DELIVERY')).rejects.toEqual(code('HUB_SHIPMENT'));
    });

    it('a cancelled order closes its package and frees the place', async () => {
      const p = await paidOrder();
      await delivery.sync(p.order);
      expect(await delivery.load(p.hub.id)).toEqual({ packages: 1, value: 40 });
      await pool.query(`insert into public.nx_order_cancellations values ($1, 'REFUNDED')`, [p.so]);
      await delivery.sync();
      expect((await pkg(p.so)).status).toBe('CANCELLED');
      expect(await delivery.load(p.hub.id)).toEqual({ packages: 0, value: 0 });
    });
  });

  describe('the Hub receives and hands over', () => {
    it('receives with a photo, shows the code only to the buyer and delivers with it', async () => {
      const p = await sentPackage();
      const other = await newHub();
      const box = boxCodeText(p.k.box_code);
      await expect(packages.find(other.user, box)).rejects.toEqual(code('HUB_PACKAGE_ELSEWHERE'));
      await expect(packages.find(p.hub.user, 'AAA-AAAB')).rejects.toEqual(code('HUB_BOX_CODE_INVALID'));
      const number = (await one(`select public_number as n from public.orders where id = $1`, [p.order])).n;
      const [found] = await packages.find(p.hub.user, box.toLowerCase());
      expect(await packages.find(p.hub.user, `NX-${number}`)).toEqual([found]);
      expect(found).toMatchObject({ id: p.k.id, boxCode: box, status: 'SENT', recipient: 'Luis R.' });
      // Neither the price nor the full name (dates left out: they hold any two digits).
      expect(JSON.stringify({ ...found, sentAt: null })).not.toMatch(/40|Gómez/);
      expect(found).not.toHaveProperty('value');

      await expect(packages.checkIn(p.hub.user, p.k.id, { size: 'S' })).rejects.toEqual(code('HUB_BOX_PHOTO_REQUIRED'));
      await expect(packages.checkIn(p.hub.user, p.k.id, { size: 'S', damaged: true }, PHOTO())).rejects.toEqual(code('HUB_DAMAGE_NOTE_REQUIRED'));
      await expect(packages.checkIn(other.user, p.k.id, { size: 'S' }, PHOTO())).rejects.toMatchObject({ status: 404 });
      const files = stored.size;
      const twice = await Promise.allSettled([1, 2].map(() => packages.checkIn(p.hub.user, p.k.id, { size: 'M' }, PHOTO())));
      expect(twice.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(stored.size).toBe(files + 1);
      await settle();
      expect(mails.filter((m) => m === 'BUYER_READY')).toHaveLength(1);
      expect(notices.at(-1)).toEqual({ userId: p.store.owner.id, type: 'HUB_PACKAGE_ARRIVED' });

      const k = await pkg(p.so);
      expect(k).toMatchObject({ status: 'AT_HUB', received_size: 'M', condition: 'OK', pickup_code: expect.stringMatching(/^\d{6}$/) });
      // Until the end of the seventh day, at the Hub.
      expect((await one(`select to_char($1::timestamptz at time zone 'America/Santo_Domingo', 'HH24:MI:SS') as t, ($1::timestamptz at time zone 'America/Santo_Domingo')::date - (now() at time zone 'America/Santo_Domingo')::date as days`, [k.pickup_deadline]))).toEqual({ t: '23:59:59', days: 7 });
      const see = async (who: any) => (await delivery.forOrder(p.order, who)).get(p.so)!;
      expect((await see('customer')).pickupCode).toBe(k.pickup_code);
      for (const who of ['seller', 'admin']) expect(JSON.stringify(await see(who))).not.toContain(k.pickup_code);
      expect(JSON.stringify(await packages.panel(p.hub.user))).not.toContain(k.pickup_code);
      expect(JSON.stringify(await packages.detail(k.id))).not.toContain(k.pickup_code);

      // First the agent checks the code and sees who collects; nothing is delivered yet.
      expect(await packages.pickup(p.hub.user, k.id, k.pickup_code, false)).toMatchObject({ delivered: false, recipient: 'Luis Gómez Rosario', orderNumber: `NX-${number}`, boxCode: box });
      expect((await pkg(p.so)).status).toBe('AT_HUB');
      const done = await Promise.allSettled([1, 2, 3].map(() => packages.pickup(p.hub.user, k.id, k.pickup_code, true)));
      expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      await settle();
      expect(mails.filter((m) => m === 'DELIVERED')).toHaveLength(1);
      expect(await pkg(p.so)).toMatchObject({ status: 'DELIVERED', pickup_code: null, delivered_at: expect.any(Date) });
      expect((await one(`select fulfillment_status as s from public.seller_orders where id = $1`, [p.so])).s).toBe('DELIVERED');
      const ev = (await pool.query(`select e.normalized_status as s, e.provider_payload->>'source' as src from public.tracking_events e join public.shipment_trackings t on t.id = e.tracking_id join public.shipments s on s.id = t.shipment_id where s.seller_order_id = $1 order by e.event_at`, [p.so])).rows;
      expect(ev).toEqual([{ s: 'IN_TRANSIT', src: 'manual' }, { s: 'OUT_FOR_DELIVERY', src: 'hub' }, { s: 'DELIVERED', src: 'hub' }]);
      expect(await actions(k.id)).toEqual(['CREATE', 'PHOTO', 'SEND', 'CHECKIN', 'DELIVER']);
      expect((await packages.panel(p.hub.user)).done.map((x) => x.id)).toEqual([k.id]);
    });

    it('parallel wrong codes never get past the limit, lock the package and need the team', async () => {
      const p = await atHub();
      const rs = await Promise.allSettled(Array.from({ length: 10 }, () => packages.pickup(p.hub.user, p.k.id, wrong(p.k.pickup_code), true)));
      const out = rs.map((r) => (r as any).reason?.code);
      expect(out.filter((c) => c === 'HUB_CODE_INVALID')).toHaveLength(2);
      expect(out.filter((c) => c === 'HUB_PACKAGE_LOCKED')).toHaveLength(8);
      await settle();
      expect(mails.filter((m) => m === 'BUYER_LOCKED')).toHaveLength(1);
      expect(notices.filter((n) => n.type === 'HUB_PACKAGE_LOCKED')).toEqual([{ userId: ADMIN.id, type: 'HUB_PACKAGE_LOCKED' }]);
      expect((await pkg(p.so)).pickup_attempts).toBe(3);
      await expect(packages.pickup(p.hub.user, p.k.id, p.k.pickup_code, true)).rejects.toEqual(code('HUB_PACKAGE_LOCKED'));
      expect((await delivery.forOrder(p.order, 'customer')).get(p.so)).toMatchObject({ locked: true, pickupCode: null });
      expect((await packages.list('ATTENTION')).packages.find((x) => x.id === p.k.id)?.reasons).toEqual(['LOCKED']);

      await packages.act(ADMIN, p.k.id, 'UNLOCK', {});
      const k = await pkg(p.so);
      expect(k).toMatchObject({ locked_at: null, pickup_attempts: 0, status: 'AT_HUB' });
      await packages.pickup(p.hub.user, p.k.id, k.pickup_code, true);
      expect((await pkg(p.so)).status).toBe('DELIVERED');
      await expect(packages.act(ADMIN, p.k.id, 'DELIVER', { note: 'x' })).rejects.toEqual(code('INVALID_TRANSITION'));
    });

    it('nobody hands a package to themselves, and only the owner of the Hub can work on it', async () => {
      const p = await atHub();
      // The person in charge joined the store after the sale.
      await pool.query(`insert into public.seller_members (seller_id, user_id) values ($1,$2)`, [p.store.id, p.hub.user.id]);
      await expect(packages.pickup(p.hub.user, p.k.id, p.k.pickup_code, true)).rejects.toEqual(code('HUB_SELF_ORDER'));
      await expect(packages.act(p.buyer, p.k.id, 'DELIVER', { note: 'yo' })).rejects.toEqual(code('HUB_OWN_PACKAGE'));
      await expect(packages.act(ADMIN, p.k.id, 'DELIVER', {})).rejects.toEqual(code('REASON_REQUIRED'));
      expect(await packages.act(ADMIN, p.k.id, 'DELIVER', { note: 'Confirmado por teléfono' })).toMatchObject({ status: 'DELIVERED', note: 'Confirmado por teléfono' });
      await expect(packages.panel(p.buyer)).rejects.toMatchObject({ status: 404 });
    });

    it('photos are only for the buyer, the store, its Hub and the team', async () => {
      const p = await atHub();
      const f = (await delivery.forOrder(p.order, 'customer')).get(p.so)!.files;
      expect(f.map((x) => x.kind)).toEqual(['DROPOFF', 'CHECKIN']);
      const stranger = await newUser(), otherStore = await newStore();
      for (const [reader, ok] of [
        [{ kind: 'customer', userId: p.buyer.id }, true], [{ kind: 'customer', userId: stranger.id }, false], [{ kind: 'hub', userId: p.hub.user.id }, true], [{ kind: 'hub', userId: p.buyer.id }, false],
        [{ kind: 'seller', sellerId: p.store.id, userId: '' }, true], [{ kind: 'seller', sellerId: otherStore.id, userId: '' }, false], [{ kind: 'admin', userId: ADMIN.id }, true],
      ] as const) {
        const r = packages.file(reader as any, p.k.id, f[1].id);
        if (ok) expect((await r).mime).toBe('image/webp');
        else await expect(r).rejects.toMatchObject({ status: 404 });
      }
      expect((await actions(p.k.id)).filter((a) => a === 'VIEW_FILE')).toHaveLength(1);
    });
  });

  describe('when something goes wrong', () => {
    it('reminds once, sends back what nobody collected and gives it to the store with its own code', async () => {
      const p = await atHub();
      await packages.tick();
      expect(await actions(p.k.id)).not.toContain('REMIND');
      await pool.query(`update public.nx_hub_packages set received_at = now() - interval '6 days', pickup_deadline = now() + interval '1 day' where id = $1`, [p.k.id]);
      await packages.tick();
      await packages.tick();
      await settle();
      expect(mails.filter((m) => m === 'BUYER_REMINDER')).toHaveLength(1);
      await pool.query(`update public.nx_hub_packages set pickup_deadline = now() - interval '1 minute' where id = $1`, [p.k.id]);
      await Promise.all([packages.tick(), packages.tick()]);
      await settle();
      expect(mails.filter((m) => /EXPIRED/.test(m)).sort()).toEqual(['BUYER_EXPIRED', 'SELLER_EXPIRED']);
      const k = await pkg(p.so);
      expect(k).toMatchObject({ status: 'TO_RETURN', pickup_code: null, return_code: expect.stringMatching(/^\d{6}$/) });
      expect((await delivery.forOrder(p.order, 'seller')).get(p.so)!.returnCode).toBe(k.return_code);
      expect((await delivery.forOrder(p.order, 'customer')).get(p.so)!.returnCode).toBeNull();
      await expect(packages.pickup(p.hub.user, k.id, p.k.pickup_code, true)).rejects.toEqual(code('HUB_PACKAGE_NOT_WAITING'));
      await expect(packages.returnToStore(p.hub.user, k.id, wrong(k.return_code))).rejects.toEqual(code('HUB_CODE_INVALID'));

      // The buyer appears before the store does: more days and a new code.
      await packages.act(ADMIN, k.id, 'EXTEND', { note: 'Viene mañana', days: 2 });
      const again = await pkg(p.so);
      expect(again).toMatchObject({ status: 'AT_HUB', return_code: null, pickup_attempts: 0 });
      expect((await one(`select status from public.shipments where seller_order_id = $1`, [p.so])).status).toBe('OUT_FOR_DELIVERY');
      await packages.act(ADMIN, k.id, 'SEND_BACK', { note: 'Ya no lo quiere' });
      const back = await pkg(p.so);
      await packages.returnToStore(p.hub.user, k.id, back.return_code);
      expect(await pkg(p.so)).toMatchObject({ status: 'RETURNED', return_code: null, closed_at: expect.any(Date) });
      expect((await one(`select status from public.shipments where seller_order_id = $1`, [p.so])).status).toBe('RETURNED');
      expect(await delivery.load(p.hub.id)).toEqual({ packages: 0, value: 0 });
    });

    it('a locked package does not go back by itself', async () => {
      const p = await atHub();
      for (let i = 0; i < 3; i++) await packages.pickup(p.hub.user, p.k.id, wrong(p.k.pickup_code), false).catch(() => undefined);
      await pool.query(`update public.nx_hub_packages set pickup_deadline = now() - interval '1 day' where id = $1`, [p.k.id]);
      await packages.tick();
      expect((await pkg(p.so)).status).toBe('AT_HUB');
    });

    it('warns about boxes that never arrive or arrive damaged, and closes the lost ones', async () => {
      const p = await sentPackage(), d = await sentPackage({ hub: p.hub });
      const before = await delivery.attentionCount();
      await pool.query(`update public.nx_hub_packages set sent_at = now() - interval '6 days' where id = $1`, [p.k.id]);
      await packages.checkIn(d.hub.user, d.k.id, { size: 'S', damaged: true, note: 'Esquina rota' }, PHOTO());
      await settle();
      expect(notices.some((n) => n.type === 'HUB_PACKAGE_DAMAGED' && n.userId === ADMIN.id)).toBe(true);
      expect(await delivery.attentionCount()).toBe(before + 2);
      const list = (await packages.list('ATTENTION')).packages;
      expect([p, d].map((x) => list.find((y) => y.id === x.k.id)?.reasons)).toEqual([['LATE'], ['DAMAGED']]);
      expect((await delivery.forOrder(d.order, 'customer')).get(d.so)).toMatchObject({ damaged: true, conditionNote: 'Esquina rota' });
      await packages.act(ADMIN, p.k.id, 'LOST', { note: 'No aparece' });
      await settle();
      expect(mails.filter((m) => /LOST/.test(m)).sort()).toEqual(['BUYER_LOST', 'SELLER_LOST']);
      expect((await one(`select status from public.shipments where seller_order_id = $1`, [p.so])).status).toBe('EXCEPTION');
      for (const f of ['ATTENTION', 'COMING', 'STORED', 'DONE', 'otra']) expect((await packages.list(f)).packages.length).toBeGreaterThan(0);
    });

    it('deletes the photos some days after the package ends', async () => {
      const p = await atHub();
      await packages.pickup(p.hub.user, p.k.id, p.k.pickup_code, true);
      await packages.purgePhotos();
      const keys = (await pool.query(`select storage_key as k from public.nx_hub_package_files where package_id = $1`, [p.k.id])).rows.map((r) => r.k);
      expect(keys.every((k: string) => stored.has(k))).toBe(true);
      await pool.query(`update public.nx_hub_package_files set purge_after = now() - interval '1 minute' where package_id = $1`, [p.k.id]);
      storageUp = false;
      expect(await packages.purgePhotos()).toBe(0);
      storageUp = true;
      expect(await packages.purgePhotos()).toBeGreaterThanOrEqual(2);
      expect(keys.some((k: string) => stored.has(k))).toBe(false);
      expect((await delivery.forOrder(p.order, 'customer')).get(p.so)!.files).toEqual([]);
    });
  });

  describe('the Hub itself', () => {
    const data = { name: 'Colmado Ana', contactName: 'Ana Pérez', phone: '+1 809 555 0101', region: 'Santiago', city: 'Santiago', sector: 'Los Jardines', addressLine: 'Calle 5 #12', reference: 'Frente al parque', hours: HOURS, capacityPackages: 30 };

    it('is not closed nor moved while it has packages; its phone and hours can change', async () => {
      const p = await atHub();
      await expect(admin.setStatus(ADMIN, p.hub.id, 'CLOSE', 'x')).rejects.toEqual(code('HUB_HAS_PACKAGES'));
      await expect(admin.updateData(ADMIN, p.hub.id, { ...data, addressLine: 'Calle 9 #1' })).rejects.toEqual(code('HUB_HAS_PACKAGES'));
      expect((await admin.updateData(ADMIN, p.hub.id, { ...data, phone: '809 555 0202' })).hub).toMatchObject({ phone: '+18095550202', load: { packages: 1, value: 40 } });
      // The order keeps the address and shows the new phone.
      expect((await delivery.forOrder(p.order, 'customer')).get(p.so)!.hub).toMatchObject({ phone: '+18095550202', addressLine: 'Calle 5 #12' });
      // Suspended, it still hands over what it has.
      await admin.setStatus(ADMIN, p.hub.id, 'SUSPEND', 'Revisión');
      await packages.pickup(p.hub.user, p.k.id, p.k.pickup_code, true);
      expect((await admin.updateData(ADMIN, p.hub.id, { ...data, addressLine: 'Calle 9 #1' })).hub).toMatchObject({ addressLine: 'Calle 9 #1' });
      expect((await admin.setStatus(ADMIN, p.hub.id, 'CLOSE', 'Fin')).hub).toMatchObject({ status: 'CLOSED' });
      expect((await admin.application(p.hub.applicationId)).events.filter((e: any) => e.action === 'EDIT')).toHaveLength(2);
      expect((await admin.overview()).delivery).toMatchObject({ ready: true, payoutsReady: false });
    });

    it('the person in charge keeps phone, hours and capacity up to date', async () => {
      const hub = await newHub();
      const r = await packages.updateOwnHub(hub.user, { phone: '809 555 0303', reference: 'Portón azul', hours: [{ day: 2, open: '09:00', close: '12:00' }], capacityPackages: 5 });
      expect(r.hub).toMatchObject({ phone: '+18095550303', reference: 'Portón azul', capacityPackages: 5, addressLine: 'Calle 5 #12', hours: [{ day: 2, open: '09:00', close: '12:00' }] });
      await expect(packages.updateOwnHub(hub.user, { phone: '809 555 0303', hours: [], capacityPackages: 5 })).rejects.toEqual(code('HUB_HOURS_REQUIRED'));
    });
  });

  it('e-mails carry the code only in the body, in the reader’s language', async () => {
    const p = await atHub();
    await pool.query(`update public.users set locale = 'pt' where id = $1`, [p.buyer.id]);
    await realMail.hubPackageBuyer(p.k.id, 'READY');
    const [m] = sent;
    expect(m).toMatchObject({ template: 'ORDER_HUB_READY', userId: p.buyer.id });
    expect(m.message.html).toContain(p.k.pickup_code);
    expect(m.message.text).toContain(p.k.pickup_code);
    expect(m.message.subject).toContain('Seu pacote está pronto');
    expect(m.message.subject + JSON.stringify(m.message.notice)).not.toContain(p.k.pickup_code);
    await packages.act(ADMIN, p.k.id, 'SEND_BACK', { note: 'No vino' });
    const back = await pkg(p.so);
    await realMail.hubPackageBuyer(p.k.id, 'EXPIRED');
    await realMail.hubPackageSeller(p.k.id, 'EXPIRED');
    expect(JSON.stringify(sent[1])).not.toContain(back.return_code);
    expect(sent[2].message.html).toContain(back.return_code);
    expect(sent[2].userId).toBe(p.store.owner.id);
    // A code that no longer exists is never announced.
    await realMail.hubPackageBuyer(p.k.id, 'READY');
    expect(sent).toHaveLength(3);
  });
});
