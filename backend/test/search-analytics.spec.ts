import { invalidSearchAnalytics, isIgnoredTerm, normalizeSearchAnalytics, normalizeSearchTerm } from '../src/common/search-analytics-settings';

describe('search analytics settings', () => {
  it('normalizes terms: lower case, no accents, single spaces, 100 chars', () => {
    expect(normalizeSearchTerm('  Zapatos   ROJOS  Niño ')).toBe('zapatos rojos nino');
    expect(normalizeSearchTerm('Téléphone<script>')).toBe('telephone script');
    expect(normalizeSearchTerm('a'.repeat(150))).toHaveLength(100);
  });

  it('ignores whole words or phrases, not parts of words', () => {
    const ignored = ['test', 'prueba interna'];
    expect(isIgnoredTerm('test', ignored)).toBe(true);
    expect(isIgnoredTerm('zapatos test', ignored)).toBe(true);
    expect(isIgnoredTerm('una prueba interna hoy', ignored)).toBe(true);
    expect(isIgnoredTerm('testigo', ignored)).toBe(false);
    expect(isIgnoredTerm('iphone', [])).toBe(false);
  });

  it('clamps and cleans saved values', () => {
    const v = normalizeSearchAnalytics({ enabled: false, retentionDays: 5000, ignoredTerms: ['Ñoño', 'ñoño', ''], reportLimit: 'x' });
    expect(v).toEqual({ enabled: false, retentionDays: 730, ignoredTerms: ['nono'], trendingMinSearches: 3, reportLimit: 50, sellersEnabled: true, sellerMinSearches: 3, sellerWeeklyNotice: true, logTyped: true, typedMinChars: 3, dedupeMinutes: 30, ipHourlyLimit: 300, excludeStaff: false });
    expect(normalizeSearchAnalytics({ sellerMinSearches: 1 }).sellerMinSearches).toBe(2);
    expect(normalizeSearchAnalytics({ typedMinChars: 1, dedupeMinutes: 99999, ipHourlyLimit: 1, logTyped: false, excludeStaff: true })).toMatchObject({ typedMinChars: 2, dedupeMinutes: 1440, ipHourlyLimit: 10, logTyped: false, excludeStaff: true });
  });

  it('rejects out-of-range values with a message', () => {
    expect(invalidSearchAnalytics({ retentionDays: 90, reportLimit: 50, trendingMinSearches: 3, ignoredTerms: [] })).toBeNull();
    expect(invalidSearchAnalytics({ retentionDays: 3 })).toMatch(/entre 7 y 730/);
    expect(invalidSearchAnalytics({ ignoredTerms: ['x'.repeat(61)] })).toMatch(/60 caracteres/);
    expect(invalidSearchAnalytics([])).not.toBeNull();
    expect(invalidSearchAnalytics({ sellerMinSearches: 1 })).toMatch(/entre 2 y 100/);
    expect(invalidSearchAnalytics({ sellersEnabled: 'yes' })).not.toBeNull();
  });
});
