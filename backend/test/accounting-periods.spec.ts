import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';
import { config } from '../src/config';
import { realBatch } from '../src/common/live-orders';
import { DEFAULT_PERIOD_CLOSE, invalidPeriodClose, normalizePeriodClose } from '../src/admin/period-close-settings';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const ROWS = [
  { code: 'PROCESSOR_CLEARING', class: 'ASSET', side: 'DEBIT', description: null, currency: 'USD', opening: '0.00', debits: '100.00', credits: '0.00', closing: '100.00', batches: 1 },
  { code: 'SELLER_PENDING', class: 'LIABILITY', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '0.00', credits: '90.00', closing: '-90.00', batches: 1 },
  { code: 'PLATFORM_COMMISSION_REVENUE', class: 'REVENUE', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '0.00', credits: '10.00', closing: '-10.00', batches: 1 },
];

function setup(o: { rows?: any[]; period?: any; earlier?: string[]; ended?: boolean; later?: string | null; requireSequential?: boolean } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const end = o.ended === false ? new Date(Date.now() + 86_400_000) : new Date('2026-12-01T05:00:00Z');
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('at time zone $2 as s')) return { s: new Date('2026-11-01T04:00:00Z'), e: end, now: '2026-12' };
      if (sql.includes('from public.nx_accounting_periods where period_month = ')) return o.period ? { starts_at: new Date('2026-11-01T04:00:00Z'), ends_at: end, ...o.period } : null;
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
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 0, requireSequential: o.requireSequential ?? DEFAULT_PERIOD_CLOSE.requireSequential })) };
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
    await expect(setup({ period: { status: 'CLOSED' }, later: '2026-12', requireSequential: false }).svc.reopen(ADMIN, '2026-11', 'Falta una comisión de Stripe')).rejects.toMatchObject({ response: { code: 'PERIOD_LATER_CLOSED' } });
  });
  it('uses read committed before period locks', async () => {
    const close = setup();
    await close.svc.close(ADMIN, '2026-11', 'Revisado');
    expect(close.calls[0].sql).toBe('set transaction isolation level read committed');
    expect(close.calls[1].sql).toContain('pg_advisory_xact_lock');
    const reopen = setup({ period: { status: 'CLOSED' }, later: '2026-12' });
    await expect(reopen.svc.reopen(ADMIN, '2026-11', 'Falta una comision de Stripe')).rejects.toMatchObject({ response: { code: 'PERIOD_LATER_CLOSED' } });
    expect(reopen.calls[0].sql).toBe('set transaction isolation level read committed');
    expect(reopen.calls[1].sql).toContain('pg_advisory_xact_lock');
  });
  it('shows differences between the snapshot and the live ledger', async () => {
    const snapshot = { comparisonCriteria: { version: 1, excludeTestOrdersEffective: false }, rows: ROWS.map((r) => (r.code === 'PROCESSOR_CLEARING' ? { ...r, closing: '90.00' } : r)), currencies: [], computedAt: 'x' };
    const tb = await setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } }).svc.trialBalance('2026-11');
    expect(tb.differences).toEqual([{ code: 'PROCESSOR_CLEARING', currency: 'USD', snapshot: '90.00', live: '100.00' }]);
  });
});
it.each([true, false])('uses the saved effective filter %s', async (effective) => {
  const snapshot = { rows: ROWS, comparisonCriteria: { version: 1, excludeTestOrdersEffective: effective } };
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } });
  jest.spyOn(svc as any, 'cfg').mockResolvedValue({ ...DEFAULT_PERIOD_CLOSE, excludeTestOrders: !effective, closeAfterDays: 0 });
  const filter = jest.spyOn(svc as any, 'live');
  const result = await svc.trialBalance('2026-11');
  expect(result.comparisonAvailable).toBe(true);
  expect(filter).toHaveBeenCalledWith(expect.objectContaining({ excludeTestOrders: !effective }), effective);
  expect(filter.mock.results[0].value.includes('public.payments')).toBe(effective);
  expect(result.differences).toEqual([]);
  });
it.each([{ rows: ROWS }, { rows: ROWS, comparisonCriteria: { version: 2, excludeTestOrdersEffective: true } }, { rows: [null], comparisonCriteria: { version: 1, excludeTestOrdersEffective: true } }, { rows: ROWS, comparisonCriteria: { version: 1, excludeTestOrdersEffective: 'true' } }])('does not compare legacy or invalid snapshots', async (snapshot) => {
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } });
  const result = await svc.trialBalance('2026-11');
  expect(result.comparisonAvailable).toBe(false);
  expect(result.differences).toEqual([]);
});
it('reports a new row with credits even when its closing balance is zero', () => {
  const { svc } = setup();
  const row = { code: 'NEW', currency: 'USD', opening: '10.00', debits: '0.00', credits: '10.00', closing: '0.00' };
  expect((svc as any).diff([], [row])).toEqual([{ code: 'NEW', currency: 'USD', snapshot: '0.00', live: '0.00' }]);
  expect((svc as any).diff([], [{ ...row, opening: '0.00', credits: '0.00' }])).toEqual([]);
  });
it('uses the saved bounds for a closed month', async () => {
  const start = new Date('2026-11-01T03:00:00Z');
  const end = new Date('2026-12-01T04:00:00Z');
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', starts_at: start, ends_at: end } });
  const compute = jest.spyOn(svc as any, 'compute');
  const result = await svc.trialBalance('2026-11');
  expect(compute.mock.calls[0].slice(0, 2)).toEqual([start, end]);
  expect([result.from, result.to]).toEqual([start, end]);
  });
it.each([['closing', 'not-money'], ['debits', ''], ['credits', '1.2.3']])(
  'does not compare a versioned snapshot with malformed %s', async (field, value) => {
    const snapshot = { comparisonCriteria: { version: 1, excludeTestOrdersEffective: true }, rows: [{ ...ROWS[0], [field]: value }, ...ROWS.slice(1)] };
    const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } });
    const result = await svc.trialBalance('2026-11');
    expect(result.comparisonAvailable).toBe(false);
    expect(result.differences).toEqual([]);
  },
);
it('distinguishes currency and code pairs containing a delimiter', () => {
  const { svc } = setup();
  const before = { ...ROWS[0], currency: 'USD:A', code: 'B', closing: '1.00', debits: '1.00', credits: '0.00' };
  const now = { ...before, currency: 'USD', code: 'A:B' };
  const differences = (svc as any).diff([before], [now]);
  expect(differences).toEqual(expect.arrayContaining([
    expect.objectContaining({ currency: 'USD:A', code: 'B' }),
    expect.objectContaining({ currency: 'USD', code: 'A:B' }),
  ]));
});
it('does not compare a versioned snapshot with duplicate currency/code rows', async () => {

  const snapshot = { comparisonCriteria: { version: 1, excludeTestOrdersEffective: true }, rows: [...ROWS, { ...ROWS[0] }] };
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } });
  const result = await svc.trialBalance('2026-11');
  expect(result.comparisonAvailable).toBe(false);
  expect(result.differences).toEqual([]);
});
describe('earlier open months', () => {
  const environment = config.paymentEnvironment;
  afterEach(() => { (config as any).paymentEnvironment = environment; });
  const earlierSql = (svc: any): string[] => svc.db.many.mock.calls.map((x: any[]) => x[0]).filter((x: string) => x.includes('select distinct to_char'));

  // The months list leaves TEST orders out: a month with only TEST orders cannot be picked, so it must not block the next one.
  it.each(['close', 'trialBalance'])('ignore TEST orders once payments are live, like the months list (%s)', async (action) => {
    (config as any).paymentEnvironment = 'LIVE';
    const { svc } = setup();
    await (action === 'close' ? svc.close(ADMIN, '2026-11') : svc.trialBalance('2026-11'));
    const sql = earlierSql(svc);
    expect(sql.length).toBeGreaterThan(0);
    for (const x of sql) expect(x).toContain(realBatch('lb', true));
  });
  // A refund reclassification has no order, only the payment: TEST ones were counted as real money.
  it('trace batches without an order in the balance and the months list', async () => {
    (config as any).paymentEnvironment = 'LIVE';
    const { svc } = setup();
    await svc.trialBalance('2026-11');
    await svc.months();
    const sql = (svc as any).db.many.mock.calls.map((x: any[]) => x[0]).filter((x: string) => x.includes('public.ledger_batches lb'));
    // The orders list keeps TEST orders, flagged, instead of leaving them out.
    const orders = sql.filter((x: string) => x.includes('join public.orders o'));
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatch(/not coalesce\(\(select pe\.environment[^]*as test/);
    const balance = sql.filter((x: string) => !orders.includes(x));
    expect(balance.length).toBeGreaterThanOrEqual(3);
    for (const x of balance) {
      expect(x).toContain('pb.id = lb.payment_id');
      expect(x).toContain("lb.metadata->>'environment'");
      expect(x).toContain("ta.environment = 'TEST'");
      expect(x).not.toContain('lb.order_id is null or');
    }
  });
  it('count every order when TEST orders are not excluded', async () => {
    (config as any).paymentEnvironment = 'LIVE';
    const { svc } = setup();
    jest.spyOn(svc as any, 'cfg').mockResolvedValue({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: 0, excludeTestOrders: false });
    await svc.close(ADMIN, '2026-11');
    expect(earlierSql(svc).length).toBeGreaterThan(0);
    for (const x of earlierSql(svc)) expect(x).not.toContain('public.payments');
  });
});

describe('withdrawals cancelled before being paid', () => {
  // December 2026: 131.20 released to the store and three requests of 118.08, two of them cancelled.
  const DEC = [
    { code: 'PROCESSOR_CLEARING', class: 'ASSET', side: 'DEBIT', description: null, currency: 'USD', opening: '131.20', debits: '0.00', credits: '0.00', closing: '131.20', batches: 0 },
    { code: 'SELLER_AVAILABLE', class: 'LIABILITY', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '354.24', credits: '367.36', closing: '-13.12', batches: 6 },
    { code: 'SELLER_PENDING', class: 'LIABILITY', side: 'CREDIT', description: null, currency: 'USD', opening: '-131.20', debits: '131.20', credits: '0.00', closing: '0.00', batches: 1 },
    { code: 'SELLER_RESERVE', class: 'LIABILITY', side: 'CREDIT', description: null, currency: 'USD', opening: '0.00', debits: '236.16', credits: '354.24', closing: '-118.08', batches: 5 },
  ];
  const payout = (number: string, patch: object = {}) => ({
    id: number, number, seller: 'Tienda', currency: 'USD', amount: '118.08', reservedAt: new Date('2026-11-12'), cancelledAt: new Date('2026-11-13'), sameMonth: true,
    lines: ['SELLER_AVAILABLE', 'SELLER_RESERVE'].map((code) => ({ code, debits: '118.08', credits: '118.08', batches: 2 })), ...patch,
  });
  const run = async (payouts: any[], o: any = {}) => {
    const x = setup({ rows: DEC, ...o });
    const many = (x.svc as any).db.many;
    const base = many.getMockImplementation();
    many.mockImplementation(async (sql: string) => (sql.includes('from public.payouts p') && sql.includes('release_ledger_batch_id and') ? payouts : base(sql)));
    return x;
  };
  const net = (tb: any) => tb.rows.map((r: any) => [r.code, r.opening, r.netDebits, r.netCredits, r.closing, r.netBatches]);

  it('do not count twice, and the ledger totals and balances stay complete', async () => {
    const tb: any = await (await run([payout('2'), payout('1')])).svc.trialBalance('2026-11');
    expect(net(tb).filter((r: any) => /AVAILABLE|RESERVE/.test(r[0]))).toEqual([
      ['SELLER_AVAILABLE', '0.00', '118.08', '131.20', '-13.12', 2],
      ['SELLER_RESERVE', '0.00', '0.00', '118.08', '-118.08', 1],
    ]);
    expect(tb.rows.map((r: any) => [r.debits, r.credits])).toEqual(DEC.map((r) => [r.debits, r.credits]));
    expect(tb.currencies[0]).toMatchObject({ debits: '721.60', credits: '721.60', netDebits: '249.28', netCredits: '249.28', balanced: true });
    for (const r of tb.rows) expect(Number(r.opening) + Number(r.netDebits) - Number(r.netCredits)).toBeCloseTo(Number(r.closing), 2);
    expect(tb.cancelledPayouts).toMatchObject({ count: 2, items: [{ number: 'PO-2', amount: '118.08' }, { number: 'PO-1' }] });
    expect(tb.cancelledPayouts.items[0].lines).toBeUndefined();
  });

  it('requested in an earlier month: the return is listed and still counts', async () => {
    const tb: any = await (await run([payout('1', { sameMonth: false })])).svc.trialBalance('2026-11');
    expect(tb.rows.map((r: any) => [r.netDebits, r.netCredits])).toEqual(DEC.map((r) => [r.debits, r.credits]));
    expect(tb.cancelledPayouts.items).toHaveLength(1);
  });

  it('do not mix currencies', async () => {
    const tb: any = await (await run([payout('1', { currency: 'DOP' })])).svc.trialBalance('2026-11');
    expect(tb.currencies[0]).toMatchObject({ netDebits: '721.60', netCredits: '721.60' });
  });

  it('the saved copy and its comparison use the complete totals', async () => {
    const { svc, calls } = await run([payout('1')]);
    await svc.close(ADMIN, '2026-11', 'Revisado');
    const snapshot = JSON.parse(calls.find((c) => c.sql.includes('insert into public.nx_accounting_periods'))!.params[6]);
    expect(snapshot.rows.map((r: any) => [r.debits, r.credits])).toEqual(DEC.map((r) => [r.debits, r.credits]));
    expect(JSON.stringify(snapshot)).not.toMatch(/netDebits|cancelledPayouts/);
    const closed: any = await (await run([payout('1')], { period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } })).svc.trialBalance('2026-11');
    expect([closed.comparisonAvailable, closed.differences]).toEqual([true, []]);
  });
});
