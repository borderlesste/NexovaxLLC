import { describeSellerCommission, parseSellerCommission, sellerCommissionGroupCode, versionState } from '../src/admin/seller-commission';

const NOW = new Date('2026-12-09T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

describe('per-store commission input', () => {
  it('accepts a rate with an optional end date and trims the note', () => {
    const r = parseSellerCommission({ rate: 0.1, until: day(90), note: '  Vendedor fundador  ' }, NOW);
    expect(r.rate).toBe(0.1);
    expect(r.until?.toISOString()).toBe(day(90));
    expect(r.note).toBe('Vendedor fundador');
    expect(parseSellerCommission({ rate: 0 }, NOW)).toEqual({ rate: 0, until: null, note: null });
  });

  it('rejects rates outside 0–50 % and end dates in the past or too far away', () => {
    expect(() => parseSellerCommission({ rate: -0.01 }, NOW)).toThrow('La comisión debe estar entre 0 % y 50 %.');
    expect(() => parseSellerCommission({ rate: 0.51 }, NOW)).toThrow('La comisión debe estar entre 0 % y 50 %.');
    expect(() => parseSellerCommission({ rate: NaN }, NOW)).toThrow('La comisión debe estar entre 0 % y 50 %.');
    expect(() => parseSellerCommission({ rate: 0.1, until: day(-1) }, NOW)).toThrow('Elige una fecha de fin futura, de hasta 5 años.');
    expect(() => parseSellerCommission({ rate: 0.1, until: 'mañana' }, NOW)).toThrow('Elige una fecha de fin futura, de hasta 5 años.');
    expect(() => parseSellerCommission({ rate: 0.1, until: day(6 * 366) }, NOW)).toThrow('Elige una fecha de fin futura, de hasta 5 años.');
  });

  it('builds a rule code the database accepts', () => {
    expect(sellerCommissionGroupCode('6f0c2a1e-1b2c-4d5e-8f90-a1b2c3d4e5f6')).toMatch(/^[A-Z0-9]+([._-][A-Z0-9]+)*$/);
  });
});

describe('per-store commission state', () => {
  const v = (o: Partial<Parameters<typeof versionState>[0]>) => ({ id: 'v', rate: '0.1000', status: 'ACTIVE', effective_from: day(-10), effective_to: null, notes: null, ...o });

  it('reads the state from the dates, not only from the status column', () => {
    expect(versionState(v({}), NOW)).toBe('CURRENT');
    expect(versionState(v({ effective_to: day(5) }), NOW)).toBe('CURRENT');
    expect(versionState(v({ effective_to: day(-1) }), NOW)).toBe('ENDED');
    expect(versionState(v({ status: 'SUPERSEDED', effective_to: day(-1) }), NOW)).toBe('REPLACED');
    expect(versionState(v({ status: 'SCHEDULED', effective_from: day(2) }), NOW)).toBe('SCHEDULED');
  });

  it('falls back to the global rate when the own rate ended', () => {
    const ended = describeSellerCommission([v({ effective_to: day(-1) })], 0.18, NOW);
    expect(ended.current).toBeNull();
    expect(ended.effectiveRate).toBe(0.18);
    const live = describeSellerCommission([v({ effective_to: day(30), notes: 'Fundador' })], 0.18, NOW);
    expect(live.effectiveRate).toBe(0.1);
    expect(live.current).toMatchObject({ rate: 0.1, note: 'Fundador', until: day(30) });
  });
});
