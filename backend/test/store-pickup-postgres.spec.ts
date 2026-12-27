// Real PostgreSQL: a store-pickup order from «ready» to collected, given more time, or cancelled and refunded because
// nobody came. Migration 20261226200000 runs over the real cancellation functions; the payment provider is a double.
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI).
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/audit', () => ({ recordAudit: jest.fn(async () => undefined) }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { CancellationsService } from '../src/orders/cancellations.service';
import { OrdersService } from '../src/orders/orders.service';
import { DEFAULT_STORE_PICKUP } from '../src/shipping/store-pickup';
import { ShippingSettlementService } from '../src/shipping/shipping-settlement.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_spk${process.pid}`);
const file = (path: string) => withRoles(readFileSync(resolve(__dirname, path), 'utf8'));
const migration = (name: string) => file(`../../supabase/migrations/${name}.sql`);
const PICKUP = migration('20261226200000_nexovax_store_pickup_base');

withPostgres('store pickup with a deadline in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let orders: OrdersService;
  let cancellations: CancellationsService;
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const POLICY = randomUUID();
  const mails: string[] = [];
  const refunds: string[] = [];
  const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
  const code = (c: string) => expect.objectContaining({ code: c });

  /** A paid order (40 + 2 tax + fee) that the store left ready to collect `daysLeft` days before its deadline. */
  async function ready(o: { daysLeft?: number | null; fee?: number; carrier?: string } = {}) {
    const [buyer, owner, seller, order, so, item, variant, location, sh, tr, f] = Array.from({ length: 11 }, () => randomUUID());
    const fee = o.fee ?? 0;
    for (const id of [buyer, owner]) await pool.query(`insert into public.users (id, email) values ($1, $2)`, [id, `${id}@example.com`]);
    await pool.query(`insert into public.sellers (id, owner_user_id, slug) values ($1,$2,$3)`, [seller, owner, seller.slice(0, 8)]);
    await pool.query(`insert into public.orders (id, customer_id, lifecycle_status) values ($1,$2,'PROCESSING')`, [order, buyer]);
    const pay = await one(`insert into public.payments (order_id, customer_id, environment, provider_code) values ($1,$2,'LIVE','STRIPE') returning id`, [order, buyer]);
    await pool.query(`insert into public.payment_charges (payment_id, external_charge_id) values ($1,'ch_1')`, [pay.id]);
    await pool.query(`insert into public.seller_orders (id, order_id, seller_id, lifecycle_status, fulfillment_status) values ($1,$2,$3,'PROCESSING','SHIPPED')`, [so, order, seller]);
    await pool.query(`insert into public.order_items (id, order_id, seller_order_id, seller_id, variant_id, quantity) values ($1,$2,$3,$4,$5,1)`, [item, order, so, seller, variant]);
    await pool.query(`insert into public.inventory_items (seller_id, variant_id, location_id, on_hand) values ($1,$2,$3,5)`, [seller, variant, location]);
    const g = await one(`insert into public.order_shipping_groups (seller_order_id, service_token, carrier_code, customer_shipping_amount, inventory_location_id) values ($1,'PICKUP','PICKUP',$2,$3) returning id`, [so, fee, location]);
    await pool.query(`insert into public.order_shipping_group_items values ($1,$2)`, [item, g.id]);
    await pool.query(`insert into public.fulfillments (id, seller_order_id, order_shipping_group_id) values ($1,$2,$3)`, [f, so, g.id]);
    await pool.query(
      `insert into public.shipments (id, order_id, seller_order_id, seller_id, order_shipping_group_id, fulfillment_id, actual_carrier_code, status, shipped_at, quantities_shipped_applied_at, pickup_code, pickup_deadline)
       values ($1,$2,$3,$4,$5,$6,$7,'SHIPPED',now() - interval '9 days',now(),'482193',now() + make_interval(hours => $8::int * 24 + 1))`,
      [sh, order, so, seller, g.id, f, o.carrier ?? 'PICKUP', o.daysLeft === undefined ? -1 : o.daysLeft]);
    await pool.query(`insert into public.shipment_trackings (id, shipment_id, current_status) values ($1,$2,'IN_TRANSIT')`, [tr, sh]);
    await pool.query(`insert into public.seller_order_financial_snapshots values ($1,'USD',2,$2,0,$3)`, [so, fee, 42 + fee]);
    await pool.query(`insert into public.order_item_financial_snapshots values ($1,1,'USD',40,0,2,32.8,7.2)`, [item]);
    const b = await one(`insert into public.ledger_batches (batch_type, currency_code, order_id, seller_order_id) values ('PAYMENT_CAPTURE','USD',$1,$2) returning id`, [order, so]);
    for (const [acc, side, amount, s] of [['PAYMENT_CLEARING', 'DEBIT', 42 + fee], ['SELLER_PENDING', 'CREDIT', 32.8, seller], ['PLATFORM_COMMISSION_REVENUE', 'CREDIT', 7.2], ['TAX_PAYABLE', 'CREDIT', 2], ['SHIPPING_COLLECTED', 'CREDIT', fee]] as const)
      if (amount > 0) await pool.query(`select public.add_ledger_entry($1, public.get_or_create_ledger_account($2,'USD',$3), $4, $5, $2, null, null, 'sale')`, [b.id, acc, s ?? null, side, amount]);
    await pool.query(`select public.post_ledger_batch($1)`, [b.id]);
    return { buyer: { id: buyer, roles: ['CUSTOMER'] } as any, owner: { id: owner, roles: ['SELLER'] } as any, seller, order, so, item, variant, sh };
  }
  type Sale = Awaited<ReturnType<typeof ready>>;
  const store = (s: Sale) => ({ kind: 'seller' as const, sellerId: s.seller, userId: s.owner.id });
  const state = async (s: Sale) => one(
    `select sh.status as shipment, so.lifecycle_status as order, (select on_hand::int from public.inventory_items where variant_id = $3) as stock,
            (select status from public.nx_order_cancellations where seller_order_id = so.id order by created_at desc limit 1) as cancellation,
            (select count(*)::int from public.shipping_label_settlements where shipment_id = sh.id) as settled
       from public.shipments sh join public.seller_orders so on so.id = sh.seller_order_id where sh.id = $1 and so.id = $2`, [s.sh, s.so, s.variant]);

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 20 });
    pool.on('error', () => undefined);
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    for (const f of ['pickup', 'hub-packages', 'stock', 'hub-money']) await pool.query(file(`fixtures/${f}-postgres.sql`));
    await pool.query(`drop table public.nx_order_cancellations; alter table public.orders add payment_status text not null default 'PAID'`);
    for (const m of ['20261115090000_nexovax_order_cancellations', '20261115101000_nexovax_cancellation_referrals', '20261204120000_nexovax_shipment_pickup', '20261205010000_nexovax_store_pickup_code']) await pool.query(migration(m));
    await pool.query(`insert into public.currencies values ('USD', 2)`);
    await pool.query(`insert into public.business_rule_versions values ($1, now() - interval '1 day')`, [POLICY]);
    await pool.query(`insert into public.return_policy_rule_definitions values ($1)`, [POLICY]);
    await pool.query(`insert into public.payout_policy_definitions (rule_version_id, release_trigger_code, hold_period_seconds) values ($1,'DELIVERED',0)`, [randomUUID()]);
    const role = randomUUID();
    await pool.query(`insert into public.roles values ($1, 'ADMIN')`, [role]);
    await pool.query(`insert into public.users (id, email) values ($1, 'admin@example.com')`, [ADMIN.id]);
    await pool.query(`insert into public.user_roles values ($1, $2, null)`, [ADMIN.id, role]);
    await expect(pool.query(PICKUP)).rejects.toThrow('Run 20261224070000');
    for (const m of ['20261224030000_nexovax_hub_applications', '20261224050000_nexovax_hub_packages', '20261224070000_nexovax_hub_money']) await pool.query(migration(m));

    // A refund function that is not the known one stops everything, and nothing is left half done.
    const def = (await one(`select pg_get_functiondef('public.nx_create_cancellation_refund(uuid, uuid, uuid, uuid, text, uuid)'::regprocedure) as d`)).d as string;
    await pool.query(def.replace('oi.shipped_quantity > 0) and', 'oi.shipped_quantity >= 1) and'));
    await expect(pool.query(PICKUP)).rejects.toThrow('FUNCTION_CHANGED');
    expect((await one(`select to_regprocedure('public.nx_uncollected_pickup(uuid)') as f, (select count(*)::int from information_schema.columns where table_name = 'shipments' and column_name = 'pickup_deadline') as n`))).toEqual({ f: null, n: 0 });
    await pool.query(def);
    await pool.query(PICKUP);
    await pool.query(PICKUP); // safe to run again

    const db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const mail: any = {
      fire: (f: () => unknown) => void f(), shipmentDelivered: () => mails.push('DELIVERED'), orderCancellationEvent: (_: string, e: string) => mails.push(`CANCEL_${e}`),
      storePickupBuyer: (_: string, e: string) => mails.push(`BUYER_${e}`), storePickupExpiredSeller: () => mails.push('SELLER_EXPIRED'),
    };
    const settings: any = { get: async (k: string) => (k === 'shipping.pickup' ? { ...DEFAULT_STORE_PICKUP, maxExtensions: 1 } : { payoutHoldDays: 0 }) };
    const stripe: any = { environment: 'LIVE', refund: async (r: any) => { refunds.push(r.amount); return { id: `re_${randomUUID()}`, status: 'succeeded' }; } };
    cancellations = new CancellationsService(db, mail, stripe, { environment: 'LIVE' } as any, { resolve: async () => ({ versionId: POLICY }) } as any, { fireRefunds() {} } as any);
    orders = new OrdersService(db, mail, null!, new ShippingSettlementService(db), cancellations, settings);
    for (const s of [orders, cancellations] as any[]) s.logger = { warn() {}, log() {}, error() {} };
  });
  beforeEach(async () => {
    mails.length = refunds.length = 0;
    await pool.query(`update public.shipments set status = 'CANCELLED' where status = 'SHIPPED'`);
  });
  afterAll(async () => {
    try {
      await pool?.query(withRoles('drop owned by anon, authenticated, nexovax_api_runtime; drop role anon, authenticated, nexovax_api_runtime')).catch(() => undefined);
      await pool?.end();
    } finally { await pg?.stop(); }
  });

  it('the store cancels an order nobody collected only after the deadline; the stock returns and the admin refunds all of it', async () => {
    const early = await ready({ daysLeft: 3 });
    await expect(cancellations.sellerCancel(early.owner, early.seller, early.so, { reasonCode: 'NOT_COLLECTED' })).rejects.toEqual(code('PICKUP_DEADLINE_PENDING'));
    const s = await ready({ fee: 3 });
    await expect(cancellations.sellerCancel(s.owner, early.seller, s.so, { reasonCode: 'NOT_COLLECTED' })).rejects.toEqual(code('NOT_FOUND'));
    const c = await cancellations.sellerCancel(s.owner, s.seller, s.so, { reasonCode: 'NOT_COLLECTED' });
    expect(c).toMatchObject({ status: 'APPROVED', reasonCode: 'NOT_COLLECTED' });
    expect(await state(s)).toMatchObject({ shipment: 'RETURNED', stock: 6, cancellation: 'APPROVED', settled: 0 });
    expect(refunds).toEqual([]); // the money waits for an administrator
    await expect(orders.confirmPickup(store(s), s.sh, '482193')).rejects.toEqual(code('SHIPMENT_CLOSED'));
    await expect(orders.extendPickup(store(s), s.sh)).rejects.toEqual(code('SHIPMENT_CLOSED'));
    await expect(orders.updateTracking({ kind: 'customer', userId: s.buyer.id }, s.sh, 'DELIVERED')).rejects.toEqual(code('SHIPMENT_CLOSED'));
    expect(await cancellations.refund(ADMIN, c.id)).toMatchObject({ status: 'REFUNDED' });
    await cancellations.refund(ADMIN, c.id); // twice pays once
    expect(refunds.map(Number)).toEqual([45]);
    expect(await state(s)).toMatchObject({ order: 'CANCELLED', stock: 6, cancellation: 'REFUNDED' });
    const pending = await one(`select coalesce(sum(public.ledger_account_posted_balance(id)),0)::float as b from public.ledger_accounts where owner_seller_id = $1`, [s.seller]);
    expect(pending.b).toBe(0);
  });

  it('the buyer asks to cancel and the store decides; collecting the order withdraws the request', async () => {
    const s = await ready({ daysLeft: 4 });
    const c = await cancellations.request(s.buyer, s.order, { sellerOrderId: s.so, reasonCode: 'CHANGED_MIND' });
    expect(c.status).toBe('REQUESTED');
    expect(await state(s)).toMatchObject({ shipment: 'SHIPPED', stock: 5 });
    await cancellations.approve(s.owner, c.id, { sellerId: s.seller });
    expect(await state(s)).toMatchObject({ shipment: 'RETURNED', stock: 6, cancellation: 'APPROVED' });

    const t = await ready({ daysLeft: 4, fee: 3 });
    const r = await cancellations.request(t.buyer, t.order, { sellerOrderId: t.so, reasonCode: 'CHANGED_MIND' });
    expect((await one(`select count(*)::int as n from public.shipping_label_settlements where shipment_id = $1`, [t.sh])).n).toBe(0);
    await orders.confirmPickup(store(t), t.sh, '482193');
    expect(await state(t)).toMatchObject({ shipment: 'DELIVERED', stock: 5, cancellation: 'WITHDRAWN', settled: 1 }); // the pickup price is the store's now
    await expect(cancellations.approve(t.owner, r.id, { sellerId: t.seller })).rejects.toBeTruthy();
    await expect(cancellations.staffCancel(ADMIN, t.so, { reasonCode: 'NOT_COLLECTED' })).rejects.toEqual(code('NOT_STORE_PICKUP'));
    expect(refunds).toEqual([]);
  });

  it('an order that travels with a carrier still cannot be cancelled once it left', async () => {
    const s = await ready({ carrier: 'UPS' });
    await expect(cancellations.sellerCancel(s.owner, s.seller, s.so, { reasonCode: 'CUSTOMER_REQUEST' })).rejects.toEqual(code('ORDER_NOT_CANCELLABLE'));
    await expect(cancellations.staffCancel(ADMIN, s.so, { reasonCode: 'NOT_COLLECTED' })).rejects.toEqual(code('NOT_STORE_PICKUP'));
    expect(await state(s)).toMatchObject({ shipment: 'SHIPPED', stock: 5, cancellation: null });
  });

  it('collecting and cancelling at the same moment: only one of them happens, without deadlocks', async () => {
    const won = { collected: 0, cancelled: 0 };
    for (let i = 0; i < 12; i++) {
      const s = await ready();
      const calls = [
        () => orders.confirmPickup(store(s), s.sh, '482193'),
        () => cancellations.sellerCancel(s.owner, s.seller, s.so, { reasonCode: 'NOT_COLLECTED' }),
        () => orders.updateTracking({ kind: 'customer', userId: s.buyer.id }, s.sh, 'DELIVERED'),
      ];
      const rs = await Promise.allSettled((i % 2 ? calls.reverse() : calls).map((f) => f()));
      for (const r of rs) if (r.status === 'rejected') expect(['SHIPMENT_CLOSED', 'ORDER_NOT_CANCELLABLE', 'NOT_STORE_PICKUP']).toContain((r.reason as any).code);
      const now = await state(s);
      if (now.shipment === 'DELIVERED') { won.collected++; expect(now).toMatchObject({ stock: 5, cancellation: null }); }
      else { won.cancelled++; expect(now).toMatchObject({ shipment: 'RETURNED', stock: 6, cancellation: 'APPROVED' }); }
    }
    expect(won.collected + won.cancelled).toBe(12);
  });

  it('reminds once, tells both sides once when time is over, and extra time starts it again', async () => {
    const old = await ready({ daysLeft: null as any });
    await pool.query(`update public.shipments set pickup_deadline = null where id = $1`, [old.sh]);
    expect(await orders.pickupReminders()).toBe(0);
    const left = await one(`select round(extract(epoch from pickup_deadline - now()) / 86400)::int as d from public.shipments where id = $1`, [old.sh]);
    expect(left.d).toBe(DEFAULT_STORE_PICKUP.collectDays); // orders from before the deadlines start counting now

    const soon = await ready({ daysLeft: 1 });
    expect([await orders.pickupReminders(), await orders.pickupReminders()]).toEqual([1, 0]);
    expect(mails).toEqual(['BUYER_REMINDER']);
    mails.length = 0;
    await pool.query(`update public.shipments set pickup_deadline = now() - interval '1 minute' where id = $1`, [soon.sh]);
    expect([await orders.pickupReminders(), await orders.pickupReminders()]).toEqual([1, 0]);
    expect(mails).toEqual(['BUYER_EXPIRED', 'SELLER_EXPIRED']);
    mails.length = 0;

    const r = await orders.extendPickup(store(soon), soon.sh);
    expect(Math.round((new Date(r.pickupDeadline).getTime() - Date.now()) / 86_400_000)).toBe(DEFAULT_STORE_PICKUP.extendDays);
    await expect(orders.extendPickup(store(soon), soon.sh)).rejects.toEqual(code('PICKUP_EXTENSIONS_USED'));
    await expect(orders.extendPickup({ kind: 'seller', sellerId: old.seller, userId: old.owner.id }, soon.sh)).rejects.toEqual(code('NOT_FOUND'));
    await expect(orders.extendPickup({ kind: 'customer', userId: soon.buyer.id }, soon.sh)).rejects.toEqual(code('FORBIDDEN'));
    await orders.extendPickup({ kind: 'admin', userId: ADMIN.id }, soon.sh); // support can always give more
    expect(await orders.pickupReminders()).toBe(0);
    await pool.query(`update public.shipments set pickup_deadline = now() - interval '1 minute' where id = $1`, [soon.sh]);
    await cancellations.request(soon.buyer, soon.order, { sellerOrderId: soon.so, reasonCode: 'CHANGED_MIND' });
    expect(await orders.pickupReminders()).toBe(0); // being cancelled: no more notices
  });
});
