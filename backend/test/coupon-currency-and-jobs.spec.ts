import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { CouponsService, couponCurrencyMatches } from '../src/promotions/coupons.service';
import { JobsService } from '../src/jobs.service';
import { normalizeSecurityControls } from '../src/common/security-controls';

// Audit 2026-12-02: coupon amounts are tied to the currency they were saved in; scheduled jobs never overlap.
describe('coupons and the marketplace currency', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'code-1', code: 'DIEZ10', status: 'ACTIVE', starts_at: null, ends_at: null, max_redemptions: null, max_redemptions_per_customer: null,
    group_id: 'g', seller_id: 'seller', group_status: 'ACTIVE', version_id: 'v', conditions: {},
    benefit_type: 'FIXED_DISCOUNT', rate: null, fixed_amount: '10.00', max_discount: null, fixed_currency: 'USD', max_discount_currency: null,
    funding_source_code: 'SELLER', used: 0, used_by_me: 0,
    ...over,
  });
  const line = { key: 'l1', sellerId: 'seller', productId: 'p1', gross: 5000n };

  function svc(currency: string, coupon = row()) {
    const db = {
      one: jest.fn(async () => null),
      exec: jest.fn(async () => 1),
      many: jest.fn(async (sql: string) => (sql.includes('from public.promotion_codes pc') ? [coupon] : [])),
    };
    const settings = { get: jest.fn(async () => normalizeSecurityControls({})), currency: jest.fn(async () => currency) };
    return { s: new CouponsService(db as any, settings as any), settings };
  }

  it('applies a fixed coupon in the currency it was created in', async () => {
    const r = await svc('USD').s.evaluate(['DIEZ10'], [line], 'buyer');
    expect(r.errors).toEqual([]);
    expect(r.results[0].discount).toBe(1000n);
  });

  it('does not apply a fixed coupon after the marketplace currency changed (10 USD is not 10 EUR)', async () => {
    const r = await svc('EUR').s.evaluate(['DIEZ10'], [line], 'buyer');
    expect(r.results).toHaveLength(0);
    expect(r.errors[0].message).toMatch(/moneda actual/);
  });

  it('checks the maximum discount and minimum purchase currency too, and leaves plain percentages alone', () => {
    expect(couponCurrencyMatches({ max_discount_currency: 'USD' }, 'MXN')).toBe(false);
    expect(couponCurrencyMatches({ conditions: { currency: 'USD' } }, 'MXN')).toBe(false);
    expect(couponCurrencyMatches({ conditions: { currency: 'MXN' } }, 'MXN')).toBe(true);
    expect(couponCurrencyMatches({ fixed_currency: null, max_discount_currency: null, conditions: {} }, 'EUR')).toBe(true);
  });

  it('reads the currency once per evaluation, and not at all without codes', async () => {
    const { s, settings } = svc('USD');
    await s.evaluate([], [line], 'buyer');
    expect(settings.currency).not.toHaveBeenCalled();
    await s.evaluate(['DIEZ10', 'OTRO22'], [line], 'buyer');
    expect(settings.currency).toHaveBeenCalledTimes(1);
  });
});

describe('scheduled jobs', () => {
  function jobs(claim = true) {
    const db = { claim: jest.fn(async () => (claim ? 't1' : null)), renewClaim: jest.fn(async (_k: string, _t: string): Promise<string | null> => 't2'), releaseClaim: jest.fn(async () => undefined) };
    const j = new (JobsService as any)(db, ...Array(10).fill({})) as JobsService;
    (j as any).logger = { log: jest.fn(), warn: jest.fn() };
    return { j, db };
  }
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it('a slow run is not joined by the next tick', async () => {
    const { j, db } = jobs();
    const gate = deferred();
    const work = jest.fn(() => gate.promise.then(() => 'done'));
    const first = j.run('slow', 15, work);
    await j.run('slow', 15, work);
    expect(work).toHaveBeenCalledTimes(1);
    gate.resolve();
    await first;
    expect(db.releaseClaim).toHaveBeenCalledWith('job:slow', 't1');
    await j.run('slow', 15, work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('skips the run while another instance holds the claim', async () => {
    const { j, db } = jobs(false);
    const work = jest.fn(async () => null);
    await j.run('busy', 15, work);
    expect(work).not.toHaveBeenCalled();
    expect(db.releaseClaim).not.toHaveBeenCalled();
  });

  it('logs a failure, releases the claim and runs again next time', async () => {
    const { j, db } = jobs();
    await j.run('flaky', 15, async () => {
      throw new Error('boom');
    });
    expect((j as any).logger.warn).toHaveBeenCalledWith('flaky: boom');
    expect(db.releaseClaim).toHaveBeenCalledWith('job:flaky', 't1');
    const work = jest.fn(async () => null);
    await j.run('flaky', 15, work);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('renews its claim during a long run, and stops when another instance took it', async () => {
    jest.useFakeTimers();
    try {
      const { j, db } = jobs();
      const gate = deferred();
      let owned!: { lost: boolean };
      const run = j.run('long', 20, (o) => { owned = o; return gate.promise.then(() => null); });
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(db.renewClaim).toHaveBeenLastCalledWith('job:long', 't1');
      db.renewClaim.mockResolvedValue(null);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(db.renewClaim).toHaveBeenLastCalledWith('job:long', 't2');
      expect(owned.lost).toBe(true);
      gate.resolve();
      await run;
      expect(db.releaseClaim).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  it('does nothing with DISABLE_JOBS=true', async () => {
    const { j, db } = jobs();
    process.env.DISABLE_JOBS = 'true';
    try {
      await j.run('off', 15, async () => null);
    } finally {
      delete process.env.DISABLE_JOBS;
    }
    expect(db.claim).not.toHaveBeenCalled();
  });
});

describe('data export (right of access and portability)', () => {
  // Imported here so the suites above don't depend on it.
  const { AccountExportService, scrubRow } = require('../src/account/account-export.service');

  it('drops internal security columns, also in nested rows', () => {
    expect(scrubRow({ email: 'a@b.co', ip_hash: 'x', tax_identifier_ciphertext: 'y', items: [{ title: 'T', token: 'z' }], at: null })).toEqual({
      email: 'a@b.co', items: [{ title: 'T' }], at: null,
    });
  });

  it('a section that fails is reported as unavailable; the rest of the copy is still returned', async () => {
    const db = {
      many: jest.fn(async (sql: string, params: unknown[]) => {
        expect(params[0]).toBe('user-1');
        if (sql.includes('public.product_reviews')) throw new Error('relation does not exist');
        if (sql.includes('public.users u')) return [{ row: { id: 'user-1', email: 'a@b.co', password_hash: 'no' } }];
        if (sql.includes('public.addresses')) return [{ row: { city: 'Miami' } }];
        return [];
      }),
    };
    const svc = new AccountExportService(db as any);
    (svc as any).logger = { warn: jest.fn() };
    const out = await svc.export('user-1');
    expect(out.account).toEqual({ id: 'user-1', email: 'a@b.co' });
    expect(out.addresses).toEqual([{ city: 'Miami' }]);
    expect(out.reviews).toEqual({ unavailable: true });
    expect(out.orders).toEqual([]);
    expect(out.format).toBe('nexovax-data-export');
  });
});
