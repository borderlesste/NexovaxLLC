// Stripe: a repeated or concurrent notification of the same payment must produce one order, one
// capture in the ledger and one sale allocation; a payment only ever gets one PaymentIntent per key.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/checkout/sale-ledger', () => ({ postSaleAllocation: jest.fn(async () => 'allocation') }));

import { postSaleAllocation } from '../src/checkout/sale-ledger';
import { PaymentsService } from '../src/payments/payments.service';
import { StripeService } from '../src/payments/stripe.service';

const PAYMENT = '11111111-2222-4333-8444-555555555555';

/** In-memory payments + webhook receipts. `tx` runs one at a time, like the row lock `for update`. */
function harness(opts: { expected?: string } = {}) {
  const payment = { id: PAYMENT, status: 'REQUIRES_ACTION', order_id: null as string | null, expected: opts.expected ?? '25.00', currency: 'USD' };
  const receipts = new Map<string, { id: string; status: string; attempts: number }>();
  const calls = { confirm: 0, ledger: 0 };
  let queue: Promise<unknown> = Promise.resolve();

  const db = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('insert into public.integration_webhook_receipts')) {
        const key = `${params[0]}:${params[1]}`;
        const r = receipts.get(key);
        if (r) { r.attempts += 1; return { id: r.id, status: r.status }; }
        const row = { id: `receipt-${receipts.size + 1}`, status: 'VALIDATED', attempts: 0 };
        receipts.set(key, row);
        return { id: row.id, status: row.status };
      }
      if (sql.includes('from public.payments p') && sql.includes('p.provider_code = $2')) {
        if (params[2] !== 'LIVE' || params[3] !== 'pi_1') return null;
        return { id: payment.id, status: payment.status, customer_id: 'buyer', checkout_session_id: 'checkout' };
      }
      if (sql.includes('from public.payments p where p.id = $1 for update')) {
        return { id: payment.id, status: payment.status, order_id: payment.order_id, amount: payment.expected, currency_code: payment.currency, intent_id: 'intent' };
      }
      if (sql.includes('confirm_payment_capture')) {
        calls.confirm += 1;
        payment.status = 'PAID';
        payment.order_id = 'order-1';
        return { order_id: payment.order_id };
      }
      return null;
    }),
    many: jest.fn(async () => []),
    exec: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('post_payment_capture_to_ledger')) calls.ledger += 1;
      if (sql.includes('update public.integration_webhook_receipts set status')) {
        for (const r of receipts.values()) if (r.id === params[0]) r.status = params[1];
      }
      return 1;
    }),
    tx: jest.fn((run: (c: object) => Promise<unknown>) => {
      const next = queue.then(() => run({}));
      queue = next.catch(() => undefined);
      return next;
    }),
  };
  const stripe = { constructEvent: jest.fn((raw: Buffer) => JSON.parse(raw.toString('utf8'))) };
  const mail = { fire: jest.fn(), orderConfirmed: jest.fn() };
  const cards = { recordFromIntent: jest.fn(async () => undefined) };
  const stripeTax = { fire: jest.fn() };
  const svc = new PaymentsService(db as any, stripe as any, {} as any, mail as any, cards as any, {} as any, {} as any, stripeTax as any, {} as any);

  const succeeded = (eventId: string, amountCents = 2500, livemode = true, intentId = 'pi_1') => Buffer.from(JSON.stringify({
    id: eventId, type: 'payment_intent.succeeded', livemode, created: 1765900000,
    data: { object: { id: intentId, amount_received: amountCents, currency: 'usd', latest_charge: 'ch_1', metadata: { payment_id: PAYMENT } } },
  }));
  const deliver = (raw: Buffer) => svc.handleStripeWebhook(raw, 'signature');
  return { svc, db, payment, receipts, calls, mail, stripeTax, succeeded, deliver };
}

describe('Stripe webhook idempotency', () => {
  beforeEach(() => (postSaleAllocation as jest.Mock).mockClear());

  it('applies a repeated delivery of the same event once (one order, one ledger capture)', async () => {
    const h = harness();
    await expect(h.deliver(h.succeeded('evt_1'))).resolves.toEqual({ received: true });
    await expect(h.deliver(h.succeeded('evt_1'))).resolves.toEqual({ received: true, duplicate: true });
    expect(h.payment.status).toBe('PAID');
    expect(h.calls).toEqual({ confirm: 1, ledger: 1 });
    expect(postSaleAllocation).toHaveBeenCalledTimes(1);
    expect(h.mail.fire).toHaveBeenCalledTimes(1);
    expect(h.stripeTax.fire).toHaveBeenCalledTimes(1);
    expect([...h.receipts.values()]).toEqual([{ id: 'receipt-1', status: 'PROCESSED', attempts: 1 }]);
  });

  it('two copies of the same event arriving at the same time still post one capture', async () => {
    const h = harness();
    const both = await Promise.all([h.deliver(h.succeeded('evt_1')), h.deliver(h.succeeded('evt_1'))]);
    expect(both.every((r) => r.received)).toBe(true);
    expect(h.calls).toEqual({ confirm: 1, ledger: 1 });
    expect(postSaleAllocation).toHaveBeenCalledTimes(1);
    expect(h.mail.fire).toHaveBeenCalledTimes(1);
  });

  it('a different event for a payment already paid returns the same order without posting again', async () => {
    const h = harness();
    await h.deliver(h.succeeded('evt_1'));
    await expect(h.deliver(h.succeeded('evt_2'))).resolves.toEqual({ received: true });
    await expect(h.svc.finalize(PAYMENT, { externalChargeId: 'ch_1', amount: '25.00', currency: 'USD' } as any, null)).resolves.toBe('order-1');
    expect(h.calls).toEqual({ confirm: 1, ledger: 1 });
    expect(h.mail.fire).toHaveBeenCalledTimes(1);
  });

  it('ignores a test-mode event or a foreign PaymentIntent that carries a live payment id', async () => {
    const h = harness();
    await expect(h.deliver(h.succeeded('evt_test', 2500, false))).resolves.toEqual({ received: true, ignored: true });
    await expect(h.deliver(h.succeeded('evt_other', 2500, true, 'pi_other'))).resolves.toEqual({ received: true, ignored: true });
    expect(h.calls).toEqual({ confirm: 0, ledger: 0 });
    expect(h.payment.status).toBe('REQUIRES_ACTION');
  });

  it('refuses a charge that does not match the order total and posts nothing', async () => {
    const h = harness();
    await expect(h.deliver(h.succeeded('evt_1', 2499))).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_MISMATCH' });
    expect(h.calls).toEqual({ confirm: 0, ledger: 0 });
    expect(h.payment.status).toBe('REQUIRES_ACTION');
    expect([...h.receipts.values()][0].status).toBe('FAILED');
  });

  it('a failed delivery is processed when Stripe retries it, once', async () => {
    const h = harness();
    (h.db.one as jest.Mock).mockImplementationOnce(async () => { throw new Error('network'); });
    await expect(h.deliver(h.succeeded('evt_1'))).rejects.toThrow('network');
    expect(h.receipts.size).toBe(0);
    await expect(h.deliver(h.succeeded('evt_1'))).resolves.toEqual({ received: true });
    await expect(h.deliver(h.succeeded('evt_1'))).resolves.toEqual({ received: true, duplicate: true });
    expect(h.calls).toEqual({ confirm: 1, ledger: 1 });
  });
});

describe('Stripe PaymentIntent creation', () => {
  it('uses one idempotency key per payment, so a retried request cannot create a second charge', async () => {
    const create = jest.fn(async () => ({ id: 'pi_1' }));
    const svc = new StripeService();
    Object.defineProperty(svc, 'stripe', { get: () => ({ paymentIntents: { create } }) });
    const input = { amount: '25.00', currency: 'USD', paymentId: PAYMENT, checkoutId: 'checkout', description: 'Pedido' };
    await svc.createIntent(input);
    await svc.createIntent(input);
    await svc.createIntent({ ...input, paymentId: 'other-payment' });
    const keys = create.mock.calls.map((c: any[]) => c[1].idempotencyKey);
    expect(keys).toEqual([`nx-pi-${PAYMENT}`, `nx-pi-${PAYMENT}`, 'nx-pi-other-payment']);
    expect((create.mock.calls[0] as any[])[0]).toMatchObject({ amount: 2500, currency: 'usd', metadata: { payment_id: PAYMENT } });
  });
});
