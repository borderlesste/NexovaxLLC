// RACE_TEST_POSTGRES=1 enables this suite (see test/support/disposable-postgres.ts for where the database comes from).
// Real transactions over a reduced schema: closing or reopening a month and its audit entry are saved together or not at all.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { LedgerClose, startLedgerClose } from './support/ledger-close';

const withPostgres = process.env.RACE_TEST_POSTGRES === '1' ? describe : describe.skip;

withPostgres('monthly close and its audit entry in PostgreSQL', () => {
  jest.setTimeout(120_000);
  let t: LedgerClose;
  beforeAll(async () => { t = await startLedgerClose(); });
  beforeEach(async () => { await t.reset(); await t.batch('2026-02-10T12:00Z', 7); });
  afterAll(async () => { await t?.stop(); });

  it('saves the close and the reopening with who did it and why', async () => {
    await t.service.close(t.admin, '2026-02', ' Revisado ');
    expect(await t.period('2026-02')).toMatchObject({ status: 'CLOSED', close_note: 'Revisado', closed_by: t.admin.id });
    await t.service.reopen(t.admin, '2026-02', 'Falta una comisión de Stripe');
    expect(await t.period('2026-02')).toMatchObject({ status: 'REOPENED', reopen_note: 'Falta una comisión de Stripe' });
    expect(await t.audited()).toEqual([
      { actor: t.admin.id, action: 'FINANCE.PERIOD.CLOSED', entity_ref: '2026-02', meta: { month: '2026-02', note: 'Revisado', totals: [{ currency: 'USD', debits: '7.00', credits: '7.00' }] } },
      { actor: t.admin.id, action: 'FINANCE.PERIOD.REOPENED', entity_ref: '2026-02', meta: { month: '2026-02', note: 'Falta una comisión de Stripe' } },
    ]);
  });

  it('keeps every reason when a month is closed and reopened again, although the row only has the last one', async () => {
    for (const reason of ['Primera corrección', 'Segunda corrección']) {
      await t.service.close(t.admin, '2026-02');
      await t.service.reopen(t.admin, '2026-02', reason);
    }
    expect((await t.period('2026-02')).reopen_note).toBe('Segunda corrección');
    expect((await t.audited()).filter((a: any) => a.action.endsWith('REOPENED')).map((a: any) => a.meta.note)).toEqual(['Primera corrección', 'Segunda corrección']);
  });

  it('does not close a month when its audit entry fails, and closes it once on a later try', async () => {
    await t.audit('fail');
    await expect(t.service.close(t.admin, '2026-02')).rejects.toMatchObject({ code: 'PERIOD_AUDIT_FAILED' });
    expect(await t.period('2026-02')).toBeNull();
    await t.audit('ok');
    await t.service.close(t.admin, '2026-02');
    expect(await t.period('2026-02')).toMatchObject({ status: 'CLOSED', close_count: 1 });
    expect(await t.audited()).toHaveLength(1);
  });

  it('does not reopen a month when its audit entry fails: the close and its copy stay as they were', async () => {
    await t.service.close(t.admin, '2026-02', 'Revisado');
    const before = await t.period('2026-02');
    await t.audit('fail');
    await expect(t.service.reopen(t.admin, '2026-02', 'Falta una comisión de Stripe')).rejects.toMatchObject({ code: 'PERIOD_AUDIT_FAILED' });
    expect(await t.period('2026-02')).toEqual(before);
    expect((await t.service.trialBalance('2026-02')).source).toBe('SNAPSHOT');
    expect((await t.audited()).map((a: any) => a.action)).toEqual(['FINANCE.PERIOD.CLOSED']);
  });

  it('leaves no audit entry of a close that was not saved', async () => {
    await t.pool.query(`alter table public.nx_accounting_periods add constraint test_refuses check (status <> 'CLOSED')`);
    try {
      await expect(t.service.close(t.admin, '2026-02')).rejects.toBeDefined();
      expect(await t.period('2026-02')).toBeNull();
      expect(await t.audited()).toEqual([]);
    } finally {
      await t.pool.query('alter table public.nx_accounting_periods drop constraint test_refuses');
    }
  });

  it('two administrators closing at once: one close, one audit entry', async () => {
    const results = await Promise.allSettled([1, 2].map(() => t.service.close(t.admin, '2026-02')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'PERIOD_ALREADY_CLOSED' } });
    expect(await t.audited()).toHaveLength(1);
  });

  describe('the time zone of the months changes after a close', () => {
    // Around the end of February: 21:00 of the 28th and 01:00 of March 1 in New York.
    beforeEach(async () => {
      await t.batch('2026-03-01T02:00Z', 10);
      await t.batch('2026-03-01T06:00Z', 1);
      await t.service.close(t.admin, '2026-02');
    });
    afterEach(() => { t.rules.timeZone = 'America/New_York'; t.rules.requireSequential = false; });
    const debits = async (month: string) => (await t.service.trialBalance(month)).currencies[0]?.debits;

    // To the east March would count the 10.00 of February again; to the west no month would count the 1.00.
    it.each([['UTC', false], ['UTC', true], ['America/Los_Angeles', false], ['America/Los_Angeles', true]])('%s, in order: %s', async (zone, sequential) => {
      Object.assign(t.rules, { timeZone: zone, requireSequential: sequential });
      const before = await t.period('2026-02');
      await expect(t.service.close(t.admin, '2026-03')).rejects.toMatchObject({ response: { code: 'PERIOD_ZONE_MISMATCH' } });
      expect((await t.service.trialBalance('2026-03')).checks).toMatchObject({ canClose: false, mismatch: { month: '2026-02', timeZone: 'America/New_York' } });
      // The closed month and its copy are as they were, and going back to its zone is enough to close the next one.
      expect(await t.period('2026-02')).toEqual(before);
      t.rules.timeZone = 'America/New_York';
      await t.service.close(t.admin, '2026-03');
      expect([await debits('2026-02'), await debits('2026-03')]).toEqual(['17.00', '1.00']);
      expect(await t.period('2026-02')).toEqual(before);
    });

    it('a zone with the same hours closes as usual, and so does a month that is not next to a closed one', async () => {
      t.rules.timeZone = 'America/Detroit';
      await t.service.close(t.admin, '2026-03');
      t.rules.timeZone = 'UTC';
      await t.batch('2026-05-10T12:00Z', 2);
      await t.service.close(t.admin, '2026-05');
      // Reopening the last one and closing it with another zone would open the same gap with the previous one.
      await t.service.reopen(t.admin, '2026-05', 'Corrección de un asiento');
      await t.service.reopen(t.admin, '2026-03', 'Corrección de un asiento');
      await expect(t.service.close(t.admin, '2026-03')).rejects.toMatchObject({ response: { code: 'PERIOD_ZONE_MISMATCH' } });
    });
  });

  it('counts the waiting days in the calendar of the months, also when the clocks change', async () => {
    // New York left daylight saving on 2025-11-02: five days after October is midnight of November 6, 05:00 UTC.
    await t.batch('2025-10-10T12:00Z', 1);
    const at = new Date('2025-11-06T05:00:00Z');
    expect((await t.service.trialBalance('2025-10')).checks.closableFrom).toEqual(at);
    expect((await t.service.months()).items.find((m: any) => m.month === '2025-10').canCloseFrom).toEqual(at);
    // And it entered it on 2026-03-08, eight days after February ended.
    t.rules.closeAfterDays = 10;
    try { expect((await t.service.trialBalance('2026-02')).checks.closableFrom).toEqual(new Date('2026-03-11T04:00:00Z')); } finally { t.rules.closeAfterDays = 5; }
  });

  it('takes off a withdrawal requested and cancelled inside the month, but keeps the full totals in the saved copy', async () => {
    const batch = await t.batch('2026-02-11T12:00Z', 4);
    const release = await t.batch('2026-02-12T12:00Z', 4);
    // The release mirrors the reservation: same accounts, opposite sides.
    await t.pool.query(`update public.ledger_entries set side = case side when 'DEBIT' then 'CREDIT' else 'DEBIT' end where batch_id = $1`, [release]);
    await t.pool.query('insert into public.payouts (public_number, reserve_ledger_batch_id, release_ledger_batch_id) values (95401,$1,$2)', [batch, release]);
    try {
      const shown = { currencies: [{ debits: '15.00', credits: '15.00', netDebits: '7.00', netCredits: '7.00' }], cancelledPayouts: { count: 1 } };
      expect(await t.service.trialBalance('2026-02')).toMatchObject({ source: 'LIVE', ...shown });
      await t.service.close(t.admin, '2026-02');
      expect(await t.service.trialBalance('2026-02')).toMatchObject({ source: 'SNAPSHOT', differences: [], ...shown });
      const copy = (await t.period('2026-02')).snapshot;
      expect(copy.currencies).toMatchObject([{ debits: '15.00', credits: '15.00' }]);
      expect(JSON.stringify(copy)).not.toContain('netDebits');
    } finally { await t.pool.query('delete from public.payouts'); }
  });

  it('works with the guards of a closed month: nothing gets in until it is reopened, and the close waits for a posting under way', async () => {
    await t.service.close(t.admin, '2026-02');
    await expect(t.batch('2026-02-20T12:00Z', 3)).rejects.toThrow('ACCOUNTING_PERIOD_CLOSED');
    await t.service.reopen(t.admin, '2026-02', 'Falta un asiento');
    await t.batch('2026-02-20T12:00Z', 3);

    const id = await t.batch('2026-02-21T12:00Z', 5, 'DRAFT');
    const posting = await t.pool.connect();
    try {
      await posting.query('begin');
      await posting.query(`update public.ledger_batches set status = 'POSTED' where id = $1`, [id]);
      const closing = t.service.close(t.admin, '2026-02');
      await t.someoneWaits();
      await posting.query('commit');
      await closing;
    } finally { posting.release(); }
    expect(await t.service.trialBalance('2026-02')).toMatchObject({ source: 'SNAPSHOT', differences: [], currencies: [{ debits: '15.00' }] });
  });
});
