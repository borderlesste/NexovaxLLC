import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { ProcessorPayoutsService } from '../src/payments/processor-payouts.service';
import { DEFAULT_SECURITY_CONTROLS } from '../src/common/security-controls';

// Stripe payouts: DEBIT BANK_CASH / CREDIT PROCESSOR_CLEARING once per payout, reversed if the bank returns it.
function setup(payouts: any[], booked: string[] = []) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db: any = {
    one: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      if (sql.includes('idempotency_key = $1')) return booked.includes(params[0]) ? { '?column?': 1 } : null;
      if (sql.includes('get_or_create_ledger_account')) return { id: sql.includes("'BANK_CASH'") ? 'bank' : 'clearing' };
      return { id: 'batch-1' };
    }),
    exec: jest.fn(async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return 1; }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const list = jest.fn(() => ({ autoPagingEach: async (cb: (p: any) => void) => payouts.forEach(cb) }));
  const stripe: any = { enabled: true, environment: 'LIVE', api: { payouts: { list } } };
  const settings: any = { currency: jest.fn(async () => 'USD'), get: jest.fn(async () => DEFAULT_SECURITY_CONTROLS) };
  const entries = () => calls.filter((c) => c.sql.includes('add_ledger_entry')).map((c) => [c.sql.includes("'DEBIT'") ? 'DEBIT' : 'CREDIT', c.params[1], c.params[2]]);
  return { svc: new ProcessorPayoutsService(db, stripe, settings), calls, entries, list };
}

describe('Stripe payouts', () => {
  it('books a paid payout from processor clearing to the bank, keyed by the payout id', async () => {
    const { svc, calls, entries, list } = setup([{ id: 'po_1', status: 'paid', amount: 12345, currency: 'usd', arrival_date: 1 }]);
    expect(await svc.syncStripePayouts()).toEqual({ booked: 1, reversed: 0, skipped: 0 });
    expect((list.mock.calls[0] as any[])[0].created.gte).toBeGreaterThan(Date.now() / 1000 - 31 * 86400);
    expect(calls.find((c) => c.sql.includes('insert into public.ledger_batches'))!.params.slice(0, 3)).toEqual(['PROCESSOR_PAYOUT', 'USD', 'stripe-payout:po_1']);
    expect(entries()).toEqual([['DEBIT', 'bank', '123.45'], ['CREDIT', 'clearing', '123.45']]);
  });

  it('never books the same payout twice, and ignores ones still in transit', async () => {
    const { svc, entries } = setup([{ id: 'po_1', status: 'paid', amount: 100, currency: 'usd' }, { id: 'po_2', status: 'in_transit', amount: 100, currency: 'usd' }], ['stripe-payout:po_1']);
    expect(await svc.syncStripePayouts()).toEqual({ booked: 0, reversed: 0, skipped: 0 });
    expect(entries()).toEqual([]);
  });

  it('reverses a booked payout the bank returned, and ignores a failed one never booked', async () => {
    const r = setup([{ id: 'po_1', status: 'failed', amount: 500, currency: 'usd' }], ['stripe-payout:po_1']);
    expect(await r.svc.syncStripePayouts()).toEqual({ booked: 0, reversed: 1, skipped: 0 });
    expect(r.entries()).toEqual([['DEBIT', 'clearing', '5.00'], ['CREDIT', 'bank', '5.00']]);
    const n = setup([{ id: 'po_2', status: 'failed', amount: 500, currency: 'usd' }]);
    expect(await n.svc.syncStripePayouts()).toEqual({ booked: 0, reversed: 0, skipped: 0 });
  });

  it('skips payouts in another currency', async () => {
    const { svc, entries } = setup([{ id: 'po_1', status: 'paid', amount: 100, currency: 'eur' }]);
    expect(await svc.syncStripePayouts()).toEqual({ booked: 0, reversed: 0, skipped: 1 });
    expect(entries()).toEqual([]);
  });
});
