import { localizeMessage } from '../src/common/i18n-errors';
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { randomBytes } from 'node:crypto';
import { config } from '../src/config';
import { PayoutBatchesService } from '../src/admin/payout-batches.service';
import { decrypt } from '../src/common/crypto';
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
    const year = new Date().getUTCFullYear(); // the numbers start again each year
    expect(r.batches.map((b) => [b.number, b.count])).toEqual([[`NXP-${year}-0001`, 10], [`NXP-${year}-0002`, 2]]);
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

  const paypal = (id: string, extra: any = {}) => ({ payout_id: id, id, number: `PO-${id}`, seller: 'S', amount: '10.00', method_code: 'PAYPAL', country_code: 'US', ct: null, external: `${id}@x.com`, metadata: { holder_name: 'Ana' }, payout_status: 'APPROVED', account_status: 'ACTIVE', verification: 'VERIFIED', ...extra });

  it('checks files without account data', async () => {
    const { svc } = setup({ items: [paypal('p1'), paypal('p2', { external: null })] });
    const r = await svc.checkFiles('b1');
    expect(r.ready).toBe(false);
    expect(r.excluded).toEqual([expect.objectContaining({ payoutId: 'p2', reason: 'DESTINATION_MISSING' })]);
    expect(JSON.stringify(r)).not.toContain('@x.com');
  });

  it('settles: paid except the failed ones, and tells each store', async () => {
    const { svc, calls, mail } = setup({ batchStatus: 'SENT', items: [{ payout_id: 'p1', amount: '10.00' }, { payout_id: 'p2', amount: '20.00' }] });
    await svc.settle(ADMIN, 'b1', { failed: [{ payoutId: 'p2', reason: 'Cuenta cerrada' }], failedConfirmed: true });
    expect(calls.filter((c) => c.sql.includes('confirm_payout_paid')).map((c) => c.params[0])).toEqual(['p1']);
    expect(calls.filter((c) => c.sql.includes('fail_payout_processing')).map((c) => c.params[0])).toEqual(['p2']);
    // Only the rejected one gives its money back, after being marked as failed.
    const back = calls.filter((c) => c.sql.includes('cancel_payout'));
    expect(back.map((c) => [c.params[0], c.params[2]])).toEqual([['p2', 'Cuenta cerrada']]);
    expect(calls.findIndex((c) => c.sql.includes('cancel_payout'))).toBeGreaterThan(calls.findIndex((c) => c.sql.includes('fail_payout_processing')));
    expect(mail.fire).toHaveBeenCalledTimes(2);
  });

  const mixed = () => [
    { payout_id: 'p1', amount: '10.00', number: 'PO-1', seller: 'Uno', disputed: false },
    { payout_id: 'p2', amount: '20.00', number: 'PO-2', seller: 'Dos', disputed: true },
  ];
  const did = (calls: any[], fn: string) => calls.filter((c) => c.sql.includes(fn)).map((c) => c.params[0]);

  it('a store with an open dispute stays locked in the batch and does not stop the others', async () => {
    const { svc, calls, mail } = setup({ batchStatus: 'SENT', items: mixed() });
    await svc.settle(ADMIN, 'b1', { bankReference: 'BR-1' });
    expect(did(calls, 'confirm_payout_paid')).toEqual(['p1']);
    expect([...did(calls, 'fail_payout_processing'), ...did(calls, 'cancel_payout')]).toEqual([]);
    expect(calls.some((c) => c.sql.includes("status = 'COMPLETED'"))).toBe(false);
    expect(mail.fire).toHaveBeenCalledTimes(1);
    // Once resolved, recording again pays only the one that was waiting and closes the batch.
    const later = setup({ batchStatus: 'SENT', items: [{ ...mixed()[1], disputed: false }] });
    await later.svc.settle(ADMIN, 'b1', {});
    expect(did(later.calls, 'confirm_payout_paid')).toEqual(['p2']);
    expect(later.calls.some((c) => c.sql.includes("status = 'COMPLETED'"))).toBe(true);
  });

  it('names the store when nothing can be recorded, and lets the bank rejection of a disputed one through', async () => {
    const only = setup({ batchStatus: 'SENT', items: [mixed()[1]] });
    const e: any = await only.svc.settle(ADMIN, 'b1', {}).catch((x) => x);
    expect(e.code).toBe('BATCH_STORE_DISPUTE');
    expect(e.message).toContain('PO-2 (Dos)');
    for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect(localizeMessage(e.message, l)).not.toBe(e.message);
    const { svc, calls } = setup({ batchStatus: 'SENT', items: mixed() });
    await svc.settle(ADMIN, 'b1', { failed: [{ payoutId: 'p2', reason: 'Cuenta cerrada' }], failedConfirmed: true });
    expect(did(calls, 'cancel_payout')).toEqual(['p2']);
    expect(calls.some((c) => c.sql.includes("status = 'COMPLETED'"))).toBe(true);
  });

  it('leaves stores with an open dispute out of new batches', async () => {
    const { svc } = setup({ rows: [po(1), po(2, '5.00', { disputed: true })] });
    const p = await svc.preview();
    expect(p.batches[0].count).toBe(1);
    expect(p.skipped.map((s) => s.reason)).toEqual(['STORE_DISPUTE']);
  });

  it('gives no money back without checking the bank, and never pays a rejected payout with a blank reason', async () => {
    for (const [input, code] of [
      [{ failed: [{ payoutId: 'p1', reason: 'Cuenta cerrada' }] }, 'NOT_PAID_CONFIRMATION_REQUIRED'],
      [{ failed: [{ payoutId: 'p1', reason: '  ' }], failedConfirmed: true }, 'REASON_REQUIRED'],
    ] as const) {
      const { svc, calls } = setup({ batchStatus: 'SENT', items: [{ payout_id: 'p1', amount: '10.00' }] });
      await expect(svc.settle(ADMIN, 'b1', input as any)).rejects.toMatchObject({ code });
      expect(calls.some((c) => /confirm_payout_paid|fail_payout_processing|cancel_payout/.test(c.sql))).toBe(false);
    }
  });

  it('only settles a sent batch and only payouts of that batch', async () => {
    await expect(setup({ batchStatus: 'OPEN' }).svc.settle(ADMIN, 'b1', {})).rejects.toMatchObject({ code: 'BATCH_NOT_SENT' });
    await expect(setup({ batchStatus: 'SENT', items: [{ payout_id: 'p1', amount: '1.00' }] }).svc.settle(ADMIN, 'b1', { failed: [{ payoutId: 'p9', reason: 'x' }], failedConfirmed: true })).rejects.toMatchObject({ code: 'PAYOUT_NOT_IN_BATCH' });
  });
});

/**
 * Export flow with a small in-memory database: what was downloaded is what gets marked as sent, the second
 * download gives the same bytes, nothing is released while its file is out (audit 2026-12-14).
 */
describe('PayoutBatchesService: immutable exports', () => {
  beforeAll(() => {
    (config as any).dataEncryptionKey = randomBytes(32).toString('base64');
  });

  type Item = { payout_id: string; status: string; active: boolean; country: string; email?: string; account?: string };
  function world(o: { items?: Item[]; batchStatus?: string; cfg?: any; counter?: number } = {}) {
    const st = {
      batch: { id: 'b1', number: 'NXP-2026-0001', status: o.batchStatus ?? 'OPEN', currency_code: 'USD', method_code: 'BANK_ACCOUNT' },
      items: (o.items ?? []).map((i) => ({ ...i })),
      payouts: new Map<string, string>(),
      exports: [] as any[],
      files: [] as any[],
      exItems: [] as any[],
      counter: o.counter ?? 0,
      locked: [] as string[],
      processing: [] as string[],
    };
    for (const i of st.items) st.payouts.set(i.payout_id, 'APPROVED');
    let seq = 0;
    const row = (i: Item) => ({
      id: i.payout_id, number: `PO-${i.payout_id}`, seller: 'Tienda', amount: '10.00', method_code: 'BANK_ACCOUNT', country_code: i.country, external: null, metadata: {},
      ct: require('../src/common/crypto').encrypt(JSON.stringify({ holder_name: 'Ana Diaz', account_number: i.account ?? '000123456789', routing_or_swift: '021000021', account_type: 'CHECKING' })),
      account_id: `a-${i.payout_id}`, account_status: 'ACTIVE', verification: 'VERIFIED', payout_status: st.payouts.get(i.payout_id),
    });
    const db: any = {
      one: jest.fn(async (sql: string, p: any[] = []) => {
        if (sql.includes('to_regclass')) return { ok: true };
        if (sql.includes('from public.nx_payout_batches where id = $1 for update')) {
          st.locked.push('batch');
          return { ...st.batch };
        }
        if (sql.includes('from public.nx_payout_batches b where id = $1')) return { ...st.batch };
        if (sql.includes('from public.nx_payout_batch_exports where batch_id = $1 and status in')) {
          const e = st.exports.find((x) => ['ACTIVE', 'SUBMITTED'].includes(x.status));
          return e ? { id: e.id, revision: e.revision, status: e.status } : null;
        }
        if (sql.includes('coalesce(max(revision)')) return { n: st.exports.length };
        if (sql.includes('insert into public.nx_payout_batch_exports')) {
          const e = { id: `e${st.exports.length + 1}`, revision: p[1], status: 'ACTIVE' };
          st.exports.push(e);
          return { id: e.id };
        }
        if (sql.includes('nx_payout_file_id_counters')) return { n: ++st.counter };
        if (sql.includes('insert into public.nx_payout_batch_export_files')) {
          const f = { id: `f${++seq}`, export_id: p[0], seq: p[2], format: p[3], country: p[4], count: p[6], total: p[7], filename: p[8], mime: p[9], bankFileId: p[10], sha256: p[11], bytes: p[12], ct: p[13], status: 'PENDING' };
          st.files.push(f);
          return { id: f.id };
        }
        if (sql.includes('count(*) filter')) {
          const fs = st.files.filter((f) => f.export_id === p[0]);
          return { pending: fs.filter((f) => f.status === 'PENDING').length, submitted: fs.filter((f) => f.status === 'SUBMITTED').length };
        }
        if (sql.includes('select status from public.payouts')) return { status: st.payouts.get(p[0]) };
        if (sql.includes("set status = 'REMOVED', active = false") && sql.includes('payout_id = $2')) {
          const it = st.items.find((i) => i.payout_id === p[1] && i.status === 'INCLUDED');
          if (!it) return null;
          it.status = 'REMOVED';
          it.active = false;
          return { id: 'x' };
        }
        if (sql.includes('begin_payout_processing')) {
          st.processing.push(p[0]);
          st.payouts.set(p[0], 'PROCESSING');
          return { id: `att-${p[0]}` };
        }
        return null;
      }),
      many: jest.fn(async (sql: string, p: any[] = []) => {
        if (sql.includes("where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at")) return st.items.filter((i) => i.status === 'INCLUDED').map(row);
        if (sql.includes("from public.nx_payout_batch_export_files where export_id = $1 and status <> 'VOIDED'"))
          return st.files.filter((f) => f.export_id === p[0] && f.status !== 'VOIDED');
        if (sql.includes('from public.nx_payout_batch_export_files where export_id = $1 order by seq')) return st.files.filter((f) => f.export_id === p[0]).map(({ ct, ...f }) => f);
        if (sql.includes('from public.nx_payout_batch_export_items e join public.payouts'))
          return st.exItems.filter((e) => e.export_id === p[0] && p[1].includes(e.file_id)).map((e) => {
            const it = st.items.find((i) => i.payout_id === e.payout_id && i.active);
            return { payout_id: e.payout_id, number: `PO-${e.payout_id}`, file_id: e.file_id, item_status: it?.status ?? null };
          });
        return [];
      }),
      exec: jest.fn(async (sql: string, p: any[] = []) => {
        if (sql.includes('insert into public.nx_payout_batch_export_items')) st.exItems.push({ export_id: p[0], file_id: p[1], payout_id: p[3] });
        if (sql.includes("set status = 'SUBMITTED', submitted_at")) st.files.find((f) => f.id === p[0])!.status = 'SUBMITTED';
        if (sql.includes("nx_payout_batch_exports set status = 'SUBMITTED'")) st.exports.find((e) => e.id === p[0])!.status = 'SUBMITTED';
        if (sql.includes("nx_payout_batches set status = 'SENT'")) st.batch.status = 'SENT';
        if (sql.includes("nx_payout_batch_export_files set status = 'VOIDED'") && sql.includes('where export_id = $1')) st.files.filter((f) => f.export_id === p[0] && f.status === 'PENDING').forEach((f) => (f.status = 'VOIDED'));
        if (sql.includes("nx_payout_batch_export_files set status = 'VOIDED'") && sql.includes('where id = $1')) st.files.find((f) => f.id === p[0])!.status = 'VOIDED';
        if (sql.includes('from public.nx_payout_batch_export_items e')) {
          const ids = st.exItems.filter((e) => e.file_id === p[1]).map((e) => e.payout_id);
          let n = 0;
          for (const it of st.items) if (ids.includes(it.payout_id) && it.status === 'INCLUDED') ((it.status = 'REMOVED'), (it.active = false), n++);
          return n;
        }
        if (sql.includes("nx_payout_batch_exports set status = 'VOIDED'")) st.exports.find((e) => e.id === p[0])!.status = 'VOIDED';
        return 1;
      }),
      tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
    };
    const cfg = { ...DEFAULT_PAYOUT_BATCHES, ...(o.cfg ?? {}) };
    cfg.files = normalizePayoutBatches({
      files: {
        countryFormats: [{ country: 'US', format: 'NACHA' }], otherCountries: 'NONE',
        nacha: { immediateDestination: '021000021', immediateDestinationName: 'BANK', immediateOrigin: '1123456789', immediateOriginName: 'NEXOVAX', companyName: 'NEXOVAX', companyId: '1123456789' },
        ...(o.cfg?.files ?? {}),
      },
    }).files;
    const settings: any = { get: jest.fn(async () => cfg) };
    const mail: any = { fire: jest.fn(), payoutUpdated: jest.fn() };
    return { svc: new PayoutBatchesService(db, settings, mail), st, cfg };
  }
  const A2: any = { ...ADMIN, aal: 'aal2' };
  const inc = (id: string, country = 'US'): Item => ({ payout_id: id, status: 'INCLUDED', active: true, country });

  it('issues the files once under the batch lock and gives the same bytes on every later download', async () => {
    const { svc, st, cfg } = world({ items: [inc('p1'), inc('p2')] });
    const a = await svc.file(A2, 'b1');
    expect(st.locked).toContain('batch');
    expect(a.files).toHaveLength(1);
    expect(a.files[0].bankFileId).toBe('A');
    expect(st.exItems.map((e) => e.payout_id).sort()).toEqual(['p1', 'p2']);
    expect(decrypt(st.files[0].ct)).toBe(a.files[0].content);
    // Settings change after the download: the stored file is what comes back.
    cfg.files.nacha.companyName = 'OTRA EMPRESA';
    const b = await svc.file(A2, 'b1');
    expect(b.exportId).toBe(a.exportId);
    expect(b.files[0].content).toBe(a.files[0].content);
    expect(b.files[0].sha256).toBe(a.files[0].sha256);
    expect(st.exports).toHaveLength(1);
    expect(st.counter).toBe(1);
  });

  it('will not issue files while a payout is left out (no partial downloads)', async () => {
    const { svc, st } = world({ items: [inc('p1'), inc('p2', 'DO')] });
    await expect(svc.file(A2, 'b1')).rejects.toMatchObject({ code: 'BATCH_HAS_EXCLUDED' });
    expect(st.exports).toHaveLength(0);
  });

  it('rechecks the payout and account when issuing', async () => {
    const { svc, st } = world({ items: [inc('p1'), inc('p2')] });
    st.payouts.set('p2', 'CANCELLED');
    await expect(svc.file(A2, 'b1')).rejects.toMatchObject({ code: 'BATCH_HAS_EXCLUDED' });
  });

  it('cannot mark as sent without the downloaded files, nor with old ones', async () => {
    const { svc, st } = world({ items: [inc('p1')] });
    await expect(svc.markSent(ADMIN, 'b1', {})).rejects.toMatchObject({ code: 'EXPORT_REQUIRED' });
    await svc.file(A2, 'b1');
    await expect(svc.markSent(ADMIN, 'b1', { exportId: 'e999' })).rejects.toMatchObject({ code: 'EXPORT_NOT_CURRENT' });
    expect(st.processing).toEqual([]);
  });

  it('only the payouts in the uploaded file go processing; the batch is SENT when every file is', async () => {
    const { svc, st } = world({ items: [inc('p1'), inc('p2', 'DE'), inc('p3')], cfg: { files: { countryFormats: [{ country: 'US', format: 'NACHA' }], otherCountries: 'CSV' } } });
    const ex = await svc.file(A2, 'b1');
    expect(ex.files.map((f) => f.format).sort()).toEqual(['CSV', 'NACHA']);
    const nacha = ex.files.find((f) => f.format === 'NACHA')!;
    const csv = ex.files.find((f) => f.format === 'CSV')!;
    await svc.markSent(ADMIN, 'b1', { exportId: ex.exportId, fileIds: [nacha.id] });
    expect(st.processing.sort()).toEqual(['p1', 'p3']);
    expect(st.batch.status).toBe('OPEN');
    await expect(svc.markSent(ADMIN, 'b1', { exportId: ex.exportId, fileIds: [nacha.id] })).rejects.toMatchObject({ code: 'FILE_NOT_PENDING' });
    await svc.markSent(ADMIN, 'b1', { exportId: ex.exportId, fileIds: [csv.id] });
    expect(st.processing.sort()).toEqual(['p1', 'p2', 'p3']);
    expect(st.batch.status).toBe('SENT');
  });

  it('a downloaded payout cannot be removed nor the batch cancelled until its files are voided', async () => {
    const { svc, st } = world({ items: [inc('p1'), inc('p2')] });
    const ex = await svc.file(A2, 'b1');
    await expect(svc.removeItem(ADMIN, 'b1', 'p2')).rejects.toMatchObject({ code: 'EXPORT_ACTIVE' });
    await expect(svc.cancel(ADMIN, 'b1', 'motivo suficiente')).rejects.toMatchObject({ code: 'EXPORT_ACTIVE' });
    await expect(svc.voidExport({ ...ADMIN, aal: 'aal1' }, 'b1', ex.exportId, { reason: 'No se subió al banco' })).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    await svc.voidExport(A2, 'b1', ex.exportId, { reason: 'No se subió al banco' });
    expect(st.exports[0].status).toBe('VOIDED');
    await svc.removeItem(ADMIN, 'b1', 'p2');
    expect(st.items.find((i) => i.payout_id === 'p2')!.status).toBe('REMOVED');
    // The next download is a new revision with a new NACHA file id (never reused).
    const again = await svc.file(A2, 'b1');
    expect(again.revision).toBe(2);
    expect(again.files[0].bankFileId).toBe('B');
    expect(again.files[0].filename).toContain('-r2-');
  });

  it('after part of the files went to the bank, a file not uploaded is voided alone and its payouts leave the batch', async () => {
    const { svc, st } = world({ items: [inc('p1'), inc('p2', 'DE')], cfg: { files: { countryFormats: [{ country: 'US', format: 'NACHA' }], otherCountries: 'CSV' } } });
    const ex = await svc.file(A2, 'b1');
    const nacha = ex.files.find((f) => f.format === 'NACHA')!;
    const csv = ex.files.find((f) => f.format === 'CSV')!;
    await svc.markSent(ADMIN, 'b1', { exportId: ex.exportId, fileIds: [nacha.id] });
    await expect(svc.voidExport(A2, 'b1', ex.exportId, { fileId: nacha.id, reason: 'No se subió al banco' })).rejects.toMatchObject({ code: 'FILE_NOT_PENDING' });
    await svc.voidExport(A2, 'b1', ex.exportId, { fileId: csv.id, reason: 'No se subió al banco' });
    expect(st.items.find((i) => i.payout_id === 'p2')).toMatchObject({ status: 'REMOVED', active: false });
    expect(st.items.find((i) => i.payout_id === 'p1')).toMatchObject({ status: 'INCLUDED' });
    expect(st.batch.status).toBe('SENT');
    expect(st.processing).toEqual(['p1']);
  });

  it('a batch sent before exports existed is not rebuilt', async () => {
    const { svc } = world({ items: [inc('p1')], batchStatus: 'SENT' });
    await expect(svc.file(A2, 'b1')).rejects.toMatchObject({ code: 'EXPORT_MISSING' });
  });

  it('stops when the 36 NACHA file ids of the day are used', async () => {
    const { svc, st } = world({ items: [inc('p1')], counter: 36 });
    await expect(svc.file(A2, 'b1')).rejects.toMatchObject({ code: 'NACHA_FILE_IDS_EXHAUSTED' });
    expect(st.counter).toBe(37);
  });

  it('asks for the second factor before giving the files', async () => {
    const { svc } = world({ items: [inc('p1')] });
    await expect(svc.file({ ...ADMIN, aal: 'aal1' }, 'b1')).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
  });
});

describe('payment settings need the second factor to be weakened', () => {
  const { AdminService } = require('../src/admin/admin.service');
  const check = (aal: string, patch: any, current: any = {}) =>
    (AdminService.prototype as any).requireAal2ForSensitive.call(
      { settings: { get: async (k: string) => (k in current ? current[k] : k === 'finance.payout_batches' ? DEFAULT_PAYOUT_BATCHES : true) } },
      { ...ADMIN, aal },
      patch,
    );
  it('an aal1 session cannot turn off the download code or change payout files', async () => {
    const off = normalizePayoutBatches({ ...DEFAULT_PAYOUT_BATCHES, files: { ...DEFAULT_PAYOUT_BATCHES.files, requireMfa: false } });
    await expect(check('aal1', { 'finance.payout_batches': off })).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    await expect(check('aal1', { 'features.mfa_staff_required': false })).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    await expect(check('aal2', { 'finance.payout_batches': off })).resolves.toBeUndefined();
  });
  it('saving unchanged values or turning controls on does not ask for it', async () => {
    await expect(check('aal1', { 'finance.payout_batches': DEFAULT_PAYOUT_BATCHES })).resolves.toBeUndefined();
    await expect(check('aal1', { 'features.mfa_staff_required': true })).resolves.toBeUndefined();
    await expect(check('aal1', { 'features.mfa_staff_required': false }, { 'features.mfa_staff_required': false })).resolves.toBeUndefined();
  });
});
