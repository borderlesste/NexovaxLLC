import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { PayoutBatchesService } from '../src/admin/payout-batches.service';
import { DEFAULT_PAYOUT_BATCHES, invalidPayoutBatches, normalizePayoutBatches, planBatches } from '../src/admin/payout-batch-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const po = (i: number, amount = '100.00', extra: any = {}) => ({
  id: `p${i}`, number: `PO-${i}`, amount, currency: 'USD', method: 'BANK_ACCOUNT', requestedAt: new Date(2026, 11, 1, 0, i), status: 'APPROVED',
  sellerId: `s${i}`, seller: `Tienda ${i}`, accountId: `a${i}`, accountLabel: 'Banco', accountLast4: '1234', accountStatus: 'ACTIVE', verification: 'VERIFIED', ...extra,
});

describe('planBatches', () => {
  it('cuts 23 payouts into 10 + 10 + 3, oldest first', () => {
    const rows = Array.from({ length: 23 }, (_, i) => po(23 - i));
    const plan = planBatches(rows, { maxPayoutsPerBatch: 10, maxAmountPerBatch: 0 });
    expect(plan.map((b) => b.items.length)).toEqual([10, 10, 3]);
    expect(plan[0].items[0].id).toBe('p1');
    expect(plan[0].total).toBe('1000.00');
  });

  it('respects the amount limit and isolates a payout larger than it', () => {
    const rows = [po(1, '400.00'), po(2, '400.00'), po(3, '300.00'), po(4, '1500.00'), po(5, '0.10')];
    const plan = planBatches(rows, { maxPayoutsPerBatch: 10, maxAmountPerBatch: 1000 });
    expect(plan.map((b) => b.items.map((i) => i.id))).toEqual([['p1', 'p2'], ['p3'], ['p4'], ['p5']]);
    expect(plan.map((b) => b.oversize)).toEqual([false, false, true, false]);
    expect(plan[0].total).toBe('800.00');
  });

  it('keeps currencies and methods apart', () => {
    const rows = [po(1), po(2, '5.00', { method: 'PAYPAL' }), po(3, '5.00', { currency: 'EUR' }), po(4)];
    const plan = planBatches(rows, { maxPayoutsPerBatch: 10, maxAmountPerBatch: 0 });
    expect(plan).toHaveLength(3);
    expect(plan.find((b) => b.method === 'BANK_ACCOUNT' && b.currency === 'USD')!.items).toHaveLength(2);
  });
});

describe('payout batch settings', () => {
  it('defaults to 10 per batch, no amount limit', () => {
    expect(normalizePayoutBatches({})).toEqual(DEFAULT_PAYOUT_BATCHES);
    expect(DEFAULT_PAYOUT_BATCHES.maxPayoutsPerBatch).toBe(10);
    expect(normalizePayoutBatches({ maxPayoutsPerBatch: 9999, maxAmountPerBatch: -5, numberPrefix: 'x y' })).toMatchObject({ maxPayoutsPerBatch: 500, maxAmountPerBatch: 0, numberPrefix: 'NXP' });
  });
  it('rejects bad values', () => {
    expect(invalidPayoutBatches({ maxPayoutsPerBatch: 0 })).toMatch(/entre 1 y 500/);
    expect(invalidPayoutBatches({ maxAmountPerBatch: -1 })).toMatch(/0 \(sin límite\)/);
    expect(invalidPayoutBatches({ maxPayoutsPerBatch: 25, maxAmountPerBatch: 5000 })).toBeNull();
  });
});

function setup(o: { rows?: any[]; cfg?: any; batchStatus?: string; items?: any[] } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  let counter = 0;
  let ids = 0;
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('to_regclass')) return { ok: true };
      if (sql.includes('nx_payout_batch_counters')) return { n: ++counter };
      if (sql.includes('insert into public.nx_payout_batches')) return { id: `b${++ids}` };
      if (sql.includes('from public.nx_payout_batches where id = $1 for update')) return { id: 'b1', number: 'NXP-2026-0001', status: o.batchStatus ?? 'OPEN', currency_code: 'USD', method_code: 'BANK_ACCOUNT' };
      if (sql.includes('from public.nx_payout_batches b where id = $1')) return { id: 'b1', number: 'NXP-2026-0001', status: o.batchStatus ?? 'OPEN' };
      if (sql.includes('from public.nx_payout_batches where id = $1')) return { number: 'NXP-2026-0001', status: o.batchStatus ?? 'OPEN', currency_code: 'USD', method_code: 'PAYPAL' };
      if (sql.includes('select status from public.payouts')) return { status: 'APPROVED' };
      if (sql.includes('begin_payout_processing')) return { id: `att-${params[0]}` };
      if (sql.includes('from public.payout_attempts')) return { id: `att-${params[0]}` };
      return null;
    }),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('where p.status = any($1::text[])')) return (o.rows ?? []).map((r) => ({ ...r }));
      if (sql.includes("i.status = 'INCLUDED'")) return o.items ?? [];
      return [];
    }),
    exec: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_PAYOUT_BATCHES, ...(o.cfg ?? {}) })) };
  const mail: any = { fire: jest.fn(), payoutUpdated: jest.fn() };
  return { svc: new PayoutBatchesService(db, settings, mail), calls, mail };
}

describe('PayoutBatchesService', () => {
  it('builds batches of the configured size and skips payouts that cannot go', async () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => po(i + 1)),
      po(20, '10.00', { verification: 'PENDING' }),
      po(21, '10.00', { status: 'APPROVAL_REQUIRED' }),
      po(22, '10.00', { accountId: null }),
    ];
    const { svc, calls } = setup({ rows });
    const preview = await svc.preview();
    expect(preview.batches.map((b) => b.count)).toEqual([10, 2]);
    expect(preview.skipped.map((s) => s.reason).sort()).toEqual(['ACCOUNT_NOT_VERIFIED', 'NO_ACCOUNT', 'PENDING_APPROVAL']);
    const r = await svc.build(ADMIN);
    expect(r.batches.map((b) => [b.number, b.count])).toEqual([['NXP-2026-0001', 10], ['NXP-2026-0002', 2]]);
    expect(calls.filter((c) => c.sql.includes('insert into public.nx_payout_batch_items'))).toHaveLength(12);
    expect(calls.some((c) => c.sql.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('approve_payout'))).toBe(false);
  });

  it('approves pending payouts on build when the setting says so', async () => {
    const { svc, calls } = setup({ rows: [po(1), po(2, '5.00', { status: 'APPROVAL_REQUIRED' })], cfg: { approvePendingOnBuild: true } });
    const r = await svc.build(ADMIN);
    expect(r.batches[0].count).toBe(2);
    expect(calls.filter((c) => c.sql.includes('approve_payout')).map((c) => c.params[0])).toEqual(['p2']);
  });

  it('refuses to build when nothing is ready or the feature is off', async () => {
    await expect(setup({ rows: [] }).svc.build(ADMIN)).rejects.toMatchObject({ code: 'NO_PAYOUTS_READY' });
    await expect(setup({ rows: [po(1)], cfg: { enabled: false } }).svc.build(ADMIN)).rejects.toMatchObject({ code: 'PAYOUT_BATCHES_DISABLED' });
  });

  const paypal = (id: string, extra: any = {}) => ({ payout_id: id, id, number: `PO-${id}`, seller: 'S', amount: '10.00', method_code: 'PAYPAL', country_code: 'US', ct: null, external: `${id}@x.com`, metadata: { holder_name: 'Ana' }, ...extra });

  it('marks sent: every payout starts processing with the batch reference', async () => {
    const { svc, calls } = setup({ items: [paypal('p1', { number: 'PO-1' }), paypal('p2', { number: 'PO-2' })] });
    await svc.markSent(ADMIN, 'b1', 'ACH-55');
    expect(calls.filter((c) => c.sql.includes('begin_payout_processing'))).toHaveLength(2);
    expect(calls.find((c) => c.sql.includes('record_payout_provider_submission'))!.params[2]).toBe('NXP-2026-0001/PO-1');
    expect(calls.some((c) => c.sql.includes("status = 'SENT'"))).toBe(true);
  });

  it('will not mark sent while a payout cannot go into a bank file', async () => {
    const { svc, calls } = setup({ items: [paypal('p1'), paypal('p2', { external: null })] });
    await expect(svc.markSent(ADMIN, 'b1')).rejects.toMatchObject({ code: 'BATCH_HAS_EXCLUDED' });
    expect(calls.some((c) => c.sql.includes('begin_payout_processing'))).toBe(false);
  });

  it('asks for the second factor before giving the files, and audits the download', async () => {
    const { svc, calls } = setup({ items: [paypal('p1')] });
    await expect(svc.file({ ...ADMIN, aal: 'aal1' }, 'b1')).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    const r = await svc.file({ ...ADMIN, aal: 'aal2' }, 'b1');
    expect(r.files).toHaveLength(1);
    expect(r.files[0].content).toContain('p1@x.com');
    const audit = calls.find((c) => c.sql.includes('record_audit_event'))!;
    expect(audit.params[1]).toBe('PAYOUT.BATCH.FILE_DOWNLOADED');
    expect(audit.params[3]).not.toContain('p1@x.com');
  });

  it('checks files without account data', async () => {
    const { svc } = setup({ items: [paypal('p1'), paypal('p2', { external: null })] });
    const r = await svc.checkFiles('b1');
    expect(r.ready).toBe(false);
    expect(r.excluded).toEqual([expect.objectContaining({ payoutId: 'p2', reason: 'DESTINATION_MISSING' })]);
    expect(JSON.stringify(r)).not.toContain('@x.com');
  });

  it('settles: paid except the failed ones, and tells each store', async () => {
    const { svc, calls, mail } = setup({ batchStatus: 'SENT', items: [{ payout_id: 'p1', amount: '10.00' }, { payout_id: 'p2', amount: '20.00' }] });
    await svc.settle(ADMIN, 'b1', { failed: [{ payoutId: 'p2', reason: 'Cuenta cerrada' }] });
    expect(calls.filter((c) => c.sql.includes('confirm_payout_paid')).map((c) => c.params[0])).toEqual(['p1']);
    expect(calls.filter((c) => c.sql.includes('fail_payout_processing')).map((c) => c.params[0])).toEqual(['p2']);
    expect(mail.fire).toHaveBeenCalledTimes(2);
  });

  it('only settles a sent batch and only payouts of that batch', async () => {
    await expect(setup({ batchStatus: 'OPEN' }).svc.settle(ADMIN, 'b1', {})).rejects.toMatchObject({ code: 'BATCH_NOT_SENT' });
    await expect(setup({ batchStatus: 'SENT', items: [{ payout_id: 'p1', amount: '1.00' }] }).svc.settle(ADMIN, 'b1', { failed: [{ payoutId: 'p9', reason: 'x' }] })).rejects.toMatchObject({ code: 'PAYOUT_NOT_IN_BATCH' });
  });
});
