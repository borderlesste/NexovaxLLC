import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { localizeMessage } from '../src/common/i18n-errors';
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

function setup(o: { rows?: any[]; period?: any; earlier?: string[]; ended?: boolean; end?: Date; closeAfterDays?: number; later?: string | null; requireSequential?: boolean; audit?: 'fails'; mismatch?: { month: string; timeZone: string } } = {}) {
  const client = {};
  const calls: { sql: string; params: any[] }[] = [];
  const end = o.end ?? (o.ended === false ? new Date(Date.now() + 86_400_000) : new Date('2026-12-01T05:00:00Z'));
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('at time zone $2 as s')) return { s: new Date('2026-11-01T04:00:00Z'), e: end, f: new Date(end.getTime() + Number(params[2]) * 86_400_000), now: '2026-12' };
      if (sql.includes('from public.nx_accounting_periods where period_month = ')) return o.period ? { starts_at: new Date('2026-11-01T04:00:00Z'), ends_at: end, ...o.period } : null;
      if (sql.includes("status = 'DRAFT'")) return { n: 0 };
      if (sql.includes('p.ends_at <> $2')) return o.mismatch ?? null;
      if (sql.includes('period_month > ')) return o.later ? { m: o.later } : null;
      return null;
    }),
    many: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('ledger_account_definitions')) return JSON.parse(JSON.stringify(o.rows ?? ROWS));
      if (sql.includes('select distinct to_char')) return (o.earlier ?? []).map((month) => ({ month }));
      return [];
    }),
    exec: jest.fn(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      if (o.audit === 'fails' && sql.includes('record_audit_event')) throw new Error('audit down');
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)),
  };
  const settings: any = { get: jest.fn(async () => ({ ...DEFAULT_PERIOD_CLOSE, closeAfterDays: o.closeAfterDays ?? 0, requireSequential: o.requireSequential ?? DEFAULT_PERIOD_CLOSE.requireSequential })) };
  return { svc: new AccountingPeriodsService(db, settings), calls, db, client };
}

/** What closing a month with these rows saves. */
async function copyOf(rows: any[] = ROWS) {
  const { svc, calls } = setup({ rows });
  await svc.close(ADMIN, '2026-11');
  return JSON.parse(calls.find((c) => c.sql.includes('insert into public.nx_accounting_periods'))!.params[6]);
}
const less = (r: any) => ({ ...r, debits: r.debits.replace('100', '80'), credits: r.credits.replace('90', '70'), closing: r.closing.replace('100', '80').replace('90', '70') });
const closedWith = (snapshot: unknown) => ({ period: { status: 'CLOSED', time_zone: 'America/New_York', closed_at: '2026-12-06T12:00:00Z', close_note: 'Revisado', snapshot } });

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

  it('refuses a month that does not start where the closed one ends, and says which zone to go back to', async () => {
    const { svc, calls } = setup({ mismatch: { month: '2026-10', timeZone: 'America/Los_Angeles' }, earlier: ['2026-10'] });
    const error = await svc.close(ADMIN, '2026-11').catch((e) => e);
    expect(error.response.code).toBe('PERIOD_ZONE_MISMATCH');
    for (const l of ['en', 'fr', 'ht', 'pt'] as const) {
      const said = localizeMessage(error.response.message, l);
      expect(said).not.toBe(error.response.message);
      expect(said).toMatch(/2026-10.*America\/Los_Angeles/);
    }
    expect(calls.some((c) => /insert into|update public/.test(c.sql))).toBe(false);
    expect((await svc.trialBalance('2026-11')).checks).toMatchObject({ canClose: false, mismatch: { month: '2026-10' } });
  });

  it('closes with a snapshot and an audit event', async () => {
    const { svc, calls } = setup();
    await svc.close(ADMIN, '2026-11', 'Revisado');
    const ins = calls.find((c) => c.sql.includes('insert into public.nx_accounting_periods'))!;
    expect(ins.params[0]).toBe('2026-11');
    expect(JSON.parse(ins.params[6]).currencies[0].balanced).toBe(true);
    expect(calls.some((c) => c.sql.includes('record_audit_event') && c.params[1] === 'FINANCE.PERIOD.CLOSED')).toBe(true);
  });

  it('writes the audit entry in the transaction of the change, and reports it when it cannot be saved', async () => {
    const cases: [any, string, (svc: AccountingPeriodsService) => Promise<unknown>][] = [
      [undefined, 'insert into public.nx_accounting_periods', (svc) => svc.close(ADMIN, '2026-11')],
      [{ status: 'CLOSED', time_zone: 'America/New_York', snapshot: null }, 'update public.nx_accounting_periods', (svc) => svc.reopen(ADMIN, '2026-11', 'Falta una comisión de Stripe')],
    ];
    for (const [period, write, run] of cases) {
      const ok = setup({ period });
      await run(ok.svc);
      const clientOf = (part: string) => ok.db.exec.mock.calls.find((c: any[]) => c[0].includes(part))[2];
      expect(clientOf(write)).toBe(ok.client);
      expect(clientOf('record_audit_event')).toBe(ok.client);
      const bad = setup({ period, audit: 'fails' });
      await expect(run(bad.svc)).rejects.toMatchObject({ code: 'PERIOD_AUDIT_FAILED' });
    }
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
    const tb = await setup(closedWith(await copyOf(ROWS.map(less)))).svc.trialBalance('2026-11');
    expect(tb.differences).toEqual([
      { code: 'PROCESSOR_CLEARING', currency: 'USD', snapshot: '80.00', live: '100.00' },
      { code: 'SELLER_PENDING', currency: 'USD', snapshot: '-70.00', live: '-90.00' },
    ]);
  });

  it('a closed month shows the figures saved at closing, an open or reopened one the live ledger', async () => {
    const saved = ROWS.map(less);
    const snapshot = await copyOf(saved);
    const closed = await setup(closedWith(snapshot)).svc.trialBalance('2026-11');
    expect(closed).toMatchObject({ source: 'SNAPSHOT', rows: saved, currencies: snapshot.currencies, computedAt: snapshot.computedAt });
    expect(closed.currencies[0].debits).toBe('80.00');
    for (const period of [null, { status: 'REOPENED', time_zone: 'America/New_York', snapshot }]) {
      const live = await setup({ period }).svc.trialBalance('2026-11');
      expect(live.source).toBe('LIVE');
      expect(live.currencies[0].debits).toBe('100.00');
      expect(live.differences).toEqual([]);
    }
  });

  const noFigures = async (snapshot: unknown) => {
    const { svc, calls } = setup(closedWith(snapshot));
    const tb = await svc.trialBalance('2026-11');
    expect(tb).toMatchObject({ status: 'CLOSED', source: 'MISSING', rows: [], currencies: [], computedAt: null, snapshotAt: null, differences: [], closeNote: 'Revisado' });
    // Nor does it say that the month balances: that is not known.
    expect(tb.checks).toMatchObject({ unbalanced: null, canClose: false });
    expect(calls.some((c) => c.sql.includes('ledger_account_definitions'))).toBe(false);
    // Looking at it repairs nothing on its own: no copy is made up or saved.
    expect(calls.some((c) => /insert into|update public/.test(c.sql))).toBe(false);
  };

  it('a closed month without its copy gives no figures: the live ones are neither read nor sent as the close', async () => {
    const computedAt = '2026-12-06T12:00:00.000Z';
    for (const snapshot of [null, undefined, {}, [], { rows: null, currencies: [], computedAt }, { rows: ROWS, currencies: [], computedAt }, { rows: [null], currencies: [null], computedAt }]) await noFigures(snapshot);
  });

  // Before, an amount that was not there read as 0.00 or NaN next to «Cuadra».
  const row = (o: object) => (s: any) => Object.assign(s.rows[0], o);
  const total = (o: object) => (s: any) => Object.assign(s.currencies[0], o);
  it.each<[string, (s: any) => unknown]>([
    ...['code', 'class', 'currency', 'opening', 'debits', 'credits', 'closing', 'batches'].map((k): [string, (s: any) => unknown] => [`a row without ${k}`, (s) => delete s.rows[0][k]]),
    ...['currency', 'debits', 'credits', 'closingDebit', 'closingCredit', 'result', 'balanced'].map((k): [string, (s: any) => unknown] => [`totals without ${k}`, (s) => delete s.currencies[0][k]]),
    ...[null, '', 'abc', '100', '100,00', '100.000', '1e2', 100].map((v): [string, (s: any) => unknown] => [`${JSON.stringify(v)} as an amount`, row({ debits: v })]),
    ['no amounts at all', (s) => { s.rows.forEach((r: any) => ['opening', 'debits', 'credits', 'closing'].forEach((k) => delete r[k])); s.currencies = [{ currency: 'USD', balanced: true }]; }],
    ['a count that is not one', row({ batches: '1' })],
    ['an empty currency', (s) => [...s.rows, ...s.currencies].forEach((x: any) => { x.currency = ''; })],
    ['totals that are not those of the rows', total({ debits: '1.00', credits: '1.00' })],
    ['a result that is not that of the rows', total({ result: '11.00' })],
    ['«balanced» with rows that do not balance', (s) => { row({ debits: '99.00', closing: '99.00' })(s); total({ debits: '99.00', closingDebit: '99.00' })(s); }],
    ['a row lost', (s) => s.rows.pop()],
    ['a row twice', (s) => s.rows.push(s.rows[0])],
    ['totals twice', (s) => s.currencies.push(s.currencies[0])],
    ['a balance that does not follow from its row', (s) => { row({ opening: '5.00' })(s); s.rows[1].opening = '-5.00'; }],
    ['no date', (s) => delete s.computedAt],
    ['a date that is not one', (s) => { s.computedAt = 'ayer'; }],
  ])('a copy with %s gives no figures', async (_name, spoil) => {
    const copy = await copyOf();
    spoil(copy);
    await noFigures(copy);
  });

  it('takes every copy that a close can have written, also after the database reorders it', async () => {
    const eur = ROWS.map((r) => ({ ...r, currency: 'EUR' }));
    const cents = ROWS.map((r, i) => ({ ...r, opening: ['0.01', '-0.01', '0.00'][i] })); // rounded amount by amount
    const large = ROWS.map((r) => ({ ...r, debits: r.debits.replace('100', '9007199254740993'), credits: r.credits.replace('90', '9007199254740983'), closing: r.closing.replace('90', '9007199254740983').replace('100', '9007199254740993') }));
    for (const rows of [ROWS, [...eur, ...ROWS], cents, large, ROWS.map((r) => ({ ...r, opening: r.closing, debits: '0.00', credits: '0.00', batches: 0 }))]) {
      const copy = await copyOf(rows);
      copy.rows.reverse();
      copy.currencies.reverse();
      const tb = await setup(closedWith(copy)).svc.trialBalance('2026-11');
      expect(tb).toMatchObject({ source: 'SNAPSHOT', rows: copy.rows, currencies: copy.currencies, computedAt: copy.computedAt });
    }
  });

  it('a copy with no movements is still a copy, and a reopened month without one shows the live ledger', async () => {
    const snapshot = { rows: [], currencies: [], computedAt: '2026-12-06T12:00:00.000Z' };
    expect(await setup({ rows: [], period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } }).svc.trialBalance('2026-11')).toMatchObject({ source: 'SNAPSHOT', computedAt: snapshot.computedAt });
    const reopened = await setup({ period: { status: 'REOPENED', time_zone: 'America/New_York', snapshot: null } }).svc.trialBalance('2026-11');
    expect(reopened).toMatchObject({ source: 'LIVE', snapshotAt: null });
    expect(reopened.currencies[0].debits).toBe('100.00');
  });

  it('says from which day a month can be closed in the zone of the months, not in UTC', async () => {
    // In New York that instant is still the night of June 30.
    const end = new Date('2099-07-01T03:59:00Z');
    await expect(setup({ end }).svc.close(ADMIN, '2026-11')).rejects.toMatchObject({ message: expect.stringContaining('2099-06-30') });
  });
});
it.each([true, false])('uses the saved effective filter %s', async (effective) => {
  const snapshot = { ...(await copyOf()), comparisonCriteria: { version: 1, excludeTestOrdersEffective: effective } };
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', snapshot } });
  jest.spyOn(svc as any, 'cfg').mockResolvedValue({ ...DEFAULT_PERIOD_CLOSE, excludeTestOrders: !effective, closeAfterDays: 0 });
  const filter = jest.spyOn(svc as any, 'live');
  const result = await svc.trialBalance('2026-11');
  expect(result.comparisonAvailable).toBe(true);
  expect(filter).toHaveBeenCalledWith(expect.objectContaining({ excludeTestOrders: !effective }), effective);
  expect(filter.mock.results[0].value.includes('public.payments')).toBe(effective);
  expect(result.differences).toEqual([]);
  });
it.each([{ rows: ROWS }, { rows: ROWS, comparisonCriteria: { version: 2, excludeTestOrdersEffective: true } }, { rows: [null], comparisonCriteria: { version: 1, excludeTestOrdersEffective: true } }, { rows: ROWS, comparisonCriteria: { version: 1, excludeTestOrdersEffective: 'true' } }])('does not compare legacy or invalid snapshots', async (patch) => {
  const snapshot = { ...(await copyOf()), comparisonCriteria: undefined, ...patch };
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
  const { svc } = setup({ period: { status: 'CLOSED', time_zone: 'America/New_York', starts_at: start, ends_at: end, snapshot: await copyOf() } });
  const compute = jest.spyOn(svc as any, 'compute');
  const result = await svc.trialBalance('2026-11');
  expect(compute.mock.calls[0].slice(0, 2)).toEqual([start, end]);
  expect([result.from, result.to]).toEqual([start, end]);
  });
it.each([['closing', 'not-money'], ['debits', ''], ['credits', '1.2.3']])(
  'does not compare a versioned snapshot with malformed %s', async (field, value) => {
    const snapshot = { ...(await copyOf()), rows: [{ ...ROWS[0], [field]: value }, ...ROWS.slice(1)] };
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
  const snapshot = { ...(await copyOf()), rows: [...ROWS, { ...ROWS[0] }] };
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
    expect([closed.source, closed.comparisonAvailable, closed.differences]).toEqual(['SNAPSHOT', true, []]);
    expect(closed.currencies[0]).toMatchObject({ debits: '721.60', netDebits: '485.44', netCredits: '485.44' });
  });
});
