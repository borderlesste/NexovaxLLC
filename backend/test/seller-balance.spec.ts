import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { SellerBalanceService } from '../src/seller/seller-balance.service';
import { DEFAULT_SELLER_BALANCE, invalidSellerBalance, normalizeSellerBalance } from '../src/seller/seller-balance-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };

/** Fake DB: a store balance projection, already-used idempotency keys and the ledger lines written. */
function setup(bal: { available: string; receivable: string; version?: number }, cfg: Partial<typeof DEFAULT_SELLER_BALANCE> = {}, opts: { usedKeys?: string[]; dupReference?: boolean; creditPosts?: string } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('from public.seller_balance_projections') && sql.includes('for update'))
        return { available: bal.available, receivable: bal.receivable, version: bal.version ?? 7 };
      if (sql.includes('from public.seller_balance_projections')) return { pending: '0.00', available: bal.available, reserve: '0.00', receivable: bal.receivable };
      if (sql.includes('get_or_create_ledger_account')) return { id: `acc:${params[0]}` };
      if (sql.includes('where idempotency_key = $1')) return opts.usedKeys?.includes(params[0]) ? { id: 'old-batch' } : null;
      if (sql.includes("metadata->>'reference'")) return opts.dupReference ? { '?column?': 1 } : null;
      if (sql.includes('from public.sellers where id')) return { id: params[0] };
      if (sql.includes('insert into public.ledger_batches')) return opts.usedKeys?.includes(params[3]) ? null : { id: 'batch-1' };
      return null;
    }),
    many: jest.fn(async () => []),
    exec: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      // A posted credit adjustment raises the available balance the next read sees.
      if (sql.includes('post_ledger_batch') && opts.creditPosts) bal.available = opts.creditPosts;
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const settings: any = { currency: jest.fn(async () => 'USD'), get: jest.fn(async () => ({ ...DEFAULT_SELLER_BALANCE, ...cfg })) };
  const mail: any = { fire: jest.fn(), sellerBalanceAdjusted: jest.fn() };
  const entries = () => calls.filter((c) => c.sql.includes('add_ledger_entry'))
    .map((c) => [c.sql.includes("'DEBIT'") ? 'DEBIT' : c.sql.includes("'CREDIT'") ? 'CREDIT' : c.params[2], c.params[1], c.sql.includes("'DEBIT'") || c.sql.includes("'CREDIT'") ? c.params[2] : c.params[3]]);
  const batches = () => calls.filter((c) => c.sql.includes('insert into public.ledger_batches')).map((c) => c.params[0]);
  return { svc: new SellerBalanceService(db, settings, mail), entries, batches, mail };
}

describe('store debt recovery', () => {
  it('takes the debt from the available balance, never more than either', async () => {
    const a = setup({ available: '2.30', receivable: '7.70' });
    expect(await a.svc.recoverDebt('s1', 'USD', {} as any)).toBe(230n);
    expect(a.batches()).toEqual(['SELLER_DEBT_RECOVERY']);
    expect(a.entries()).toEqual([['DEBIT', 'acc:SELLER_AVAILABLE', '2.30'], ['CREDIT', 'acc:SELLER_RECEIVABLE', '2.30']]);
    const b = setup({ available: '50.00', receivable: '7.70' });
    expect(await b.svc.recoverDebt('s1', 'USD', {} as any)).toBe(770n);
    expect(b.entries()).toEqual([['DEBIT', 'acc:SELLER_AVAILABLE', '7.70'], ['CREDIT', 'acc:SELLER_RECEIVABLE', '7.70']]);
  });

  it('does nothing without debt, without available money, when the setting is off or the balance version was already netted', async () => {
    for (const s of [setup({ available: '10.00', receivable: '0' }), setup({ available: '0', receivable: '5.00' }), setup({ available: '10.00', receivable: '5.00' }, { autoRecoverDebt: false })]) {
      expect(await s.svc.recoverDebt('s1', 'USD', {} as any)).toBe(0n);
      expect(s.entries()).toEqual([]);
    }
    const again = setup({ available: '10.00', receivable: '5.00', version: 3 }, {}, { usedKeys: ['seller-debt-recovery:s1:USD:v3'] });
    expect(await again.svc.recoverDebt('s1', 'USD', {} as any)).toBe(0n);
    expect(again.entries()).toEqual([]);
  });
});

describe('manual balance adjustments', () => {
  const base = { amount: '10', reason: DEFAULT_SELLER_BALANCE.adjustmentReasons[0], note: 'Compensación por el paquete perdido', idempotencyKey: 'key-12345678' };

  it('a charge beyond the available balance becomes debt; the platform books the revenue', async () => {
    const s = setup({ available: '2.30', receivable: '0' });
    const r = await s.svc.adjust(ADMIN, 's1', { ...base, kind: 'DEBIT' });
    expect(r.debtCreated).toBe('7.70');
    expect(s.batches()).toEqual(['SELLER_BALANCE_ADJUSTMENT']);
    expect(s.entries()).toEqual([
      ['DEBIT', 'acc:SELLER_AVAILABLE', '2.30'], ['DEBIT', 'acc:SELLER_RECEIVABLE', '7.70'], ['CREDIT', 'acc:SELLER_ADJUSTMENT_REVENUE', '10.00'],
    ]);
    expect(s.mail.fire).toHaveBeenCalledTimes(1);
  });

  it('a credit is a platform expense and pays any debt first', async () => {
    const s = setup({ available: '0', receivable: '4.00' }, {}, { creditPosts: '10.00' });
    await s.svc.adjust(ADMIN, 's1', { ...base, kind: 'CREDIT' });
    expect(s.batches()).toEqual(['SELLER_BALANCE_ADJUSTMENT', 'SELLER_DEBT_RECOVERY']);
    expect(s.entries().slice(0, 2)).toEqual([['DEBIT', 'acc:SELLER_ADJUSTMENT_EXPENSE', '10.00'], ['CREDIT', 'acc:SELLER_AVAILABLE', '10.00']]);
  });

  it('a debt paid by transfer goes to the bank, needs a reference and never exceeds the debt', async () => {
    const s = setup({ available: '0', receivable: '7.70' });
    await s.svc.adjust(ADMIN, 's1', { ...base, kind: 'DEBT_PAYMENT', amount: '7.70', reason: '', reference: 'TRX-991' });
    expect(s.entries()).toEqual([['DEBIT', 'acc:BANK_CASH', '7.70'], ['CREDIT', 'acc:SELLER_RECEIVABLE', '7.70']]);
    await expect(setup({ available: '0', receivable: '7.70' }).svc.adjust(ADMIN, 's1', { ...base, kind: 'DEBT_PAYMENT', amount: '8', reason: '', reference: 'TRX-992' }))
      .rejects.toMatchObject({ code: 'DEBT_PAYMENT_EXCEEDS_DEBT' });
    await expect(setup({ available: '0', receivable: '7.70' }).svc.adjust(ADMIN, 's1', { ...base, kind: 'DEBT_PAYMENT', amount: '1', reason: '' }))
      .rejects.toMatchObject({ code: 'REFERENCE_REQUIRED' });
    await expect(setup({ available: '0', receivable: '7.70' }, {}, { dupReference: true }).svc.adjust(ADMIN, 's1', { ...base, kind: 'DEBT_PAYMENT', amount: '1', reason: '', reference: 'TRX-991' }))
      .rejects.toMatchObject({ code: 'DEBT_PAYMENT_DUPLICATE' });
  });

  it('requires a listed reason, a note for the store and respects the maximum', async () => {
    const s = () => setup({ available: '100', receivable: '0' }, { maxAdjustmentAmount: 50 });
    await expect(s().svc.adjust(ADMIN, 's1', { ...base, kind: 'CREDIT', reason: 'Porque sí' })).rejects.toMatchObject({ code: 'ADJUSTMENT_REASON_INVALID' });
    await expect(s().svc.adjust(ADMIN, 's1', { ...base, kind: 'CREDIT', note: 'corto' })).rejects.toMatchObject({ code: 'ADJUSTMENT_NOTE_REQUIRED' });
    await expect(s().svc.adjust(ADMIN, 's1', { ...base, kind: 'CREDIT', amount: '50.01' })).rejects.toMatchObject({ code: 'ADJUSTMENT_TOO_LARGE' });
  });

  it('a retried request (same idempotency key) posts nothing new and sends no second notice', async () => {
    const s = setup({ available: '100', receivable: '0' }, {}, { usedKeys: ['seller-adjustment:s1:key-12345678'] });
    const r = await s.svc.adjust(ADMIN, 's1', { ...base, kind: 'CREDIT' });
    expect(r.id).toBe('old-batch');
    expect(s.entries()).toEqual([]);
    expect(s.mail.fire).not.toHaveBeenCalled();
  });
});

describe('finance.seller_balance setting', () => {
  it('normalizes values and keeps at least one reason', () => {
    expect(normalizeSellerBalance({ maxAdjustmentAmount: 5_000_000, adjustmentReasons: [' A ', 'A', ''] })).toMatchObject({ maxAdjustmentAmount: 1_000_000, adjustmentReasons: ['A'], autoRecoverDebt: true });
    expect(normalizeSellerBalance({ adjustmentReasons: [] }).adjustmentReasons).toEqual(DEFAULT_SELLER_BALANCE.adjustmentReasons);
    expect(invalidSellerBalance({ maxAdjustmentAmount: 0 })).toBeTruthy();
    expect(invalidSellerBalance({ adjustmentReasons: ['  '] })).toBeTruthy();
    expect(invalidSellerBalance({ autoRecoverDebt: false, maxAdjustmentAmount: 100, adjustmentReasons: ['Otro'] })).toBeNull();
  });
});
