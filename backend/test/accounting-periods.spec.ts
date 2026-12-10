import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { DEFAULT_PERIOD_CLOSE, invalidPeriodClose, normalizePeriodClose } from '../src/admin/period-close-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const ROWS = [
  { code: 'PROCESSOR_CLEARING', class: 'ASSET', side: 'DEBIT', description: null, currency: 'USD', opening: '0.00', debits: '100.00', credits: '0.00', closing: '100.00', batches: 1 },
  { code: 'SELLER_PENDING', class: 'LIABILITY', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '0.00', credits: '90.00', closing: '-90.00', batches: 1 },
  { code: 'PLATFORM_COMMISSION_REVENUE', class: 'REVENUE', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '0.00', credits: '10.00', closing: '-10.00', batches: 1 },
];

function setup(o: { rows?: any[]; period?: any; earlier?: string[]; ended?: boolean; later?: string | null } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const end = o.ended === false ? new Date(Date.now() + 86_400_000) : new Date('2026-12-01T05:00:00Z');
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('at time zone $2 as s')) return { s: new Date('2026-11-01T04:00:00Z'), e: end, now: '2026-12' };
      if (sql.includes('from public.nx_accounting_periods where period_month = ')) return o.period ?? null;
      if (sql.includes("status = 'DRAFT'")) return { n: 0 };
      if (sql.includes('period_month > ')) return o.later ? { m: o.later } : null;
      return null;
    }),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('ledger_account_definitions')) return JSON.parse(JSON.stringify(o.rows ?? ROWS));
      if (sql.includes('select distinct to_char')) return (o.earlier ?? []).map((month) => ({ month }));
      return [];
    }),
    exec: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 0 })) };
  return { svc: new AccountingPeriodsService(db, settings), calls };
}

describe('period close settings', () => {
  it('normalizes and validates', () => {
    expect(normalizePeriodClose(null)).toEqual(DEFAULT_PERIOD_CLOSE);
    expect(normalizePeriodClose({ timeZone: 'Mars/Base', closeAfterDays: 99 })).toMatchObject({ timeZone: 'America/New_York', closeAfterDays: 60 });
    expect(invalidPeriodClose({ timeZone: 'Mars/Base' })).toMatch(/Zona horaria/);
    expect(invalidPeriodClose({ closeAfterDays: 61 })).toMatch(/días de espera/);
    expect(invalidPeriodClose({ timeZone: 'America/Santo_Domingo', closeAfterDays: 3 })).toBeNull();
  });
});

describe('trial balance and close', () => {
  it('adds up debits, credits and debit/credit balances', async () => {
    const tb = await setup().svc.trialBalance('2026-11');
    const usd = tb.currencies[0];
    expect(usd).toMatchObject({ debits: '100.00', credits: '100.00', closingDebit: '100.00', closingCredit: '100.00', result: '10.00', balanced: true });
    expect(tb.rows.map((r) => r.class)).toEqual(['ASSET', 'LIABILITY', 'REVENUE']);
    expect(tb.checks.canClose).toBe(true);
  });

  it('refuses an unbalanced month, an unfinished month and open earlier months', async () => {
    const bad = ROWS.map((r) => (r.code === 'SELLER_PENDING' ? { ...r, credits: '80.00', closing: '-80.00' } : r));
    await expect(setup({ rows: bad }).svc.close(ADMIN, '2026-11')).rejects.toMatchObject({ response: { code: 'PERIOD_UNBALANCED' } });
    await expect(setup({ ended: false }).svc.close(ADMIN, '2026-11')).rejects.toMatchObject({ response: { code: 'PERIOD_NOT_ENDED' } });
    await expect(setup({ earlier: ['2026-10'] }).svc.close(ADMIN, '2026-11')).rejects.toMatchObject({ response: { code: 'PERIOD_EARLIER_OPEN' } });
  });

  it('closes with a snapshot and an audit event', async () => {
    const { svc, calls } = setup();
    await svc.close(ADMIN, '2026-11', 'Revisado');
    const ins = calls.find((c) => c.sql.includes('insert into public.nx_accounting_periods'))!;
    expect(ins.params[0]).toBe('2026-11');
    expect(JSON.parse(ins.params[6]).currencies[0].balanced).toBe(true);
    expect(calls.some((c) => c.sql.includes('record_audit_event') && c.params[1] === 'FINANCE.PERIOD.CLOSED')).toBe(true);
  });

  it('reopens only the latest closed month and needs a reason', async () => {
    await expect(setup({ period: { status: 'CLOSED' } }).svc.reopen(ADMIN, '2026-11', 'corto')).rejects.toMatchObject({ response: { code: 'PERIOD_REOPEN_NOTE_REQUIRED' } });
    await expect(setup({ period: { status: 'CLOSED' }, later: '2026-12' }).svc.reopen(ADMIN, '2026-11', 'Falta una comisión de Stripe')).rejects.toMatchObject({ response: { code: 'PERIOD_LATER_CLOSED' } });
  });

  it('shows differences between the snapshot and the live ledger', async () => {
    const snapshot = { rows: ROWS.map((r) => (r.code === 'PROCESSOR_CLEARING' ? { ...r, closing: '90.00' } : r)), currencies: [], computedAt: 'x' };
    const tb = await setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } }).svc.trialBalance('2026-11');
    expect(tb.differences).toEqual([{ code: 'PROCESSOR_CLEARING', currency: 'USD', snapshot: '90.00', live: '100.00' }]);
  });
});
