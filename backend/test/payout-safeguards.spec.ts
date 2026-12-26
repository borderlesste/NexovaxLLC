import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { fileBlocker, DEFAULT_PAYOUT_FILES } from '../src/admin/payout-files';
import { DEFAULT_PAYOUT_BATCHES, invalidPayoutBatches, normalizePayoutBatches } from '../src/admin/payout-batch-settings';
import { PayoutBatchesService } from '../src/admin/payout-batches.service';
import { PayoutRemindersService, unpaidPayout } from '../src/admin/payout-reminders.service';
import { SellerService } from '../src/seller/seller.service';
import { localizeMessage } from '../src/common/i18n-errors';

const DAY = 86_400_000;

describe('a store cancelling its own payout', () => {
  const cancel = async (status: string | null) => {
    const ran: string[] = [];
    const db = {
      tx: (fn: (c: unknown) => unknown) => fn({}),
      one: jest.fn(async (sql: string) => {
        ran.push(sql);
        return status ? { status } : null;
      }),
      exec: jest.fn(async (sql: string) => { ran.push(sql); return 1; }),
    };
    const svc: SellerService = Object.assign(Object.create(SellerService.prototype), { db });
    const error = await svc.cancelPayout({ id: 'owner' } as any, 'seller', 'payout').then(() => null, (e) => e);
    return { error, released: ran.some((s) => s.includes('cancel_payout')), locked: ran[0].includes('for update') };
  };

  it.each(['REQUESTED', 'APPROVAL_REQUIRED'])('works while finance has not approved it (%s)', async (status) => {
    expect(await cancel(status)).toEqual({ error: null, released: true, locked: true });
  });

  it.each(['APPROVED', 'PROCESSING', 'PAID', 'FAILED'])('never gives the money back once it is %s', async (status) => {
    const r = await cancel(status);
    expect(r.error.getResponse()).toMatchObject({ code: 'PAYOUT_ALREADY_APPROVED' });
    expect(r.released).toBe(false);
  });

  it('is harmless when repeated and hides payouts of other stores', async () => {
    expect(await cancel('CANCELLED')).toMatchObject({ error: null, released: false });
    expect((await cancel(null)).error.message).toBe('Retiro no encontrado.');
  });
});

describe('batches whose bank file could not be made', () => {
  const row = (i: number, extra: any = {}) => ({
    id: `p${i}`, number: `PO-${i}`, amount: '118.08', currency: 'USD', method: 'BANK_ACCOUNT', requestedAt: new Date(2026, 11, i), status: 'APPROVAL_REQUIRED',
    sellerId: `s${i}`, seller: `Tienda ${i}`, accountId: `a${i}`, accountLabel: 'Banco', accountLast4: '1234', accountStatus: 'ACTIVE', verification: 'VERIFIED', accountCountry: 'US', ...extra,
  });
  const setup = (rows: any[], files: any = DEFAULT_PAYOUT_FILES) => {
    const ran: string[] = [];
    const db: any = {
      one: jest.fn(async (sql: string) => {
        ran.push(sql);
        if (sql.includes('to_regclass')) return { ok: true };
        if (sql.includes('nx_payout_batch_counters')) return { n: 1 };
        if (sql.includes('insert into public.nx_payout_batches')) return { id: 'b1' };
        return null;
      }),
      many: jest.fn(async () => rows.map((r) => ({ ...r }))),
      exec: jest.fn(async (sql: string) => { ran.push(sql); return 1; }),
      tx: (fn: (c: unknown) => unknown) => fn({}),
    };
    const settings: any = { get: async () => ({ ...DEFAULT_PAYOUT_BATCHES, approvePendingOnBuild: true, files }) };
    return { svc: new PayoutBatchesService(db, settings, {} as any), ran };
  };

  it('are not created: the payout stays payable one by one and is not approved either', async () => {
    const { svc, ran } = setup([row(1)]);
    await expect(svc.build({ id: 'admin', roles: ['ADMIN'] } as any, {} as any)).rejects.toMatchObject({ response: { code: 'PAYOUT_FILE_SETUP_MISSING' } });
    expect(ran.some((s) => /approve_payout|insert into public\.nx_payout_batch/.test(s))).toBe(false);
  });

  it('say in the preview which company data is missing', async () => {
    const p = await setup([row(1)]).svc.preview({} as any);
    expect(p.batches).toHaveLength(0);
    expect(p.skipped[0]).toMatchObject({ reason: 'FILE_SETUP_MISSING', format: 'NACHA' });
    expect(p.skipped[0].missing).toContain('companyId');
  });

  it('do not stop payouts whose file can be made', async () => {
    const p = await setup([row(1), row(2, { accountCountry: 'DO' })]).svc.preview({} as any);
    expect(p.batches[0].payouts.map((x: any) => x.number)).toEqual(['PO-2']);
    expect(p.skipped.map((x: any) => x.number)).toEqual(['PO-1']);
  });

  it('leave out accounts whose country has no format', () => {
    const files = { ...DEFAULT_PAYOUT_FILES, otherCountries: 'NONE' } as any;
    expect(fileBlocker({ method: 'BANK_ACCOUNT', country: 'DO' }, 'USD', files)).toMatchObject({ reason: 'NO_FILE_FORMAT' });
    expect(fileBlocker({ method: 'PAYPAL', country: 'DO' }, 'USD', files)).toBeNull();
  });
});

describe('approved payouts nobody paid', () => {
  const now = Date.UTC(2026, 11, 26, 14);
  const approved = (days: number) => ({ status: 'APPROVED', approvedAt: new Date(now - days * DAY) });

  it('are overdue from the days set in admin, and 0 turns the alert off', () => {
    expect(unpaidPayout(approved(1), 2, now)).toEqual({ days: 1, overdue: false });
    expect(unpaidPayout(approved(2), 2, now)).toEqual({ days: 2, overdue: true });
    expect(unpaidPayout(approved(12), 0, now)).toEqual({ days: 12, overdue: false });
    expect(unpaidPayout({ ...approved(12), status: 'PAID' }, 2, now)).toBeNull();
  });

  const remind = async (days: number, unpaidAlertDays = 2) => {
    const notify = jest.fn(async (..._a: any[]) => undefined);
    const db: any = { many: jest.fn(async (sql: string) => (sql.includes('from public.payouts')
      ? [{ id: 'p1', number: 'PO-1', seller: 'Tienda', amount: '118.08', currency: 'USD', ...approved(days) }] : [{ id: 'a1' }, { id: 'a2' }])) };
    const n = await new PayoutRemindersService(db, { get: async () => ({ unpaidAlertDays }) } as any, { notify } as any).remindUnpaid(now);
    return { n, db, sent: notify.mock.calls };
  };

  it('are notified to every administrator, once per period', async () => {
    const a = await remind(12);
    expect(a.n).toBe(1);
    expect(a.sent.map((c) => c[0])).toEqual(['a1', 'a2']);
    expect(a.sent[0][1]).toMatchObject({ url: '/admin/solicitudes?stage=approved&q=PO-1' });
    const key = (r: typeof a) => r.sent[0][1].dedupeKey;
    expect(key(await remind(13))).toBe(key(a));
    expect(key(await remind(14))).not.toBe(key(a));
  });

  it('send nothing when the alert is off', async () => {
    const r = await remind(12, 0);
    expect(r.n).toBe(0);
    expect(r.db.many).not.toHaveBeenCalled();
  });

  it('keep the days setting inside its limits', () => {
    expect(normalizePayoutBatches({}).unpaidAlertDays).toBe(DEFAULT_PAYOUT_BATCHES.unpaidAlertDays);
    expect(normalizePayoutBatches({ unpaidAlertDays: 0 }).unpaidAlertDays).toBe(0);
    expect(invalidPayoutBatches({ unpaidAlertDays: '' })).toMatch(/entre 0 y 60/);
    const msg = invalidPayoutBatches({ unpaidAlertDays: 61 })!;
    for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect(localizeMessage(msg, l)).not.toBe(msg);
    expect(invalidPayoutBatches({ unpaidAlertDays: 5 })).toBeNull();
  });
});
