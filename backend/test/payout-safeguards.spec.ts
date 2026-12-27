import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { fileBlocker, DEFAULT_PAYOUT_FILES } from '../src/admin/payout-files';
import { DEFAULT_PAYOUT_BATCHES, invalidPayoutBatches, normalizePayoutBatches } from '../src/admin/payout-batch-settings';
import { PayoutBatchesService } from '../src/admin/payout-batches.service';
import { PayoutRemindersService, unpaidPayout } from '../src/admin/payout-reminders.service';
import { AdminService, type PayoutAction } from '../src/admin/admin.service';
import { AppError } from '../src/common/errors';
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

describe('paying a payout one by one («Iniciar pago»)', () => {
  /** The database's own rules (payout state machine and reserve), so the service is tested against what really happens. */
  const setup = (status: string, opts: { batch?: boolean; usedReference?: string; incident?: boolean } = {}) => {
    const w = { status, reserved: true, released: 0, paid: 0, attempt: null as null | { id: string; status: string; evidence: any; ref?: string } };
    const mails: any[] = [];
    const fail = (code: string) => { throw new AppError(code, code, 409); };
    const db: any = {
      // A failed action leaves nothing behind.
      tx: async (fn: (c: unknown) => unknown) => {
        const before = JSON.stringify(w);
        try { return await fn({}); } catch (e) { Object.assign(w, JSON.parse(before)); throw e; }
      },
      one: jest.fn(async (sql: string) => {
        if (sql.includes('from public.payouts where id')) { expect(sql).toContain('for update'); return { status: w.status, amount: '118.08' }; }
        if (sql.includes('begin_payout_processing')) {
          if (w.status !== 'APPROVED') fail('PAYOUT_MUST_BE_APPROVED_BEFORE_PROCESSING');
          if (opts.incident) fail('PAYOUT_BLOCKED_OPEN_INCIDENT');
          w.status = 'PROCESSING'; w.attempt = { id: 'a1', status: 'SUBMITTING', evidence: {} };
          return { id: 'a1' };
        }
        if (sql.includes('from public.payout_attempts')) return w.attempt && { id: w.attempt.id, status: w.attempt.status, started_by: w.attempt.evidence.started_by ?? null };
        return null;
      }),
      exec: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('approve_payout')) w.status = 'APPROVED';
        else if (sql.includes('update public.payout_attempts')) w.attempt!.evidence = JSON.parse(params[1]);
        else if (sql.includes('record_payout_provider_submission')) {
          if (params[2] === opts.usedReference) fail('DUPLICATE');
          Object.assign(w.attempt!, { status: 'SUBMITTED', ref: params[2], evidence: JSON.parse(params[3]) });
        } else if (sql.includes('confirm_payout_paid')) {
          if (opts.incident) fail('PAYOUT_BLOCKED_OPEN_INCIDENT');
          if (w.status !== 'PROCESSING') fail('PAYOUT_NOT_PROCESSING');
          w.status = 'PAID'; w.paid++;
        } else if (sql.includes('fail_payout_processing')) {
          if (w.status !== 'PROCESSING') fail('PAYOUT_NOT_PROCESSING');
          w.status = 'FAILED';
        } else if (sql.includes('cancel_payout')) {
          if (!['REQUESTED', 'APPROVAL_REQUIRED', 'APPROVED', 'FAILED'].includes(w.status)) fail('PAYOUT_CANNOT_BE_CANCELLED_IN_STATUS');
          w.status = 'CANCELLED'; if (w.reserved) { w.reserved = false; w.released++; }
        }
        return 1;
      }),
    };
    const mail = { fire: (fn: () => unknown) => fn(), payoutUpdated: (...a: any[]) => mails.push(a) };
    const svc: AdminService = Object.assign(Object.create(AdminService.prototype), { db, mail, payoutBatches: { activeBatchOf: async () => (opts.batch ? 'NXP-1' : null) } });
    const act = (action: PayoutAction, input: any = {}, admin = 'ana') =>
      svc.payoutAction({ id: admin } as any, 'p1', action, input).then(() => 'ok', (e) => e.getResponse?.().code ?? String(e));
    return { w, mails, act };
  };
  const notPaid = { reason: 'El banco devolvió la transferencia', confirmed: true };

  it('locks the payout, remembers who started it and then records the transfer once', async () => {
    const { w, mails, act } = setup('APPROVED');
    expect(await act('START')).toBe('ok');
    expect(w).toMatchObject({ status: 'PROCESSING', attempt: { evidence: { started_by: 'ana' } } });
    expect(mails).toEqual([]);
    expect(await act('MARK_PAID', { reference: 'TRF-1' })).toBe('ok');
    expect(w).toMatchObject({ status: 'PAID', paid: 1, released: 0, attempt: { ref: 'TRF-1', evidence: { started_by: 'ana', recorded_by: 'ana' } } });
    expect(mails).toEqual([['p1', 'MARK_PAID', 'TRF-1']]);
    expect(await act('MARK_PAID', { reference: 'TRF-2' })).toBe('PAYOUT_ALREADY_PAID');
    expect(await act('NOT_PAID', notPaid)).toBe('PAYOUT_ALREADY_PAID');
    expect(await act('CANCEL', { reason: 'cancelar' })).not.toBe('ok');
    expect(w).toMatchObject({ status: 'PAID', paid: 1, released: 0 });
  });

  it('lets only one administrator start it, and nobody reject it afterwards', async () => {
    const { w, act } = setup('APPROVED');
    expect(await act('START')).toBe('ok');
    expect(await act('START', {}, 'luis')).toBe('PAYOUT_ALREADY_STARTED');
    expect(await act('CANCEL', { reason: 'no procede' }, 'luis')).toBe('PAYOUT_ALREADY_STARTED');
    expect(w).toMatchObject({ status: 'PROCESSING', released: 0, attempt: { evidence: { started_by: 'ana' } } });
  });

  it.each(['APPROVAL_REQUIRED', 'APPROVED', 'CANCELLED', 'FAILED'])('never records a transfer that was not started (%s)', async (status) => {
    const { w, act } = setup(status);
    expect(await act('MARK_PAID', { reference: 'TRF-1' })).toBe('PAYOUT_NOT_STARTED');
    expect(await act('NOT_PAID', notPaid)).toBe('PAYOUT_NOT_STARTED');
    expect(w).toMatchObject({ status, paid: 0, released: 0 });
  });

  it.each(['APPROVAL_REQUIRED', 'CANCELLED', 'PAID', 'FAILED'])('starts only approved payouts (%s)', async (status) => {
    const { w, act } = setup(status);
    expect(await act('START')).toBe('PAYOUT_NOT_APPROVED');
    expect(w.status).toBe(status);
  });

  it('«No se pagó» needs the confirmation and a reason, and really returns the money, once', async () => {
    const { w, mails, act } = setup('APPROVED');
    await act('START');
    expect(await act('NOT_PAID', { reason: notPaid.reason })).toBe('NOT_PAID_CONFIRMATION_REQUIRED');
    expect(await act('NOT_PAID', { confirmed: true })).toBe('REASON_REQUIRED');
    expect(w).toMatchObject({ status: 'PROCESSING', released: 0 });
    expect(await act('NOT_PAID', notPaid)).toBe('ok');
    expect(w).toMatchObject({ status: 'CANCELLED', released: 1, paid: 0 });
    expect(mails).toEqual([['p1', 'FAIL', notPaid.reason]]);
    expect(await act('NOT_PAID', notPaid)).toBe('PAYOUT_NOT_STARTED');
    expect(await act('MARK_PAID', { reference: 'TRF-1' })).toBe('PAYOUT_NOT_STARTED');
    expect(w).toMatchObject({ released: 1, paid: 0 });
  });

  it('refuses a bank reference of another payout and keeps this one locked', async () => {
    const { w, act } = setup('APPROVED', { usedReference: 'TRF-9' });
    await act('START');
    expect(await act('MARK_PAID', { reference: 'TRF-9' })).toBe('PAYOUT_REFERENCE_USED');
    expect(w).toMatchObject({ status: 'PROCESSING', paid: 0, released: 0 });
  });

  it('stops before the transfer when the store has an open dispute or the payout is in a batch', async () => {
    const dispute = setup('APPROVED', { incident: true });
    expect(await dispute.act('START')).toBe('PAYOUT_BLOCKED_OPEN_INCIDENT');
    expect(dispute.w.status).toBe('APPROVED');
    const batch = setup('APPROVED', { batch: true });
    expect(await batch.act('START')).toBe('PAYOUT_IN_BATCH');
  });

  it('a dispute opened after the transfer keeps the payout locked instead of releasing it', async () => {
    const opts = { incident: false };
    const { w, act } = setup('APPROVED', opts);
    await act('START');
    opts.incident = true;
    expect(await act('MARK_PAID', { reference: 'TRF-1' })).toBe('PAYOUT_RECORD_BLOCKED');
    expect(w).toMatchObject({ status: 'PROCESSING', released: 0, attempt: { status: 'SUBMITTING' } });
  });
});
