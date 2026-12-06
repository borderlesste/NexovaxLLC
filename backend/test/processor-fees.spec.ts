import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { ProcessorFeesService } from '../src/payments/processor-fees.service';

// Stripe/PayPal fees: booked from the provider's settlement evidence, once, per environment.
function setup(opts: { stripe?: any; paypal?: any; rows?: any[] }) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db: any = {
    many: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return opts.rows ?? []; }),
    one: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return { id: 'bt-1' }; }),
    exec: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return 1; }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const stripe: any = { enabled: true, environment: 'LIVE', api: { charges: { retrieve: jest.fn(async () => opts.stripe) } }, ...(opts.stripe === undefined ? { enabled: false } : {}) };
  const paypal: any = { enabled: opts.paypal !== undefined, environment: 'LIVE', getCapture: jest.fn(async () => opts.paypal) };
  return { svc: new ProcessorFeesService(db, stripe, paypal), calls, db };
}

const stripeRow = { payment_id: 'p1', charge_id: 'c1', provider: 'STRIPE', external_charge_id: 'ch_1', currency: 'USD' };
const paypalRow = { payment_id: 'p2', charge_id: 'c2', provider: 'PAYPAL', external_charge_id: 'CAP1', currency: 'USD' };

describe('processor fees', () => {
  it('does nothing when no provider is configured', async () => {
    const { svc, db } = setup({});
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 0 });
    expect(db.many).not.toHaveBeenCalled();
  });

  it('only looks at charges of the environment the keys can read', async () => {
    const { svc, calls } = setup({ stripe: { balance_transaction: null }, rows: [] });
    await svc.syncPending();
    expect(calls[0].params).toEqual([['STRIPE:LIVE']]);
  });

  it('books the Stripe balance transaction fee and posts it to the ledger', async () => {
    const { svc, calls } = setup({
      rows: [stripeRow],
      stripe: { balance_transaction: { id: 'txn_1', amount: 16000, fee: 494, net: 15506, currency: 'usd', status: 'available', available_on: 1, created: 1, fee_details: [{ type: 'stripe_fee', amount: 494, currency: 'usd' }] } },
    });
    expect(await svc.syncPending()).toEqual({ recorded: 1, waiting: 0 });
    const rec = calls.find((c) => c.sql.includes('record_payment_balance_transaction'))!;
    expect(rec.params.slice(0, 7)).toEqual(['p1', 'c1', 'txn_1', '160.00', '4.94', '155.06', 'USD']);
    const post = calls.find((c) => c.sql.includes('post_processor_fee_balance_transaction_to_ledger'))!;
    expect(post.params[1]).toBe('processor-fee:bt-1');
  });

  it('waits while Stripe has no balance transaction yet', async () => {
    const { svc, db } = setup({ rows: [stripeRow], stripe: { balance_transaction: null } });
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 1 });
    expect(db.tx).not.toHaveBeenCalled();
  });

  it('never books a fee settled in another currency', async () => {
    const { svc, db } = setup({ rows: [stripeRow], stripe: { balance_transaction: { id: 'txn_2', amount: 100, fee: 3, net: 97, currency: 'eur' } } });
    expect(await svc.syncPending()).toEqual({ recorded: 0, waiting: 1 });
    expect(db.tx).not.toHaveBeenCalled();
  });

  it('books the PayPal fee with net = gross - fee', async () => {
    const { svc, calls } = setup({
      rows: [paypalRow],
      paypal: { status: 'COMPLETED', seller_receivable_breakdown: { gross_amount: { value: '50.00', currency_code: 'USD' }, paypal_fee: { value: '2.24', currency_code: 'USD' }, net_amount: { value: '47.76', currency_code: 'USD' } } },
    });
    expect(await svc.syncPending()).toEqual({ recorded: 1, waiting: 0 });
    const rec = calls.find((c) => c.sql.includes('record_payment_balance_transaction'))!;
    expect(rec.params.slice(0, 7)).toEqual(['p2', 'c2', 'paypal-capture:CAP1', '50.00', '2.24', '47.76', 'USD']);
  });
});
