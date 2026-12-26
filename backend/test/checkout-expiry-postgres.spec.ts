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
import { RESERVED_IN_USE } from '../src/promotions/coupons.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL || process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;
type Kind = 'STRIPE' | 'PAYPAL' | 'TRANSFER' | 'MONCASH';

withPostgres('purchases abandoned at the payment step', () => {
  jest.setTimeout(120_000);
  let pg: DisposablePostgres, pool: Pool, db: DbService, svc: PaymentsService;
  const stripe = { intents: new Map<string, any>(), async retrieveIntent(id: string) { const i = this.intents.get(id); if (!i) throw new Error('No such payment_intent'); return i; },
    async cancelIntent(id: string) { const i = this.intents.get(id); if (['succeeded', 'processing'].includes(i.next ?? i.status)) i.status = i.next ?? i.status; else i.status = 'canceled'; return i; } };
  const paypal = { environment: 'LIVE', orders: new Map<string, any>(), refunds: [] as string[], captures: 0,
    asked: 0, before: null as null | (() => Promise<void>),
    async getOrder(id: string) { this.asked++; const o = this.orders.get(id); await this.before?.(); if (o instanceof Error) throw o; return { id, ...o }; },
    async captureOrder(id: string) {
      this.captures++;
      const o = this.orders.get(id);
      if (o.declines) throw new AppError('PAYMENT_DECLINED', 'x', 402);
      const done = { status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: `cap-${id}`, status: 'COMPLETED', amount: { value: '25.00', currency_code: 'USD' } }] } }] };
      this.orders.set(id, done);
      return done;
    },
    async refundCapture(id: string) { this.refunds.push(id); } };
  const mail = { sent: [] as string[], jobs: [] as unknown[], fire(f: () => unknown) { this.jobs.push(f()); }, orderConfirmed: jest.fn(),
    async transferExpired(id: string) { const r = await pool.query(`insert into public.email_deliveries values ($1) on conflict do nothing`, [`transfer-expired:${id}`]); if (r.rowCount) this.sent.push(id); } };
  /** One round, with the e-mails it started. */
  const round = async (s = svc) => { const r = await s.expireAbandoned(); await Promise.all(mail.jobs.splice(0)); return r; };
  /** The wait of everything that failed is over. */
  const later = () => { for (const r of (svc as any).expiryRetry.values()) r.at = 0; };
  const service = () => Object.assign(new PaymentsService(db, stripe as any, paypal as any, mail as any, { recordFromIntent: jest.fn(async () => undefined) } as any, {} as any, {} as any, { fire: jest.fn() } as any, {} as any), { logger: { warn() {} } });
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
  });
  beforeEach(async () => { svc = service(); await pool.query(`truncate public.checkout_sessions, public.payments, public.payment_provider_intents, public.outbox_events, public.email_deliveries`); mail.sent.length = 0; paypal.asked = 0; paypal.before = null; paypal.refunds.length = 0; paypal.captures = 0; });
  afterAll(async () => { try { await pool?.end(); } finally { await pg?.stop(); } });

  it('the database job alone leaves the stock reserved (the fault being fixed)', async () => {
    const all = [await purchase('STRIPE', { expiredMinutes: 60 * 48 }), await purchase('PAYPAL', { expiredMinutes: 60 * 48 }), await purchase('TRANSFER', { expiredMinutes: 60 * 48 })];
    await expect(one(`select public.expire_checkout_sessions(100) as n`)).resolves.toEqual({ n: 0 });
    for (const p of all) expect(await p.state()).toMatchObject(HELD);
  });

  it('releases stock, coupon and cart of the ones whose time is over, and tells only the transfer buyer', async () => {
    const card = await purchase('STRIPE'), pp = await purchase('PAYPAL'), transfer = await purchase('TRANSFER');
    await expect(round()).resolves.toEqual({ released: 3, paid: 0, waiting: 0, failed: 0 });
    for (const p of [card, pp, transfer]) expect(await p.state()).toMatchObject(FREE);
    expect(stripe.intents.get(card.external).status).toBe('canceled');
    expect(mail.sent).toEqual([transfer.payment]);
    await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 0 });
    expect(mail.sent).toHaveLength(1);
  });

  it('keeps the ones still in time, the ones being processed and MonCash (it has its own check)', async () => {
    const kept = [await purchase('STRIPE', { expiredMinutes: -5 }), await purchase('TRANSFER', { expiredMinutes: -60 }), await purchase('STRIPE', { status: 'PROCESSING' }), await purchase('MONCASH')];
    await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 0 });
    for (const p of kept) expect(await p.state()).toMatchObject(HELD);
  });

  it('a card paid at the last moment becomes the order, even if it is paid while we cancel', async () => {
    const paid = { amount: 2500, amount_received: 2500, currency: 'usd', created: Math.floor(Date.now() / 1000) };
    const a = await purchase('STRIPE'), b = await purchase('STRIPE');
    stripe.intents.set(a.external, { ...paid, id: a.external, status: 'succeeded' });
    stripe.intents.set(b.external, { ...paid, id: b.external, status: 'requires_action', next: 'succeeded' });
    await expect(round()).resolves.toEqual({ released: 0, paid: 2, waiting: 0, failed: 0 });
    for (const p of [a, b]) expect(await p.state()).toMatchObject(SOLD);
  });

  it('PayPal: approved is captured, declined or gone is released', async () => {
    const ok = await purchase('PAYPAL', { external: { status: 'APPROVED' } });
    const declined = await purchase('PAYPAL', { external: { status: 'APPROVED', declines: true } });
    const gone = await purchase('PAYPAL', { external: new AppError('PAYPAL_ERROR', 'x', 502, { issue: 'RESOURCE_NOT_FOUND', status: 404 }) });
    await expect(round()).resolves.toEqual({ released: 2, paid: 1, waiting: 0, failed: 0 });
    expect(await ok.state()).toMatchObject(SOLD);
    for (const p of [declined, gone]) expect(await p.state()).toMatchObject(FREE);
  });

  it('an unknown state at the provider keeps the stock, does not stop the others and is retried', async () => {
    const down = await purchase('PAYPAL', { expiredMinutes: 30, external: new AppError('PAYPAL_ERROR', 'x', 502, { status: 500 }) });
    const lost = await purchase('STRIPE', { expiredMinutes: 20 });
    const intent = stripe.intents.get(lost.external);
    stripe.intents.delete(lost.external);
    const card = await purchase('STRIPE');
    await expect(round()).resolves.toEqual({ released: 1, paid: 0, waiting: 0, failed: 2 });
    for (const p of [down, lost]) expect(await p.state()).toMatchObject(HELD);
    expect(await card.state()).toMatchObject(FREE);
    paypal.orders.set(down.external, { status: 'CREATED' });
    stripe.intents.set(lost.external, intent);
    await expect(round()).resolves.toMatchObject({ released: 0, failed: 0 }); // not yet
    later();
    await expect(round()).resolves.toEqual({ released: 2, paid: 0, waiting: 0, failed: 0 });
  });

  it('late PayPal: approved after closing is never charged; one already charged is refunded', async () => {
    const approved = await purchase('PAYPAL'), charged = await purchase('PAYPAL');
    await round();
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
    await round();
    await expect(svc.confirmStripe(card.session, card.user)).rejects.toMatchObject({ code: 'PAYMENT_EXPIRED' });
  });

  it('a release that fails is not reported as done', async () => {
    const card = await purchase('STRIPE');
    await pool.query(`alter function public.cancel_checkout_session rename to cancel_checkout_session_off`);
    try {
      await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 1 });
      expect(await card.state()).toMatchObject(HELD);
    } finally { await pool.query(`alter function public.cancel_checkout_session_off rename to cancel_checkout_session`); }
    later();
    await expect(round()).resolves.toMatchObject({ released: 1 });
  });

  it('PayPal: an answer it does not understand never releases the stock', async () => {
    const odd = await Promise.all([{}, { status: 'SOMETHING_NEW' }, { id: 'another-order', status: 'CREATED' }, new AppError('PAYMENT_PROVIDER_ERROR', 'x', 502, { status: 404 })]
      .map((external) => purchase('PAYPAL', { external })));
    await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 4 });
    for (const p of odd) expect(await p.state()).toMatchObject(HELD);
  });

  it('200 purchases that keep failing do not hold back the new ones', async () => {
    const down = () => new AppError('PAYMENT_PROVIDER_ERROR', 'x', 502, { status: 500 });
    for (let i = 0; i < 205; i++) await purchase('PAYPAL', { expiredMinutes: 600 - i, external: down() });
    const fresh = [await purchase('TRANSFER'), await purchase('STRIPE'), await purchase('TRANSFER')];
    await round(); await round();
    for (const p of fresh) expect(await p.state()).toMatchObject(FREE);
    // Everything was asked about, and nothing is asked again before its wait is over.
    expect(paypal.asked).toBe(205);
    await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 0 });
    later();
    const newer = [await purchase('STRIPE'), await purchase('STRIPE'), await purchase('STRIPE')];
    await expect(round()).resolves.toEqual({ released: 3, paid: 0, waiting: 0, failed: 197 });
    for (const p of newer) expect(await p.state()).toMatchObject(FREE);
  });

  it('two rounds at once release once and send one e-mail', async () => {
    const t = await purchase('TRANSFER');
    await Promise.all([round(), round(service())]);
    expect(await t.state()).toMatchObject(FREE);
    expect(mail.sent).toEqual([t.payment]);
  });

  it('a transfer the buyer cancels is not announced as expired; one closed before a restart still is', async () => {
    const cancelled = await purchase('TRANSFER'), expired = await purchase('TRANSFER');
    await svc.cancelPending(cancelled.session, cancelled.user);
    await svc.cancelPending(expired.session, null, 'PAYMENT_EXPIRED'); // and the process dies here
    await round(service());
    expect(mail.sent).toEqual([expired.payment]);
  });

  it('a transfer confirmed by the team first stays sold', async () => {
    const t = await purchase('TRANSFER');
    await (svc as any).finalize(t.payment, { externalChargeId: 'bt_1', amount: '25.00', currency: 'USD' }, null);
    await expect(svc.cancelPending(t.session, null, 'PAYMENT_EXPIRED')).resolves.toMatchObject({ status: 'PAID' });
    await expect((svc as any).cancelLocally({ id: t.payment, customer_id: t.user, checkout_session_id: t.session }, 'PAYMENT_EXPIRED')).resolves.toBe(false);
    expect(await t.state()).toMatchObject(SOLD);
  });

  it('PayPal: closing and capturing never overlap', async () => {
    const p = await purchase('PAYPAL');
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    paypal.before = async () => { paypal.before = null; await gate; };
    const closing = svc.cancelPending(p.session, null, 'PAYMENT_EXPIRED'); // PayPal said CREATED and the answer is on its way
    await new Promise((r) => setTimeout(r, 100));
    paypal.orders.set(p.external, { status: 'APPROVED' });
    const capture = svc.capturePaypal(p.session, p.user);
    capture.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 100));
    go();
    await expect(closing).resolves.toMatchObject({ status: 'CANCELLED' });
    await expect(capture).rejects.toMatchObject({ code: 'PAYMENT_EXPIRED' });
    expect(paypal.captures).toBe(0);
    expect((await one(`select count(*)::int as n from public.nx_purchase_claims`)).n).toBe(0);
  });

  it('asks how a payment being processed ended when its notice never came', async () => {
    const paid = { amount: 2500, amount_received: 2500, currency: 'usd', created: Math.floor(Date.now() / 1000) };
    const kinds: [string, any][] = [['succeeded', SOLD], ['canceled', FREE], ['requires_payment_method', FREE], ['processing', HELD]];
    const all = await Promise.all(kinds.map(([status]) => purchase('STRIPE', { status: 'PROCESSING', external: { ...paid, id: `pi-${status}`, status } })));
    await expect(round()).resolves.toEqual({ released: 0, paid: 0, waiting: 0, failed: 0 }); // too recent
    await pool.query(`update public.payments set processing_at = now() - interval '2 hours'`);
    await expect(round()).resolves.toEqual({ released: 2, paid: 1, waiting: 1, failed: 0 });
    for (const [i, p] of all.entries()) expect(await p.state()).toMatchObject(kinds[i][1]);
  });

  it('an old instance can neither renew nor release the claim another one took', async () => {
    const key = `job:${randomUUID()}`;
    const a = await db.claim(key, 30);
    expect(a).toBeTruthy();
    await pool.query(`update public.nx_purchase_claims set claimed_at = now() - interval '31 minutes' where claim_key = $1`, [key]);
    const b = await db.claim(key, 30);
    expect(b).toBeTruthy();
    await expect(db.renewClaim(key, a!)).resolves.toBeNull();
    await db.releaseClaim(key, a!);
    await expect(db.claim(key, 30)).resolves.toBeNull(); // C waits
    const renewed = await db.renewClaim(key, b!);
    await db.releaseClaim(key, renewed!);
    await expect(db.claim(key, 30)).resolves.toBeTruthy();
  });

  it('a coupon keeps counting while its expired purchase is not settled', async () => {
    const p = await purchase('STRIPE');
    const used = () => one(`select count(*)::int as n from public.promotion_code_reservations x where x.checkout_session_id = $1 and x.status = 'RESERVED' and ${RESERVED_IN_USE}`, [p.session]);
    await expect(used()).resolves.toEqual({ n: 1 });
    await round();
    await expect(used()).resolves.toEqual({ n: 0 });
  });

  it('the notice of a PayPal charge already returned is settled, not repeated', async () => {
    const closed: string[] = [];
    const s: any = Object.assign(service(), { receipt: async () => ({ id: 'r1', status: 'RECEIVED' }), closeReceipt: async (_: string, st: string) => { closed.push(st); } });
    const p = await purchase('PAYPAL');
    await round();
    const event = { id: 'e1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'cap-9', custom_id: p.payment, amount: { value: '25.00', currency_code: 'USD' } } };
    await expect(s.processPaypalEvent(event)).resolves.toEqual({ received: true });
    expect(closed).toEqual(['PROCESSED']);
    expect(paypal.refunds).toEqual(['cap-9']);
    expect(await p.state()).toMatchObject(FREE);
  });
});
