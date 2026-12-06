// PICKUP_TEST_POSTGRES=1 enables this suite. It starts a disposable PostgreSQL 17 container, loads
// test/fixtures/pickup-postgres.sql (production functions for tracking and fund release) plus the two
// store-pickup migrations, and drives OrdersService through separate pool connections, so the row
// locks, counters and unique keys are PostgreSQL's own, not a mock's.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { OrdersService } from '../src/orders/orders.service';

const withPostgres = process.env.PICKUP_TEST_POSTGRES === '1' ? describe : describe.skip;
const sql = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');

withPostgres('store pickup in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let container: string;
  let admin: Pool;
  let runtime: Pool;
  let orders: OrdersService;
  const delivered: string[] = [];
  const HOLD_DAYS = 2;

  /** One seller order with one shipment and its tracking; returns their ids. */
  async function sellerOrder(o: { orderId: string; sellerId: string; pickup?: boolean; deliveredDaysAgo?: number; pending?: number }) {
    const so = randomUUID(), sh = randomUUID(), tr = randomUUID();
    const done = o.deliveredDaysAgo !== undefined;
    await admin.query(`insert into public.seller_orders (id, order_id, seller_id, fulfillment_status) values ($1,$2,$3,$4)`,
      [so, o.orderId, o.sellerId, done ? 'DELIVERED' : 'SHIPPED']);
    await admin.query(`insert into public.order_items (order_id, seller_order_id, delivered_quantity) values ($1,$2,$3)`, [o.orderId, so, done ? 1 : 0]);
    const at = done ? `now() - make_interval(days => ${o.deliveredDaysAgo})` : 'null';
    await admin.query(
      `insert into public.shipments (id, order_id, seller_order_id, seller_id, status, shipped_at, delivered_at, actual_carrier_code, quantities_delivered_applied_at)
       values ($1,$2,$3,$4,$5, now() - interval '5 days', ${at}, $6, ${at})`,
      [sh, o.orderId, so, o.sellerId, done ? 'DELIVERED' : 'IN_TRANSIT', o.pickup ? 'PICKUP' : 'UPS'],
    );
    await admin.query(`insert into public.shipment_trackings (id, shipment_id, current_status, last_event_at) values ($1,$2,$3, now() - interval '5 days')`,
      [tr, sh, done ? 'DELIVERED' : 'IN_TRANSIT']);
    if (o.pending) {
      const b = await admin.query(`insert into public.ledger_batches (idempotency_key, seller_order_id, order_id, status) values ($1,$2,$3,'POSTED') returning id`,
        [`sale:${so}`, so, o.orderId]);
      const acct = await admin.query(`select public.get_or_create_ledger_account('SELLER_PENDING','USD',$1) as id`, [o.sellerId]);
      await admin.query(`insert into public.ledger_entries (batch_id, account_id, side, amount) values ($1,$2,'CREDIT',$3)`, [b.rows[0].id, acct.rows[0].id, o.pending]);
    }
    return { so, sh, tr };
  }

  async function order(customerId: string) {
    const id = randomUUID();
    await admin.query(`insert into public.orders (id, customer_id) values ($1,$2)`, [id, customerId]);
    return id;
  }

  async function user() {
    const id = randomUUID();
    await admin.query(`insert into public.users values ($1)`, [id]);
    return id;
  }

  async function store(owner: string) {
    const id = randomUUID();
    await admin.query(`insert into public.sellers (id, owner_user_id) values ($1,$2)`, [id, owner]);
    return id;
  }

  const pending = async (so: string) => Number((await admin.query(`select public.seller_order_pending_ledger_balance($1) as v`, [so])).rows[0].v);
  const releases = async (so: string) =>
    Number((await admin.query(`select count(*) as n from public.ledger_batches where seller_order_id = $1 and batch_type = 'SELLER_FUNDS_RELEASE_AVAILABLE'`, [so])).rows[0].n);
  const code = async (sh: string) => (await admin.query(`select pickup_code from public.shipments where id = $1`, [sh])).rows[0].pickup_code as string;
  const reasons = (rs: PromiseSettledResult<unknown>[]) => rs.map((r) => (r.status === 'fulfilled' ? 'OK' : (r.reason as any)?.code ?? String((r.reason as any)?.message)));

  beforeAll(async () => {
    const password = randomUUID();
    container = execFileSync('docker', ['run', '--rm', '-d', '-e', `POSTGRES_PASSWORD=${password}`, '-p', '127.0.0.1::5432', 'postgres:17-alpine'], { encoding: 'utf8' }).trim();
    const port = Number(execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop());
    admin = new Pool({ host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' });
    for (let attempt = 0; ; attempt++) {
      try { await admin.query('select 1'); break; } catch (err) {
        if (attempt >= 100) throw err;
        await delay(150);
      }
    }
    await admin.query(sql('fixtures/pickup-postgres.sql'));
    await admin.query(sql('../../supabase/migrations/20261204120000_nexovax_shipment_pickup.sql'));
    await admin.query(sql('../../supabase/migrations/20261205010000_nexovax_store_pickup_code.sql'));
    await admin.query(`insert into public.currencies values ('USD', 2)`);
    await admin.query(`insert into public.payout_policy_definitions (rule_version_id, release_trigger_code, hold_period_seconds) values ($1,'DELIVERED',0)`, [randomUUID()]);
    runtime = new Pool({ host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres', max: 20 });
    const db = Object.assign(Object.create(DbService.prototype), { pool: runtime, logger: { error() {}, warn() {} } }) as DbService;
    const mail = { fire: (job: () => unknown) => job(), shipmentDelivered: async (id: string) => { delivered.push(id); } };
    const settings = { get: async () => ({ payoutHoldDays: HOLD_DAYS }) };
    orders = new OrdersService(db, mail as any, null!, null!, null!, settings as any);
    (orders as any).logger = { warn() {}, log() {}, error() {} };
  });

  afterAll(async () => {
    try { await Promise.all([runtime?.end(), admin?.end()]); } finally {
      if (container) execFileSync('docker', ['rm', '-f', container]);
    }
  });

  it('P1: parallel wrong codes never get past the limit of 5', async () => {
    const owner = await user(), buyer = await user(), seller = await store(owner);
    const { sh } = await sellerOrder({ orderId: await order(buyer), sellerId: seller, pickup: true });
    await admin.query(`update public.shipments set pickup_code = '111111', pickup_code_attempts = 4 where id = $1`, [sh]);
    const scope = { kind: 'seller' as const, sellerId: seller, userId: owner };
    const rs = await Promise.allSettled(Array.from({ length: 10 }, () => orders.confirmPickup(scope, sh, '222222')));
    const out = reasons(rs);
    expect(out.filter((r) => r === 'PICKUP_CODE_INVALID')).toHaveLength(1);
    expect(out.filter((r) => r === 'PICKUP_CODE_LOCKED')).toHaveLength(9);
    expect((await admin.query(`select pickup_code_attempts as n from public.shipments where id = $1`, [sh])).rows[0].n).toBe(5);
    // Locked even with the right code; the shipment stays open.
    await expect(orders.confirmPickup(scope, sh, '111111')).rejects.toMatchObject({ code: 'PICKUP_CODE_LOCKED' });
    expect((await admin.query(`select status from public.shipments where id = $1`, [sh])).rows[0].status).toBe('IN_TRANSIT');
  });

  it('P2: seller, staff and buyer confirming at once deliver exactly once, without deadlocks', async () => {
    for (let round = 0; round < 10; round++) {
      const owner = await user(), buyer = await user(), staff = await user(), seller = await store(owner);
      const { sh, so } = await sellerOrder({ orderId: await order(buyer), sellerId: seller, pickup: true });
      const right = await code(sh);
      delivered.length = 0;
      const calls = [
        () => orders.confirmPickup({ kind: 'seller', sellerId: seller, userId: owner }, sh, right),
        () => orders.confirmPickup({ kind: 'seller', sellerId: seller, userId: owner }, sh, right),
        () => orders.confirmPickup({ kind: 'admin', userId: staff }, sh),
        () => orders.updateTracking({ kind: 'customer', userId: buyer }, sh, 'DELIVERED'),
        () => orders.updateTracking({ kind: 'customer', userId: buyer }, sh, 'DELIVERED'),
      ];
      const rs = await Promise.allSettled((round % 2 ? calls.reverse() : calls).map((f) => f()));
      expect(reasons(rs)).toEqual(['OK', 'OK', 'OK', 'OK', 'OK']);
      const ev = await admin.query(
        `select (select count(*) from public.tracking_events te join public.shipment_trackings st on st.id = te.tracking_id
                  where st.shipment_id = $1 and te.normalized_status = 'DELIVERED')::int as events,
                (select count(*) from public.outbox_events where aggregate_id = $1 and event_type = 'ShipmentDelivered')::int as outbox,
                (select status from public.shipments where id = $1) as status,
                (select fulfillment_status from public.seller_orders where id = $2) as so_status`,
        [sh, so],
      );
      expect(ev.rows[0]).toEqual({ events: 1, outbox: 1, status: 'DELIVERED', so_status: 'DELIVERED' });
      expect(delivered).toEqual([sh]);
    }
  });

  it('P3: a pickup in a multi-store order never moves another store\'s money, and releases happen once', async () => {
    const buyer = await user();
    const [ownerA, ownerB, ownerC] = [await user(), await user(), await user()];
    const [a, b, c] = [await store(ownerA), await store(ownerB), await store(ownerC)];
    const orderId = await order(buyer);
    const A = await sellerOrder({ orderId, sellerId: a, pickup: true, pending: 100 });
    const B = await sellerOrder({ orderId, sellerId: b, deliveredDaysAgo: HOLD_DAYS + 1, pending: 50 });
    const B2 = await sellerOrder({ orderId: await order(buyer), sellerId: b, deliveredDaysAgo: 0, pending: 20 });
    const C = await sellerOrder({ orderId: await order(buyer), sellerId: c, deliveredDaysAgo: HOLD_DAYS + 1, pending: 30 });

    await orders.confirmPickup({ kind: 'seller', sellerId: a, userId: ownerA }, A.sh, await code(A.sh));
    // A just got delivered: still inside the dispute window. B (same order, due) is released once; nothing else moves.
    expect(await pending(A.so)).toBe(100);
    expect(await releases(A.so)).toBe(0);
    expect(await pending(B.so)).toBe(0);
    expect(await releases(B.so)).toBe(1);
    expect(await pending(B2.so)).toBe(20);
    expect(await pending(C.so)).toBe(30);

    // Retried pickups and the background job racing each other: still one release per seller order.
    const rs = await Promise.allSettled([
      orders.confirmPickup({ kind: 'seller', sellerId: a, userId: ownerA }, A.sh, await code(A.sh)),
      orders.confirmPickup({ kind: 'admin' }, A.sh),
      orders.retryPendingReleases(),
      orders.retryPendingReleases(),
      orders.retryPendingReleases(c),
    ]);
    expect(reasons(rs)).toEqual(['OK', 'OK', 'OK', 'OK', 'OK']);
    for (const so of [B.so, C.so]) expect(await releases(so)).toBe(1);
    expect(await releases(A.so)).toBe(0);
    expect(await releases(B2.so)).toBe(0);
    expect(await pending(C.so)).toBe(0);
    const avail = await admin.query(
      `select la.owner_seller_id as seller, sum(case le.side when 'CREDIT' then le.amount else -le.amount end)::float as v
         from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id
        where la.definition_code = 'SELLER_AVAILABLE' group by 1`,
    );
    const bySeller = Object.fromEntries(avail.rows.map((r) => [r.seller, r.v]));
    expect(bySeller[a]).toBeUndefined();
    expect(bySeller[b]).toBe(50);
    expect(bySeller[c]).toBe(30);
  });

  it('P4: a store cannot confirm the pickup of an order it placed itself; support can', async () => {
    const owner = await user(), member = await user(), staff = await user(), seller = await store(owner);
    await admin.query(`insert into public.seller_members (seller_id, user_id) values ($1,$2)`, [seller, member]);
    for (const buyer of [owner, member]) {
      const { sh } = await sellerOrder({ orderId: await order(buyer), sellerId: seller, pickup: true });
      await expect(orders.confirmPickup({ kind: 'seller', sellerId: seller, userId: owner }, sh, await code(sh)))
        .rejects.toMatchObject({ code: 'PICKUP_SELF_ORDER' });
      await expect(orders.updateTracking({ kind: 'customer', userId: buyer }, sh, 'DELIVERED')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const row = (await admin.query(`select pickup_code_attempts, picked_up_at from public.shipments where id = $1`, [sh])).rows[0];
      expect(row).toEqual({ pickup_code_attempts: 0, picked_up_at: null });
      await orders.confirmPickup({ kind: 'admin', userId: staff }, sh);
      expect((await admin.query(`select picked_up_by_user_id as u, status from public.shipments where id = $1`, [sh])).rows[0]).toEqual({ u: staff, status: 'DELIVERED' });
    }
  });
});
