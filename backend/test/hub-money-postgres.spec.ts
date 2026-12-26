// Real PostgreSQL: the money of the Hubs (pickup points), with migration 20261224070000 applied over the real
// cancellation and fund-release functions. The ledger of the fixture checks batches and owners like production.
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI). The payment provider is a double.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/audit', () => ({ recordAudit: jest.fn(async () => undefined) }));

import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../src/db/db.service';
import { config } from '../src/config';
import { DEFAULT_HUB_DELIVERY } from '../src/hubs/hub-delivery';
import { HubDeliveryService } from '../src/hubs/hub-delivery.service';
import { DEFAULT_HUB_MONEY, HubMoneySettings } from '../src/hubs/hub-money';
import { HubMoneyService } from '../src/hubs/hub-money.service';
import { HubPackagesService } from '../src/hubs/hub-packages.service';
import { HubPilotService } from '../src/hubs/hub-pilot.service';
import { DEFAULT_HUB_PROGRAM } from '../src/hubs/hub-program';
import { HubsService } from '../src/hubs/hubs.service';
import { MailService } from '../src/mail/mail.service';
import { CancellationsService } from '../src/orders/cancellations.service';
import { AffiliatesService } from '../src/promotions/affiliates.service';
import { SellerBalanceService } from '../src/seller/seller-balance.service';
import { ShippingSettlementService } from '../src/shipping/shipping-settlement.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_hmn${process.pid}`);
const file = (path: string) => withRoles(readFileSync(resolve(__dirname, path), 'utf8'));
const migration = (name: string) => file(`../../supabase/migrations/${name}.sql`);
const MONEY = migration('20261224070000_nexovax_hub_money');

withPostgres('Hub money in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  let hubs: HubsService;
  let delivery: HubDeliveryService;
  let money: HubMoneyService;
  let packages: HubPackagesService;
  let affiliates: AffiliatesService;
  let cfg: HubMoneySettings;
  const environment = config.paymentEnvironment;
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const POLICY = randomUUID();
  const notices: { userId: string; type: string; body: string }[] = [];
  const mails: any[] = [];
  const refunds: { amount: string }[] = [];
  let providerDown = false;
  const settings: any = {
    get: async (k: string) => ({
      'hubs.money': cfg, 'hubs.delivery': { ...DEFAULT_HUB_DELIVERY, countries: ['DO'] }, 'hubs.program': DEFAULT_HUB_PROGRAM, 'security.controls': { payoutHoldDays: 0, identityDocRetentionDays: 30 },
      'finance.seller_balance': { autoRecoverDebt: true, notifySellerOnAdjustment: true },
    } as any)[k],
    currency: async () => 'USD',
  };
  const jobs: Promise<unknown>[] = [];
  const mail: any = { fire: (f: () => Promise<unknown>) => void jobs.push(f()), orderCancellationEvent: async (_id: string, e: string) => mails.push(e), sellerBalanceAdjusted: async () => mails.push('STORE_CREDIT') };
  const stripe: any = {
    environment: 'LIVE',
    refund: async (r: any) => {
      if (providerDown) throw new Error('provider down');
      refunds.push({ amount: r.amount });
      return { id: `re_${randomUUID()}`, status: 'succeeded' };
    },
  };
  const settle = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
  const code = (c: string) => expect.objectContaining({ code: c });
  const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
  const balance = async (account: string, owner: { seller?: string; hub?: string } = {}) =>
    Number((await one(
      `select coalesce(sum(public.ledger_account_posted_balance(id)), 0)::text as b from public.ledger_accounts where definition_code = $1 and owner_seller_id is not distinct from $2 and external_owner_reference is not distinct from $3`,
      [account, owner.seller ?? null, owner.hub ? `HUB:${owner.hub}` : null])).b);

  async function newUser() {
    const id = randomUUID();
    await pool.query(`insert into public.users (id, email) values ($1, $2)`, [id, `${id}@example.com`]);
    return { id, roles: ['CUSTOMER'] } as any;
  }
  async function newHub(over: { status?: string; payout?: boolean } = {}) {
    const user = await newUser();
    const app = await one(
      `insert into public.nx_hub_applications (user_id, country_code, point_name, contact_name, phone, region, city, sector, address_line, hours, capacity_packages, status, reviewed_by, reviewed_at)
       values ($1,'DO','Colmado Ana','Ana Pérez','+18095550101','Santiago','Santiago','Los Jardines','Calle 5 #12','[{"day":1,"open":"08:00","close":"18:00"}]',30,'APPROVED',$2,now()) returning id`, [user.id, ADMIN.id]);
    const h = await one(
      `insert into public.nx_hubs (application_id, user_id, country_code, name, contact_name, phone, region, city, sector, address_line, hours, capacity_packages, currency_code, max_package_value, max_held_value, approved_by, status)
       values ($1,$2,'DO','Colmado Ana','Ana Pérez','+18095550101','Santiago','Santiago','Los Jardines','Calle 5 #12','[{"day":1,"open":"08:00","close":"18:00"}]',30,'USD',100,500,$3,$4) returning id`,
      [app.id, user.id, ADMIN.id, over.status ?? 'ACTIVE']);
    if (over.payout !== false) await affiliates.setPayoutProfile(user, { method: 'BANK', bank: { holderName: 'Ana Pérez', bankName: 'Banco Uno', accountNumber: '9600123456', country: 'DO' } });
    return { id: h.id as string, user };
  }
  type Hub = Awaited<ReturnType<typeof newHub>>;

  /** A paid order (products 40 + tax 2 + fee) with its package in the given state and its entries in the ledger. */
  async function sale(o: { hub?: Hub; status?: string; fee?: number; value?: number; received?: boolean; expired?: boolean; damaged?: boolean; closed?: string; environment?: string; terms?: object; provider?: string } = {}) {
    const hub = o.hub ?? (await newHub()), buyer = await newUser(), owner = await newUser();
    const status = o.status ?? 'DELIVERED', fee = o.fee ?? 2, value = o.value ?? 40, seller = randomUUID(), order = randomUUID(), so = randomUUID(), item = randomUUID(), variant = randomUUID();
    const commission = Math.round(value * 18) / 100, tax = 2;
    await pool.query(`insert into public.sellers (id, owner_user_id, slug) values ($1,$2,$3)`, [seller, owner.id, seller.slice(0, 8)]);
    await pool.query(`insert into public.orders (id, customer_id, lifecycle_status) values ($1,$2,'PROCESSING')`, [order, buyer.id]);
    const pay = await one(`insert into public.payments (order_id, customer_id, environment, provider_code) values ($1,$2,$3,$4) returning id`, [order, buyer.id, o.environment ?? 'LIVE', o.provider ?? 'STRIPE']);
    await pool.query(`insert into public.payment_charges (payment_id, external_charge_id) values ($1,'ch_1')`, [pay.id]);
    await pool.query(`insert into public.seller_orders (id, order_id, seller_id, lifecycle_status) values ($1,$2,$3,'PROCESSING')`, [so, order, seller]);
    const done = status === 'DELIVERED';
    await pool.query(`insert into public.order_items (id, order_id, seller_order_id, seller_id, variant_id, quantity, delivered_quantity) values ($1,$2,$3,$4,$5,1,$6)`, [item, order, so, seller, variant, done ? 1 : 0]);
    await pool.query(`insert into public.inventory_items (seller_id, variant_id, location_id, on_hand) values ($1,$2,$3,5)`, [seller, variant, randomUUID()]);
    const g = await one(`insert into public.order_shipping_groups (seller_order_id, service_token, carrier_code, customer_shipping_amount) values ($1,'NX_HUB','HUB',$2) returning id`, [so, fee]);
    await pool.query(`insert into public.order_shipping_group_items values ($1,$2)`, [item, g.id]);
    const sh = await one(`insert into public.shipments (order_id, seller_order_id, seller_id, order_shipping_group_id, actual_carrier_code, status) values ($1,$2,$3,$4,'HUB',$5) returning id`, [order, so, seller, g.id, done ? 'DELIVERED' : 'EXCEPTION']);
    await pool.query(`insert into public.shipment_trackings (shipment_id) values ($1)`, [sh.id]);
    await pool.query(`insert into public.seller_order_financial_snapshots values ($1,'USD',$2,$3,0,$4)`, [so, tax, fee, value + tax + fee]);
    await pool.query(`insert into public.order_item_financial_snapshots values ($1,1,'USD',$2,0,$3,$4,$5)`, [item, value, tax, value - commission, commission]);
    const b = await one(`insert into public.ledger_batches (batch_type, currency_code, order_id, seller_order_id) values ('PAYMENT_CAPTURE','USD',$1,$2) returning id`, [order, so]);
    for (const [acc, side, amount, s] of [['PAYMENT_CLEARING', 'DEBIT', value + tax + fee], ['SELLER_PENDING', 'CREDIT', value - commission, seller], ['PLATFORM_COMMISSION_REVENUE', 'CREDIT', commission], ['TAX_PAYABLE', 'CREDIT', tax], ['SHIPPING_COLLECTED', 'CREDIT', fee]] as const)
      if (amount > 0) await pool.query(`select public.add_ledger_entry($1, public.get_or_create_ledger_account($2,'USD',$3), $4, $5, $2, null, null, 'sale')`, [b.id, acc, s ?? null, side, amount]);
    await pool.query(`select public.post_ledger_batch($1)`, [b.id]);
    const received = o.received ?? status !== 'LOST';
    const k = await one(
      `insert into public.nx_hub_packages (seller_order_id, order_id, seller_id, hub_id, status, box_code, size, currency_code, declared_value, fee, fee_terms, hub_snapshot, condition, sent_at, received_at, closed_at)
       values ($1,$2,$3,$4,$5,$6,'S','USD',$7,$8,$9::jsonb,'{"name":"Colmado Ana","city":"Santiago","countryCode":"DO"}',$10,now() - interval '3 days',$11,$12::timestamptz) returning id`,
      [so, order, seller, hub.id, status, Array.from({ length: 7 }, () => '23456789ABCDEFGHJKMNPQRTUVWXY'[randomInt(29)]).join(''), value, fee, JSON.stringify(o.terms ?? { hubShare: 80, keepIfNotCollected: true }), received ? (o.damaged ? 'DAMAGED' : 'OK') : null,
       received ? new Date(Date.now() - 2 * 86_400_000) : null, o.closed ?? new Date()]);
    if (o.expired) await delivery.event({ packageId: k.id, role: 'SYSTEM', action: 'EXPIRE' });
    return { hub, buyer, seller, order, so, item, variant, shipment: sh.id as string, id: k.id as string };
  }
  const DAYS_AGO = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  /** Fees of `n` packages whose wait is over. */
  async function earned(hub: Hub, amounts: number[]) {
    for (const fee of amounts) expect(await money.settle((await sale({ hub, fee, closed: DAYS_AGO(8) })).id)).toBe(true);
  }
  const pay = (hub: Hub, amount: number, reference = `TR-${randomUUID().slice(0, 8)}`) => money.act(ADMIN, hub.id, { action: 'PAY', amount, reference });
  const state = async (hub: Hub) => (await money.detail(hub.id)).balance;
  const ALL_BACK = { liable: 'HUB' as const, refundFee: true, restock: false };

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 20 });
    pool.on('error', () => undefined);
    (config as any).paymentEnvironment = 'LIVE';
    (config as any).dataEncryptionKey ||= randomBytes(32).toString('base64');
    cfg = DEFAULT_HUB_MONEY;
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    for (const f of ['pickup', 'hub-packages', 'stock', 'hub-money']) await pool.query(file(`fixtures/${f}-postgres.sql`));
    await pool.query(`drop table public.nx_order_cancellations`);
    await pool.query(migration('20261115090000_nexovax_order_cancellations'));
    await pool.query(migration('20261115101000_nexovax_cancellation_referrals'));
    await pool.query(`insert into public.currencies values ('USD', 2)`);
    await pool.query(`insert into public.business_rule_versions values ($1, now() - interval '1 day')`, [POLICY]);
    await pool.query(`insert into public.return_policy_rule_definitions values ($1)`, [POLICY]);
    await pool.query(`insert into public.payout_policy_definitions (rule_version_id, release_trigger_code, hold_period_seconds) values ($1,'DELIVERED',0)`, [randomUUID()]);
    const role = randomUUID();
    await pool.query(`insert into public.roles values ($1, 'ADMIN')`, [role]);
    await pool.query(`insert into public.users (id, email) values ($1, 'admin@example.com')`, [ADMIN.id]);
    await pool.query(`insert into public.user_roles values ($1, $2, null)`, [ADMIN.id, role]);
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const make = () => {
      const notifications: any = { notify: async (userId: string, n: any) => void notices.push({ userId, type: n.eventType, body: n.body }) };
      hubs = new HubsService(db, null!, settings, mail, notifications);
      delivery = new HubDeliveryService(db, settings, hubs);
      affiliates = new AffiliatesService(db, notifications, settings);
      const cancellations = new CancellationsService(db, mail, stripe, { environment: 'LIVE' } as any, { resolve: async () => ({ versionId: POLICY }) } as any, { fireRefunds() {} } as any);
      money = new HubMoneyService(db, settings, hubs, delivery, new ShippingSettlementService(db), cancellations, new SellerBalanceService(db, settings, mail), affiliates, mail);
      for (const s of [money, delivery] as any[]) s.logger = { warn() {}, log() {}, error() {} };
      packages = new HubPackagesService(db, hubs, delivery, null!, null!, mail, money);
    };
    make();
    await expect(pool.query(MONEY)).rejects.toThrow('Run 20261224050000');
    await pool.query(migration('20261224030000_nexovax_hub_applications'));
    await pool.query(migration('20261224050000_nexovax_hub_packages'));
    make();
    // Before this migration: no money, nothing breaks and no Hub can be offered.
    const waiting = await sale({ hub: await newHub() });
    expect([await delivery.moneyReady(), await money.settle(waiting.id), await money.tick(), await money.check(), await money.pending(waiting.hub.user.id), await money.ofPackage(waiting.id)]).toEqual([false, false, 0, [], false, null]);
    expect(await money.panel(waiting.hub.user)).toEqual({ ready: false });
    await expect(money.payables()).rejects.toEqual(code('HUBS_UNAVAILABLE'));
    expect((await packages.list('DONE')).packages).toHaveLength(1);

    // A function that is not the known one stops everything, and nothing is left half done.
    const def = (await one(`select pg_get_functiondef('public.evaluate_payout_eligibility(uuid, timestamptz)'::regprocedure) as d`)).d as string;
    await pool.query(def.replace('v_hold_until > p_as_of THEN', 'v_hold_until >= p_as_of THEN'));
    await expect(pool.query(MONEY)).rejects.toThrow('FUNCTION_CHANGED');
    expect((await one(`select to_regclass('public.nx_hub_earnings') as t, (select count(*)::int from public.ledger_account_definitions where code like 'HUB%') as n`))).toEqual({ t: null, n: 0 });
    await pool.query(def);
    await pool.query(MONEY);
    await pool.query(MONEY); // safe to run again
    make();
    expect(await delivery.moneyReady()).toBe(true);
  });
  beforeEach(() => {
    cfg = DEFAULT_HUB_MONEY;
    providerDown = false;
    for (const l of [notices, mails, refunds]) l.length = 0;
  });
  afterEach(async () => {
    await settle();
    // Whatever happened, the ledger and the tables say the same.
    expect(await money.check()).toEqual([]);
  });
  afterAll(async () => {
    (config as any).paymentEnvironment = environment;
    await pool?.end();
    await pg?.stop();
  });

  it('splits the fee of a delivered package once, 80/20, and waits 7 days without claims', async () => {
    const s = await sale({ fee: 2.33 });
    expect(await Promise.all([1, 2, 3].map(() => money.settle(s.id)))).toEqual(expect.arrayContaining([true, false, false]));
    expect(await one(`select fee::text, share_percent::text as share, hub_amount::text as hub, platform_amount::text as platform, round(extract(epoch from available_at - now()) / 86400)::int as days from public.nx_hub_earnings where package_id = $1`, [s.id]))
      .toEqual({ fee: '2.33', share: '80.00', hub: '1.86', platform: '0.47', days: 7 });
    expect(await balance('SHIPPING_PAYABLE', { hub: s.hub.id })).toBe(1.86);
    expect(await state(s.hub)).toMatchObject({ held: '1.86', blocked: '0.00', payable: '0.00', guarantee: '0.00', canPay: false });
    expect((await money.ofPackage(s.id))).toMatchObject({ share: { hub: '1.86', platform: '0.47', state: 'HELD', claim: null }, refund: null, form: null });

    // A claim made during the wait holds it, even after the 7 days; it is freed when the claim ends.
    await pool.query(`insert into public.support_tickets values ($1, 'OPEN', now())`, [s.order]);
    expect(await state(s.hub)).toMatchObject({ held: '0.00', blocked: '1.86' });
    await pool.query(`update public.nx_hub_earnings set available_at = now() - interval '1 minute' where package_id = $1`, [s.id]);
    expect(await state(s.hub)).toMatchObject({ blocked: '0.00', guarantee: '0.37', payable: '1.49' }); // the report came after the wait
    await pool.query(`update public.support_tickets set created_at = now() - interval '1 day' where order_id = $1`, [s.order]);
    expect(await state(s.hub)).toMatchObject({ blocked: '1.86', payable: '0.00' });
    await pool.query(`update public.support_tickets set status = 'RESOLVED' where order_id = $1`, [s.order]);
    expect(await state(s.hub)).toMatchObject({ blocked: '0.00', payable: '1.49' });
  });

  it('freezes the share with the purchase, skips free deliveries, and never pays orders made with test cards', async () => {
    cfg = { ...DEFAULT_HUB_MONEY, hubSharePercent: 50 };
    const agreed = await sale({ fee: 10 });
    const older = await sale({ fee: 10, terms: {} });
    await money.settle(agreed.id);
    await money.settle(older.id);
    expect([(await state(agreed.hub)).held, (await state(older.hub)).held]).toEqual(['8.00', '5.00']);
    const free = await sale({ fee: 0 });
    expect(await money.settle(free.id)).toBe(false);
    for (const status of ['SENT', 'LOST', 'RETURNED', 'CANCELLED']) expect(await money.settle((await sale({ status, received: false })).id)).toBe(false);
    const test = await sale({ environment: 'TEST', closed: DAYS_AGO(30) });
    await money.settle(test.id);
    expect(await state(test.hub)).toMatchObject({ payable: '0.00', guarantee: '0.00', held: '0.00' });
    expect((await money.detail(test.hub.id)).earnings[0].state).toBe('TEST');
  });

  it('the job settles what a delivery could not, and the shipping job never gives a Hub fee to the store', async () => {
    const s = await sale();
    await new ShippingSettlementService(db).settlePending();
    expect(await one(`select 1 as x from public.shipping_label_settlements where shipment_id = $1`, [s.shipment])).toBeUndefined();
    // The buyer paid something else than the package says: nothing is booked until a person looks at it.
    await pool.query(`update public.order_shipping_groups set customer_shipping_amount = 3 where seller_order_id = $1`, [s.so]);
    expect(await money.settle(s.id)).toBe(false);
    await pool.query(`update public.order_shipping_groups set customer_shipping_amount = 2 where seller_order_id = $1`, [s.so]);
    expect(await money.tick()).toBeGreaterThan(0);
    expect(await state(s.hub)).toMatchObject({ held: '1.60' });
  });

  it('pays a Hub from the minimum on, keeps the guarantee, and records who, how much and where', async () => {
    const hub = await newHub();
    await earned(hub, [25]);
    expect(await state(hub)).toEqual({ currency: 'USD', payable: '16.00', canPay: false, minimum: '25.00', guarantee: '4.00', held: '0.00', blocked: '0.00', debt: '0.00', paid: '0.00' });
    await expect(pay(hub, 16)).rejects.toEqual(code('HUB_BELOW_MINIMUM'));
    await earned(hub, [25, 25]);
    expect(await state(hub)).toMatchObject({ payable: '48.00', guarantee: '12.00', canPay: true });
    await expect(pay(hub, 40)).rejects.toEqual(code('HUB_AMOUNT_CHANGED'));
    await expect(pay(hub, 48, ' ')).rejects.toEqual(code('PAYOUT_REFERENCE_REQUIRED'));
    await expect(money.act({ ...hub.user, roles: ['ADMIN'] }, hub.id, { action: 'PAY', amount: 48, reference: 'TR-1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Two administrators at once: the money leaves one time.
    const both = await Promise.allSettled([pay(hub, 48, 'TR-1'), pay(hub, 48, 'TR-2')]);
    expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await state(hub)).toMatchObject({ payable: '0.00', guarantee: '12.00', paid: '48.00' });
    expect([await balance('SHIPPING_PAYABLE', { hub: hub.id })]).toEqual([12]);
    const m = (await money.detail(hub.id)).movements;
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: 'PAYOUT', amount: '48.00', method: 'BANK', by: 'admin@example.com', destination: 'Banco Uno · Ana Pérez · ••••3456' });
    await settle();
    expect(notices).toContainEqual(expect.objectContaining({ userId: hub.user.id, type: 'HUB_PAYOUT' }));

    const mine = await money.panel(hub.user);
    expect(mine).toMatchObject({ ready: true, balance: { paid: '48.00' }, terms: { hubSharePercent: 80, holdDays: 7 }, payoutProfile: { method: 'BANK' } });
    expect(JSON.stringify(mine)).not.toMatch(/admin@example\.com|9600123456|checks/);

    // Same reference twice for one Hub: a double entry.
    await earned(hub, [50, 50]);
    await expect(pay(hub, Number((await state(hub)).payable), m[0].reference!.toLowerCase())).rejects.toEqual(code('HUB_REFERENCE_DUPLICATE'));
  });

  it('needs to know where to pay, and shows the full account only on request, leaving a trace', async () => {
    const hub = await newHub({ payout: false });
    await earned(hub, [50]);
    await expect(pay(hub, 32)).rejects.toEqual(code('HUB_NO_PAYOUT_METHOD'));
    await affiliates.setPayoutProfile(hub.user, { method: 'BANK', bank: { holderName: 'Ana Pérez', bankName: 'Banco Uno', accountNumber: '9600123456', country: 'DO' } });
    const row = (await money.payables()).hubs.find((h) => h.hubId === hub.id)!;
    expect(row).toMatchObject({ payable: '32.00', canPay: true, payoutProfile: { bank: { accountNumber: '••••3456' } } });
    expect(await money.payoutAccount(ADMIN, hub.id)).toMatchObject({ bank: { accountNumber: '9600123456' } });
    expect(await one(`select actor_id, details from public.nx_hub_events where hub_id = $1 and action = 'MONEY'`, [hub.id])).toEqual({ actor_id: ADMIN.id, details: { kind: 'VIEW_ACCOUNT' } });
    await expect(money.payoutAccount({ ...hub.user, roles: ['ADMIN'] }, hub.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a closed Hub gets everything back, guarantee included, whatever the amount', async () => {
    const hub = await newHub();
    await earned(hub, [5]);
    expect(await money.pending(hub.user.id)).toBe(true);
    await pool.query(`update public.nx_hubs set status = 'CLOSED' where id = $1`, [hub.id]);
    expect(await state(hub)).toMatchObject({ payable: '4.00', guarantee: '0.00', minimum: '0.00', canPay: true });
    await pay(hub, 4);
    expect(await money.pending(hub.user.id)).toBe(false);
  });

  it('refunds a package lost at the Hub: the buyer gets all, the store its earnings and the Hub owes the value', async () => {
    const hub = await newHub();
    await earned(hub, [25]); // 20 in favour of the Hub
    const s = await sale({ hub, status: 'LOST', received: true });
    expect((await packages.list('ATTENTION')).packages.find((k) => k.id === s.id)?.reasons).toEqual(['TO_REFUND']);
    expect((await money.ofPackage(s.id))!.form).toEqual({ liable: 'HUB', refundFee: true, restock: false, received: true, canKeepFee: false, canRestock: false, needsReference: false, moncash: null });
    await expect(money.refund({ ...hub.user, roles: ['ADMIN'] }, s.id, ALL_BACK)).rejects.toEqual(code('HUB_OWN_PACKAGE'));
    await Promise.allSettled([money.refund(ADMIN, s.id, { ...ALL_BACK, refundFee: false, note: 'No aparece' }), money.refund(ADMIN, s.id, ALL_BACK)]);
    await money.refund(ADMIN, s.id, ALL_BACK);
    expect(refunds.map((r) => Number(r.amount))).toEqual(expect.arrayContaining([44])); // products 40 + tax 2 + fee 2
    expect((await one(`select count(*)::int as n from public.refunds where seller_order_id = $1`, [s.so])).n).toBe(1);
    expect([await balance('SELLER_PENDING', { seller: s.seller }), await balance('SELLER_AVAILABLE', { seller: s.seller })]).toEqual([0, 32.8]);
    // 20 of the 40 came out of its balance.
    expect(await state(hub)).toMatchObject({ debt: '20.00', payable: '0.00', guarantee: '0.00' });
    expect(await balance('HUB_RECEIVABLE', { hub: hub.id })).toBe(20);
    expect((await money.ofPackage(s.id))).toMatchObject({ charged: '40.00', form: null, refund: { done: true, refunded: '44.00000000', storeCredit: '32.80', hubCharge: '40.00', liable: 'HUB', error: null } });
    expect((await packages.list('ATTENTION')).packages.find((k) => k.id === s.id)).toBeUndefined();
    expect(await one(`select so.lifecycle_status as store, o.lifecycle_status as "order" from public.seller_orders so join public.orders o on o.id = so.order_id where so.id = $1`, [s.so])).toEqual({ store: 'CANCELLED', order: 'CANCELLED' });
    await settle();
    expect(mails).toEqual(expect.arrayContaining(['REFUNDED', 'STORE_CREDIT']));
    expect(notices).toContainEqual(expect.objectContaining({ userId: hub.user.id, type: 'HUB_LOSS' }));

    // What it earns next pays the rest of the debt, and it can also pay it or be forgiven.
    await earned(hub, [10]);
    await money.tick();
    expect(await state(hub)).toMatchObject({ debt: '12.00', payable: '0.00' });
    await expect(money.act(ADMIN, hub.id, { action: 'DEBT_PAYMENT', amount: 13, reference: 'DEP-1' })).rejects.toEqual(code('DEBT_PAYMENT_EXCEEDS_DEBT'));
    await money.act(ADMIN, hub.id, { action: 'DEBT_PAYMENT', amount: 10, reference: 'DEP-1' });
    await expect(money.act(ADMIN, hub.id, { action: 'DEBT_WAIVER', amount: 2 })).rejects.toEqual(code('REASON_REQUIRED'));
    await money.act(ADMIN, hub.id, { action: 'DEBT_WAIVER', amount: 2, note: 'Acuerdo' });
    expect(await state(hub)).toMatchObject({ debt: '0.00' });
    expect(await money.pending(hub.user.id)).toBe(false);
  });

  it('a package lost on the way is the store’s; one the marketplace answers for costs the Hub nothing', async () => {
    const own = await sale({ status: 'LOST' });
    expect((await money.ofPackage(own.id))!.form).toMatchObject({ liable: 'STORE', received: false });
    await money.refund(ADMIN, own.id, { liable: 'STORE', refundFee: true, restock: true });
    expect([await balance('SELLER_PENDING', { seller: own.seller }), await balance('SELLER_AVAILABLE', { seller: own.seller })]).toEqual([0, 0]);
    expect((await one(`select on_hand::int as n from public.inventory_items where variant_id = $1`, [own.variant])).n).toBe(5); // what is lost does not go back to stock
    const ours = await sale({ status: 'LOST', received: true });
    await money.refund(ADMIN, ours.id, { ...ALL_BACK, liable: 'PLATFORM' });
    expect(await balance('SELLER_AVAILABLE', { seller: ours.seller })).toBe(32.8);
    expect(await state(ours.hub)).toMatchObject({ debt: '0.00' });
  });

  it('a package nobody collected: products back, stock back, and the fee kept is split like a delivery', async () => {
    const s = await sale({ status: 'RETURNED', expired: true });
    expect((await money.ofPackage(s.id))!.form).toEqual({ liable: 'STORE', refundFee: false, restock: true, received: true, canKeepFee: true, canRestock: true, needsReference: false, moncash: null });
    await money.refund(ADMIN, s.id, { liable: 'STORE', refundFee: false, restock: true });
    expect(refunds.map((r) => Number(r.amount))).toEqual([42]);
    expect(await one(`select on_hand::int as n from public.inventory_items where variant_id = $1`, [s.variant])).toEqual({ n: 6 });
    expect(await state(s.hub)).toMatchObject({ held: '1.60', debt: '0.00' });
    expect((await money.ofPackage(s.id))).toMatchObject({ share: { hub: '1.60', platform: '0.40', state: 'HELD' }, refund: { done: true, refundFee: false, restock: true } });

    // Without that agreement, or when somebody else answers for it, the fee always goes back.
    for (const [terms, liable] of [[{ hubShare: 80 }, 'STORE'], [{ hubShare: 80, keepIfNotCollected: true }, 'HUB']] as const) {
      refunds.length = 0;
      const all = await sale({ status: 'RETURNED', expired: true, terms });
      await money.refund(ADMIN, all.id, { liable, refundFee: false, restock: true });
      expect(refunds.map((r) => Number(r.amount))).toEqual([44]);
      expect((await money.ofPackage(all.id))!.share).toBeNull();
    }
    expect((await money.ofPackage((await sale({ status: 'RETURNED', expired: true, damaged: true })).id))!.form).toMatchObject({ refundFee: true, restock: false });
    expect((await money.ofPackage((await sale({ status: 'RETURNED' })).id))!.form).toMatchObject({ refundFee: true, restock: true });
  });

  it('asks the provider for nothing when the database would refuse the refund, and continues after a provider failure', async () => {
    const s = await sale({ status: 'LOST', received: true });
    await pool.query(`insert into public.test_switch values ('refund_engine_down')`);
    await expect(money.refund(ADMIN, s.id, ALL_BACK)).rejects.toEqual(code('REFUND_ENGINE_REFUSED'));
    expect(refunds).toEqual([]);
    expect(await one(`select (select count(*)::int from public.nx_order_cancellations where seller_order_id = $1) as c, (select count(*)::int from public.nx_hub_refunds where package_id = $2) as r`, [s.so, s.id])).toEqual({ c: 0, r: 0 });
    await pool.query(`delete from public.test_switch`);

    providerDown = true;
    await expect(money.refund(ADMIN, s.id, ALL_BACK)).rejects.toThrow('provider down');
    expect((await money.ofPackage(s.id))).toMatchObject({ refund: { done: false, error: 'provider down' }, form: { liable: 'HUB' } });
    expect(await state(s.hub)).toMatchObject({ debt: '0.00' });
    providerDown = false;
    // What was decided the first time stands.
    await money.refund(ADMIN, s.id, { liable: 'STORE', refundFee: true, restock: false });
    expect(refunds).toHaveLength(1);
    expect((await money.ofPackage(s.id))!.refund).toMatchObject({ done: true, liable: 'HUB' });
    expect(await state(s.hub)).toMatchObject({ debt: '40.00' });
  });

  it('the job finishes a refund completed from Solicitudes, once', async () => {
    const s = await sale({ status: 'LOST', received: true });
    providerDown = true;
    await expect(money.refund(ADMIN, s.id, ALL_BACK)).rejects.toThrow();
    providerDown = false;
    const x = await one(`select cancellation_id as id from public.nx_hub_refunds where package_id = $1`, [s.id]);
    await (money as any).cancellations.refund(ADMIN, x.id);
    expect(await Promise.all([money.finishRefund(s.id), money.tick(), money.finishRefund(s.id)])).toBeDefined();
    expect(await state(s.hub)).toMatchObject({ debt: '40.00' });
    expect(await balance('SELLER_AVAILABLE', { seller: s.seller })).toBe(32.8);
  });

  it('only refunds what ended without delivery and has no return, and asks the reference of a bank transfer', async () => {
    for (const status of ['DELIVERED', 'SENT']) await expect(money.refund(ADMIN, (await sale({ status })).id, ALL_BACK)).rejects.toEqual(code('INVALID_TRANSITION'));
    const returned = await sale({ status: 'LOST' });
    await pool.query(`insert into public.return_requests values ($1, 'REQUESTED')`, [returned.so]);
    await expect(money.refund(ADMIN, returned.id, ALL_BACK)).rejects.toEqual(code('HUB_REFUND_HAS_RETURN'));
    const transfer = await sale({ status: 'LOST', provider: 'MANUAL' });
    expect((await money.ofPackage(transfer.id))!.form).toMatchObject({ needsReference: true });
    await expect(money.refund(ADMIN, transfer.id, ALL_BACK)).rejects.toEqual(code('REFUND_REFERENCE_REQUIRED'));
    await money.refund(ADMIN, transfer.id, { ...ALL_BACK, manualReference: 'DEV-77' });
    expect(refunds).toEqual([]);
    expect(await one(`select provider_refund_id as id from public.refunds where seller_order_id = $1`, [transfer.so])).toEqual({ id: 'manual:DEV-77' });
  });

  it('charges a Hub for a damaged package, never above its value nor twice for the loss', async () => {
    const s = await sale({ status: 'RETURNED', damaged: true });
    const charge = (amount: number, packageId = s.id) => money.act(ADMIN, s.hub.id, { action: 'CHARGE', amount, packageId, note: 'Caja rota en el Hub' });
    await charge(15);
    await expect(charge(26)).rejects.toEqual(code('HUB_CHARGE_TOO_HIGH'));
    await expect(charge(1, (await sale()).id)).rejects.toMatchObject({ code: 'NOT_FOUND' }); // of another Hub
    await money.refund(ADMIN, s.id, ALL_BACK);
    expect(await state(s.hub)).toMatchObject({ debt: '40.00' });
    expect((await money.ofPackage(s.id))).toMatchObject({ charged: '40.00', refund: { hubCharge: '25.00' } });
  });

  it('holds the money of the store while a claim is open, only for orders that went through a Hub', async () => {
    const s = await sale(), other = await sale();
    await pool.query(`delete from public.nx_hub_packages where id = $1`, [other.id]);
    for (const x of [s, other]) {
      await pool.query(`update public.shipments set delivered_at = now() - interval '1 day' where id = $1`, [x.shipment]);
      await pool.query(`update public.seller_orders set fulfillment_status = 'DELIVERED' where id = $1`, [x.so]);
    }
    const evaluate = async (so: string) => {
      const id = (await one(`select public.ensure_payout_eligibility_record($1) as id`, [so])).id;
      await pool.query(`select public.evaluate_payout_eligibility($1)`, [id]);
      return one(`select status, block_reason_code as reason from public.payout_eligibility_records where id = $1`, [id]);
    };
    for (const x of [s, other]) await pool.query(`insert into public.support_tickets values ($1, 'OPEN', now())`, [x.order]);
    expect(await evaluate(s.so)).toEqual({ status: 'BLOCKED', reason: 'HUB_CLAIM' });
    expect((await evaluate(other.so)).reason).toBeNull();
    await pool.query(`update public.support_tickets set status = 'CLOSED'`);
    expect(await evaluate(s.so)).toEqual({ status: 'ELIGIBLE', reason: null });
  });

  it('the pilot page says what is missing, which Hubs take part and how it is going, without changing anything', async () => {
    let rules: any = DEFAULT_HUB_DELIVERY, geo: any = { countries: [] };
    const conf: any = { currency: async () => 'USD', get: async (k: string) => ({ 'hubs.money': cfg, 'hubs.delivery': rules, 'hubs.program': DEFAULT_HUB_PROGRAM, 'geo.delivery': geo } as any)[k] };
    const tax: any = { taxName: 'ITBIS', rate: '0.18', appliesToShipping: true, calculationProvider: 'RATES' };
    const card = { enabled: false, environment: 'TEST' };
    let moncash: any = null;
    const pilot = new HubPilotService(db, conf, new HubDeliveryService(db, conf, hubs), card as any, { forCountry: async () => tax } as any, { active: async () => moncash } as any);
    const missing = (o: any) => o.checks.filter((c: any) => !c.ok).map((c: any) => c.code);
    await pool.query(`update public.nx_hubs set status = 'SUSPENDED'`);
    const before = (await pilot.overview('DO')).results!;

    await expect(pilot.overview('US')).rejects.toEqual(code('COUNTRY_INVALID'));
    cfg = { ...DEFAULT_HUB_MONEY, checks: { processor: false, legal: false, rehearsal: true } };
    geo = { countries: ['us'] };
    const empty = await pilot.overview();
    expect(empty).toMatchObject({ country: 'DO', state: 'CLOSED', canOpen: false, cardOnly: true, hubs: [], stores: { ready: 0, products: 0 }, limits: { maxPackageValue: 50, maxHeldValue: 250 }, tax: { name: 'ITBIS', percent: 18, onFee: true } });
    expect(missing(empty)).toEqual(['PROCESSOR', 'LEGAL', 'CARD', 'DESTINATION', 'HUBS', 'STORES']);
    // Haiti also needs MonCash charging for real there; the other country does not ask for it.
    expect(empty.checks.some((c) => c.code === 'MONCASH')).toBe(false);
    expect(missing(await pilot.overview('HT'))).toContain('MONCASH');
    for (const [environment, countries, ok] of [['TEST', ['HT'], false], ['LIVE', ['US'], false], ['LIVE', ['HT'], true]] as const) {
      moncash = { environment, countries };
      expect(missing(await pilot.overview('HT')).includes('MONCASH')).toBe(!ok);
    }

    // Everything in place: a Hub that said how to be paid and a store with a sized product that fits, in stock.
    const a = await newHub({ payout: false }), b = await newHub(), resting = await newHub({ status: 'SUSPENDED' });
    const seller = randomUUID(), [fits, dear] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.sellers (id, owner_user_id, slug, status) values ($1,$2,$3,'ACTIVE')`, [seller, (await newUser()).id, seller.slice(0, 8)]);
    const [from, place] = [randomUUID(), randomUUID()];
    await pool.query(`insert into public.seller_ship_from_addresses (id, seller_id, city, country_code) values ($1,$2,'Moca','DO')`, [from, seller]);
    await pool.query(`insert into public.inventory_locations (id, seller_id, ship_from_address_id) values ($1,$2,$3)`, [place, seller, from]);
    for (const [id, price] of [[fits, 40], [dear, 100.01]] as const) {
      const v = randomUUID();
      await pool.query(`insert into public.products (id, seller_id) values ($1,$2)`, [id, seller]);
      await pool.query(`insert into public.product_variants (id, seller_id, product_id) values ($1,$2,$3)`, [v, seller, id]);
      await pool.query(`insert into public.variant_price_versions (variant_id, currency_code, amount) values ($1,'USD',$2)`, [v, price]);
      await pool.query(`insert into public.inventory_items (seller_id, variant_id, location_id, on_hand) values ($1,$2,$3,5)`, [seller, v, place]);
    }
    expect((await pilot.overview('DO')).stores).toEqual({ ready: 0, products: 0, missing: 1 });
    for (const id of [fits, dear]) await delivery.setProductSize(seller, id, 'S', ADMIN.id);
    cfg = { ...DEFAULT_HUB_MONEY, checks: { processor: true, legal: true, rehearsal: true } };
    geo = { countries: ['US', 'do'] };
    Object.assign(card, { enabled: true, environment: 'LIVE' });
    rules = { ...DEFAULT_HUB_DELIVERY, prepareCountries: ['DO'] };
    const ready = await pilot.overview('do');
    expect(ready).toMatchObject({ state: 'PREPARING', canOpen: true, stores: { ready: 1, products: 1, missing: 0 }, pilotElsewhere: [], pilotPaused: [] });
    expect(ready.hubs.map((h) => [h.id, h.takesPart, h.payout]).sort()).toEqual([[a.id, true, false], [b.id, true, true]].sort());

    // Only the Hub without a payout method takes part: nobody could be paid.
    rules = { ...DEFAULT_HUB_DELIVERY, countries: ['DO'], pilotHubs: [a.id, resting.id] };
    const only = await pilot.overview('DO');
    expect(only).toMatchObject({ state: 'OPEN', canOpen: false, pilotPaused: [resting.id] });
    expect(only.hubs.filter((h) => h.takesPart).map((h) => h.id)).toEqual([a.id]);
    expect(missing(only)).toEqual(['HUBS']);

    // Results: real purchases only.
    const s = await sale({ hub: b, fee: 2 });
    await money.settle(s.id);
    await sale({ hub: b, status: 'LOST' });
    await sale({ hub: b, environment: 'TEST' });
    const now = (await pilot.overview('DO')).results!;
    expect([now.total - before.total, now.delivered - before.delivered, now.lost - before.lost, (Number(now.hubPart) - Number(before.hubPart)).toFixed(2)]).toEqual([2, 1, 1, '1.60']);
    expect([now.hoursToHub, now.hoursToBuyer].every((h) => h == null || Number(h) >= 0)).toBe(true);
  });

  it('refunds of a purchase whose shipping carried tax need the migration of the pilot', async () => {
    const pilot = new HubPilotService(db, { ...settings, currency: async () => 'USD' }, delivery, { enabled: true, environment: 'LIVE' } as any,
      { forCountry: async () => ({ taxName: 'ITBIS', rate: '0.18', appliesToShipping: true, calculationProvider: 'RATES' }) } as any, { active: async () => null } as any);
    const refunds = async () => (await pilot.overview('DO')).checks.find((c) => c.code === 'REFUNDS')!.ok;
    // Same conditions as the function installed in the marketplace, which is not in the repository.
    const guard = (line: string) => `create or replace function public.guard_tax_refund_lifecycle() returns trigger language plpgsql as $$
      declare versioned boolean := true;
      begin
        ${line}
        raise exception 'TAX_TRANSACTION_NOT_COMMITTED';
      end $$`;
    await pool.query(`create table public.tax_transactions (order_id uuid); create table public.tax_refund_probe (order_id uuid)`);
    await pool.query(guard('IF NOT versioned THEN RETURN NEW; END IF;'));
    await pool.query(`create trigger t before insert on public.tax_refund_probe for each row execute function public.guard_tax_refund_lifecycle()`);
    const refund = (order: string) => pool.query(`insert into public.tax_refund_probe values ($1)`, [order]);
    const plain = randomUUID(), external = randomUUID();
    await pool.query(`insert into public.tax_transactions values ($1)`, [external]);
    expect(await refunds()).toBe(false);
    await expect(refund(plain)).rejects.toThrow('TAX_TRANSACTION_NOT_COMMITTED');
    const sql = migration('20261224210000_nexovax_refund_shipping_tax');
    await pool.query(sql);
    await pool.query(sql); // safe to run again
    expect(await refunds()).toBe(true);
    await refund(plain);
    // An order with a record of an external tax service keeps its check.
    await expect(refund(external)).rejects.toThrow('TAX_TRANSACTION_NOT_COMMITTED');
    await pool.query(guard('IF versioned IS NOT TRUE THEN RETURN NEW; END IF;'));
    await expect(pool.query(sql)).rejects.toThrow('FUNCTION_CHANGED');
    await pool.query(`drop table public.tax_refund_probe; drop function public.guard_tax_refund_lifecycle()`);
  });

  it('tells the administrators when a Hub does not match the ledger', async () => {
    const hub = await newHub();
    await earned(hub, [10]);
    await pool.query(`update public.nx_hub_earnings set hub_amount = 9, platform_amount = 1 where hub_id = $1`, [hub.id]);
    expect(await money.check()).toEqual(['Colmado Ana']);
    expect(notices).toContainEqual(expect.objectContaining({ userId: ADMIN.id, type: 'HUB_MONEY_MISMATCH' }));
    await pool.query(`update public.nx_hub_earnings set hub_amount = 8, platform_amount = 2 where hub_id = $1`, [hub.id]);
  });

  it('writes the e-mails of these refunds without speaking of a cancellation', async () => {
    const sent: any[] = [];
    const real = Object.assign(Object.create(MailService.prototype), { db, send: async (i: any) => void sent.push(i) });
    const s = await sale({ status: 'LOST', received: true });
    await money.refund(ADMIN, s.id, ALL_BACK);
    const x = await one(`select cancellation_id as id from public.nx_hub_refunds where package_id = $1`, [s.id]);
    await real.orderCancellationEvent(x.id, 'REFUNDED');
    expect(sent).toHaveLength(2);
    for (const m of sent) expect(m.message.text).not.toMatch(/cancel/i);
    expect(sent[0].message.text).toContain('tu paquete se perdió');
  });
});
