import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { ProcessorFeesService, nextDelayMinutes } from '../src/payments/processor-fees.service';
import { DEFAULT_SECURITY_CONTROLS } from '../src/common/security-controls';

// Stripe/PayPal fees: booked from the provider's settlement evidence, once, per environment; a charge
// that can't be booked yet is rescheduled (never blocks the batch) and one that needs a person is parked.
function setup(opts: { stripe?: any; paypal?: any; rows?: any[]; failTx?: boolean; controls?: any }) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db: any = {
    many: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return opts.rows ?? []; }),
    one: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return { id: 'bt-1' }; }),
    exec: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return 1; }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => { if (opts.failTx) throw new Error('ledger down'); return fn({}); }),
  };
  const stripe: any = {
    enabled: true, environment: 'LIVE',
    api: { charges: { retrieve: jest.fn(async () => opts.stripe) } },
    retrieveIntent: jest.fn(async () => ({ latest_charge: opts.stripe })),
    ...(opts.stripe === undefined ? { enabled: false } : {}),
  };
  const paypal: any = { enabled: opts.paypal !== undefined, environment: 'LIVE', getCapture: jest.fn(async () => opts.paypal) };
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_SECURITY_CONTROLS, ...(opts.controls ?? {}) })) };
  const marks = () => calls.filter((c) => c.sql.includes('processor_fee_sync (payment_charge_id')).map((c) => ({ status: c.params[1], attempts: c.params[2], next: c.params[3], error: c.params[4] }));
  return { svc: new ProcessorFeesService(db, stripe, paypal, settings, { enabled: false } as any), calls, db, stripe, marks };
}

const stripeRow = { payment_id: 'p1', charge_id: 'c1', provider: 'STRIPE', external_charge_id: 'ch_1', currency: 'USD', attempts: 0 };
const paypalRow = { payment_id: 'p2', charge_id: 'c2', provider: 'PAYPAL', external_charge_id: 'CAP1', currency: 'USD', attempts: 0 };
const stripeBt = { id: 'txn_1', amount: 16000, fee: 494, net: 15506, currency: 'usd', status: 'available', available_on: 1, created: 1, fee_details: [{ type: 'stripe_fee', amount: 494, currency: 'usd' }] };
const pp = (b: any) => ({ status: 'COMPLETED', seller_receivable_breakdown: b });

describe('processor fees', () => {
  it('does nothing when no provider is configured', async () => {
    const { svc, db } = setup({});
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 0, review: 0, failed: 0 });
    expect(db.many).not.toHaveBeenCalled();
  });

  it('only picks due charges of the readable environment, never-tried first, with the configured batch size', async () => {
    const { svc, calls } = setup({ stripe: { balance_transaction: null }, rows: [], controls: { processorFeeBatchSize: 40 } });
    await svc.syncPending();
    expect(calls[0].params).toEqual([['STRIPE:LIVE'], 40]);
    expect(calls[0].sql).toContain(`coalesce(s.status, 'PENDING') = 'PENDING'`);
    expect(calls[0].sql).toContain('s.next_attempt_at <= now()');
    expect(calls[0].sql).toContain('order by s.next_attempt_at asc nulls first');
  });

  it('books the Stripe balance transaction fee, posts it to the ledger and marks the charge done in the same transaction', async () => {
    const { svc, calls, marks } = setup({ rows: [stripeRow], stripe: { balance_transaction: stripeBt } });
    expect(await svc.syncPending()).toEqual({ recorded: 1, waiting: 0, review: 0, failed: 0 });
    const rec = calls.find((c) => c.sql.includes('record_payment_balance_transaction'))!;
    expect(rec.params.slice(0, 7)).toEqual(['p1', 'c1', 'txn_1', '160.00', '4.94', '155.06', 'USD']);
    const post = calls.find((c) => c.sql.includes('post_processor_fee_balance_transaction_to_ledger'))!;
    expect(post.params[1]).toBe('processor-fee:bt-1');
    expect(marks()).toEqual([{ status: 'DONE', attempts: 1, next: null, error: null }]);
  });

  it('resolves a PaymentIntent id to its latest charge instead of calling the charges API with it', async () => {
    const { svc, stripe } = setup({ rows: [{ ...stripeRow, external_charge_id: 'pi_1' }], stripe: { balance_transaction: stripeBt } });
    expect((await svc.syncPending()).recorded).toBe(1);
    expect(stripe.retrieveIntent).toHaveBeenCalledWith('pi_1');
    expect(stripe.api.charges.retrieve).not.toHaveBeenCalled();
  });

  it('reschedules a charge Stripe has not settled yet instead of picking it again next run', async () => {
    const { svc, db, marks } = setup({ rows: [stripeRow], stripe: { balance_transaction: null } });
    const before = Date.now();
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 1, review: 0, failed: 0 });
    expect(db.tx).not.toHaveBeenCalled();
    const [m] = marks();
    expect(m.status).toBe('PENDING');
    expect(m.attempts).toBe(1);
    expect((m.next as Date).getTime()).toBeGreaterThanOrEqual(before + 60 * 60_000);
  });

  it('keeps going through the batch when one lookup fails, and reschedules the failed one', async () => {
    const { svc, stripe, marks } = setup({ rows: [stripeRow, { ...stripeRow, payment_id: 'p3', charge_id: 'c3', external_charge_id: 'ch_3' }], stripe: { balance_transaction: stripeBt } });
    stripe.api.charges.retrieve.mockRejectedValueOnce(new Error('No such charge'));
    expect(await svc.syncPending()).toEqual({ recorded: 1, waiting: 0, review: 0, failed: 1 });
    expect(marks().map((m) => m.status)).toEqual(['PENDING', 'DONE']);
    expect(String(marks()[0].error)).toContain('No such charge');
  });

  it('rolls back and reschedules when booking fails after the lookup', async () => {
    const { svc, marks } = setup({ rows: [stripeRow], stripe: { balance_transaction: stripeBt }, failTx: true });
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 0, review: 0, failed: 1 });
    expect(marks()[0].status).toBe('PENDING');
  });

  it('sends a charge to manual review after the configured number of attempts', async () => {
    const { svc, marks } = setup({ rows: [{ ...stripeRow, attempts: 11 }], stripe: { balance_transaction: null } });
    expect((await svc.syncPending()).review).toBe(1);
    expect(marks()[0]).toMatchObject({ status: 'MANUAL_REVIEW', attempts: 12, next: null });
  });

  it('never books a fee settled in another currency: manual review with the exchange rate', async () => {
    const { svc, db, marks } = setup({ rows: [stripeRow], stripe: { balance_transaction: { ...stripeBt, currency: 'eur', exchange_rate: 0.92 } } });
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 0, review: 1, failed: 0 });
    expect(db.tx).not.toHaveBeenCalled();
    expect(marks()[0].status).toBe('MANUAL_REVIEW');
    expect(String(marks()[0].error)).toContain('0.92');
  });

  it('books the PayPal fee with net = gross - fee', async () => {
    const { svc, calls } = setup({ rows: [paypalRow], paypal: pp({ gross_amount: { value: '50.00', currency_code: 'USD' }, paypal_fee: { value: '2.24', currency_code: 'USD' }, net_amount: { value: '47.76', currency_code: 'USD' } }) });
    expect((await svc.syncPending()).recorded).toBe(1);
    const rec = calls.find((c) => c.sql.includes('record_payment_balance_transaction'))!;
    expect(rec.params.slice(0, 7)).toEqual(['p2', 'c2', 'paypal-capture:CAP1', '50.00', '2.24', '47.76', 'USD']);
  });

  it('never reads a missing PayPal fee as zero', async () => {
    const { svc, db, marks } = setup({ rows: [paypalRow], paypal: pp({ gross_amount: { value: '50.00', currency_code: 'USD' }, net_amount: { value: '50.00', currency_code: 'USD' } }) });
    expect((await svc.syncPending()).waiting).toBe(1);
    expect(db.tx).not.toHaveBeenCalled();
    expect(String(marks()[0].error)).toContain('PAYPAL_FEE_MISSING');
  });

  it('books a PayPal fee explicitly reported as zero', async () => {
    const { svc } = setup({ rows: [paypalRow], paypal: pp({ gross_amount: { value: '50.00', currency_code: 'USD' }, paypal_fee: { value: '0.00', currency_code: 'USD' }, net_amount: { value: '50.00', currency_code: 'USD' } }) });
    expect((await svc.syncPending()).recorded).toBe(1);
  });

  it('parks PayPal amounts that do not add up or were converted', async () => {
    const off = setup({ rows: [paypalRow], paypal: pp({ gross_amount: { value: '50.00', currency_code: 'USD' }, paypal_fee: { value: '2.24', currency_code: 'USD' }, net_amount: { value: '47.00', currency_code: 'USD' } }) });
    expect((await off.svc.syncPending()).review).toBe(1);
    const fx = setup({ rows: [paypalRow], paypal: pp({ gross_amount: { value: '50.00', currency_code: 'USD' }, paypal_fee: { value: '2.00', currency_code: 'EUR' } }) });
    expect((await fx.svc.syncPending()).review).toBe(1);
    expect(off.db.tx).not.toHaveBeenCalled();
    expect(fx.db.tx).not.toHaveBeenCalled();
  });

  it('backs off: retry, 2×, 4×… at most a day', () => {
    expect([1, 2, 3, 4, 10].map((n) => nextDelayMinutes(60, n))).toEqual([60, 120, 240, 480, 1440]);
  });
});
