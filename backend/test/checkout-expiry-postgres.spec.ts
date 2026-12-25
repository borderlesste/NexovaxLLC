// Real PostgreSQL: a purchase left at the payment step gives its stock back when its time is over, and money that
// moves at the last moment still becomes an order (or is returned). Runs with TEST_POSTGRES_ADMIN_URL (CI) or RACE_TEST_POSTGRES=1 (Docker).
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/checkout/sale-ledger', () => ({ postSaleAllocation: jest.fn(async () => 'allocation') }));

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { AppError } from '../src/common/errors';
import { DbService } from '../src/db/db.service';
import { PaymentsService } from '../src/payments/payments.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL || process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;
type Kind = 'STRIPE' | 'PAYPAL' | 'TRANSFER' | 'MONCASH';

withPostgres('purchases abandoned at the payment step', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres, pool: Pool, db: DbService, svc: PaymentsService;
  const stripe = { intents: new Map<string, any>(), async retrieveIntent(id: string) { const i = this.intents.get(id); if (!i) throw new Error('No such payment_intent'); return i; },
    async cancelIntent(id: string) { const i = this.intents.get(id); if (['succeeded', 'processing'].includes(i.next ?? i.status)) i.status = i.next ?? i.status; else i.status = 'canceled'; return i; } };
  const paypal = { environment: 'LIVE', orders: new Map<string, any>(), refunds: [] as string[], captures: 0,
    async getOrder(id: string) { const o = this.orders.get(id); if (o instanceof Error) throw o; return o; },
    async captureOrder(id: string) {
      this.captures++;
      const o = this.orders.get(id);
      if (o.declines) throw new AppError('PAYMENT_DECLINED', 'x', 402);
      const done = { status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: `cap-${id}`, status: 'COMPLETED', amount: { value: '25.00', currency_code: 'USD' } }] } }] };
      this.orders.set(id, done);
      return done;
    },
    async refundCapture(id: string) { this.refunds.push(id); } };
  const mail = { sent: [] as string[], fire: (f: () => unknown) => void f(), orderConfirmed: jest.fn(), transferExpired(id: string) { this.sent.push(id); } };
  const one = async (sql: string, a: unknown[] = []) => (await pool.query(sql, a)).rows[0];

  /** A buyer who reached the payment step `minutes` ago with 2 of the 5 units, and whose time ended (or not). */
  async function purchase(kind: Kind, o: { expiredMinutes?: number; status?: string; external?: any } = {}) {
    const [user, cart, item, session, payment, reservation] = Array.from({ length: 6 }, () => randomUUID());
    const external = `${kind}-${payment}`;
    await pool.query(`insert into public.users values ($1,'b@example.com')`, [user]);
    await pool.query(`insert into public.carts values ($1,$2,'CHECKOUT_IN_PROGRESS')`, [cart, user]);
    await pool.query(`insert into public.inventory_items values ($1,5,2)`, [item]);
    await pool.query(`insert into public.checkout_sessions (id, cart_id, customer_id, status, expires_at) values ($1,$2,$3,'PAYMENT_PENDING', now() - make_interval(mins => $4))`, [session, cart, user, o.expiredMinutes ?? 1]);
    await pool.query(`insert into public.inventory_reservations (id, inventory_item_id, quantity) values ($1,$2,2)`, [reservation, item]);
    await pool.query(`insert into public.checkout_inventory_reservations values ($1,$2)`, [session, reservation]);
    await pool.query(`insert into public.promotion_code_reservations values ($1)`, [session]);
    await pool.query(`insert into public.payments (id, checkout_session_id, customer_id, status, provider_code) values ($1,$2,$3,$4,$5)`, [payment, session, user, o.status ?? 'REQUIRES_ACTION', kind === 'TRANSFER' ? 'RD_SANDBOX' : kind]);
    await pool.query(`insert into public.payment_provider_intents (payment_id, external_intent_id, sanitized_metadata) values ($1,$2,$3)`, [payment, external, { method: kind === 'TRANSFER' ? 'BANK_TRANSFER' : kind }]);
    if (kind === 'STRIPE') stripe.intents.set(external, o.external ?? { id: external, status: 'requires_payment_method' });
    if (kind === 'PAYPAL') paypal.orders.set(external, o.external ?? { status: 'CREATED' });
    const state = async () => ({
      ...(await one(`select p.status as payment, cs.status as checkout, c.status as cart, pr.status as coupon, i.on_hand::int as "onHand", i.reserved::int as reserved
         from public.payments p join public.checkout_sessions cs on cs.id = p.checkout_session_id join public.carts c on c.id = cs.cart_id
         join public.promotion_code_reservations pr on pr.checkout_session_id = cs.id, public.inventory_items i where p.id = $1 and i.id = $2`, [payment, item])),
    });
    return { user, session, payment, external, state };
  }
  const HELD = { checkout: 'PAYMENT_PENDING', cart: 'CHECKOUT_IN_PROGRESS', coupon: 'RESERVED', onHand: 5, reserved: 2 };
  const FREE = { payment: 'CANCELLED', checkout: 'CANCELLED', cart: 'ACTIVE', coupon: 'RELEASED', onHand: 5, reserved: 0 };
  const SOLD = { payment: 'PAID', checkout: 'COMPLETED', onHand: 3, reserved: 0 };

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 6 });
    pool.on('error', () => undefined);
    await pool.query(readFileSync(resolve(__dirname, 'fixtures/checkout-expiry-postgres.sql'), 'utf8'));
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const cards = { recordFromIntent: jest.fn(async () => undefined) };
    svc = new PaymentsService(db, stripe as any, paypal as any, mail as any, cards as any, {} as any, {} as any, { fire: jest.fn() } as any, {} as any);
    (svc as any).logger = { warn() {} };
  });
  beforeEach(async () => { await pool.query(`delete from public.checkout_sessions`); mail.sent.length = 0; paypal.refunds.length = 0; paypal.captures = 0; });
  afterAll(async () => { try { await pool?.end(); } finally { await pg?.stop(); } });

  it('the database job alone leaves the stock reserved (the fault being fixed)', async () => {
    const all = [await purchase('STRIPE', { expiredMinutes: 60 * 48 }), await purchase('PAYPAL', { expiredMinutes: 60 * 48 }), await purchase('TRANSFER', { expiredMinutes: 60 * 48 })];
    await expect(one(`select public.expire_checkout_sessions(100) as n`)).resolves.toEqual({ n: 0 });
    for (const p of all) expect(await p.state()).toMatchObject(HELD);
  });

  it('releases stock, coupon and cart of the ones whose time is over, and tells only the transfer buyer', async () => {
    const card = await purchase('STRIPE'), pp = await purchase('PAYPAL'), transfer = await purchase('TRANSFER');
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 3, paid: 0, failed: 0 });
    for (const p of [card, pp, transfer]) expect(await p.state()).toMatchObject(FREE);
    expect(stripe.intents.get(card.external).status).toBe('canceled');
    expect(mail.sent).toEqual([transfer.payment]);
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 0, paid: 0, failed: 0 });
    expect(mail.sent).toHaveLength(1);
  });

  it('keeps the ones still in time, the ones being processed and MonCash (it has its own check)', async () => {
    const kept = [await purchase('STRIPE', { expiredMinutes: -5 }), await purchase('TRANSFER', { expiredMinutes: -60 }), await purchase('STRIPE', { status: 'PROCESSING' }), await purchase('MONCASH')];
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 0, paid: 0, failed: 0 });
    for (const p of kept) expect(await p.state()).toMatchObject(HELD);
  });

  it('a card paid at the last moment becomes the order, even if it is paid while we cancel', async () => {
    const paid = { amount: 2500, amount_received: 2500, currency: 'usd', created: Math.floor(Date.now() / 1000) };
    const a = await purchase('STRIPE'), b = await purchase('STRIPE');
    stripe.intents.set(a.external, { ...paid, id: a.external, status: 'succeeded' });
    stripe.intents.set(b.external, { ...paid, id: b.external, status: 'requires_action', next: 'succeeded' });
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 0, paid: 2, failed: 0 });
    for (const p of [a, b]) expect(await p.state()).toMatchObject(SOLD);
  });

  it('PayPal: approved is captured, declined or gone is released', async () => {
    const ok = await purchase('PAYPAL', { external: { status: 'APPROVED' } });
    const declined = await purchase('PAYPAL', { external: { status: 'APPROVED', declines: true } });
    const gone = await purchase('PAYPAL', { external: new AppError('PAYPAL_ERROR', 'x', 502, { issue: 'RESOURCE_NOT_FOUND', status: 404 }) });
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 2, paid: 1, failed: 0 });
    expect(await ok.state()).toMatchObject(SOLD);
    for (const p of [declined, gone]) expect(await p.state()).toMatchObject(FREE);
  });

  it('an unknown state at the provider keeps the stock, does not stop the others and is retried', async () => {
    const down = await purchase('PAYPAL', { expiredMinutes: 30, external: new AppError('PAYPAL_ERROR', 'x', 502, { status: 500 }) });
    const lost = await purchase('STRIPE', { expiredMinutes: 20 });
    const intent = stripe.intents.get(lost.external);
    stripe.intents.delete(lost.external);
    const card = await purchase('STRIPE');
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 1, paid: 0, failed: 2 });
    for (const p of [down, lost]) expect(await p.state()).toMatchObject(HELD);
    expect(await card.state()).toMatchObject(FREE);
    paypal.orders.set(down.external, { status: 'CREATED' });
    stripe.intents.set(lost.external, intent);
    await expect(svc.expireAbandoned()).resolves.toEqual({ released: 2, paid: 0, failed: 0 });
  });

  it('late PayPal: approved after closing is never charged; one already charged is refunded', async () => {
    const approved = await purchase('PAYPAL'), charged = await purchase('PAYPAL');
    await svc.expireAbandoned();
    paypal.orders.set(approved.external, { status: 'APPROVED' });
    await expect(svc.capturePaypal(approved.session, approved.user)).rejects.toMatchObject({ code: 'PAYMENT_EXPIRED' });
    expect(paypal.captures).toBe(0);
    paypal.orders.set(charged.external, { status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'cap-late', status: 'COMPLETED', amount: { value: '25.00', currency_code: 'USD' } }] } }] });
    await expect(svc.capturePaypal(charged.session, charged.user)).rejects.toMatchObject({ code: 'PAYMENT_REFUNDED_AFTER_CANCEL' });
    expect(paypal.refunds).toEqual(['cap-late']);
    for (const p of [approved, charged]) expect(await p.state()).toMatchObject(FREE);
  });

  it('late card: the closed intent answers that the time is over', async () => {
    const card = await purchase('STRIPE');
    await svc.expireAbandoned();
    await expect(svc.confirmStripe(card.session, card.user)).rejects.toMatchObject({ code: 'PAYMENT_EXPIRED' });
  });

  it('a release that fails is not reported as done', async () => {
    const card = await purchase('STRIPE');
    await pool.query(`alter function public.cancel_checkout_session rename to cancel_checkout_session_off`);
    try {
      await expect(svc.expireAbandoned()).resolves.toEqual({ released: 0, paid: 0, failed: 1 });
      expect(await card.state()).toMatchObject(HELD);
    } finally { await pool.query(`alter function public.cancel_checkout_session_off rename to cancel_checkout_session`); }
    await expect(svc.expireAbandoned()).resolves.toMatchObject({ released: 1 });
  });
});
