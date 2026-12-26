// Vendedor → Estadísticas: page of an in-memory list (frontend/src/lib/pager) and the admin's rows per page.
import { pageOf } from '../../frontend/src/lib/pager';
import { DEFAULT_STATS_SORT, nextStatsSort, productStatsList } from '../../frontend/src/lib/product-stats-list';
import { localizeMessage } from '../src/common/i18n-errors';
import { invalidSellerStats, normalizeSellerStats, SELLER_STATS_BOUNDS, SELLER_STATS_DEFAULTS } from '../src/settings/settings.service';

const list = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('page of a list in memory', () => {
  it('covers every row once, with an incomplete last page', () => {
    const items = list(29);
    const seen = [1, 2, 3].map((p) => pageOf(items, p, 10));
    expect(seen.map((x) => x.rows.length)).toEqual([10, 10, 9]);
    expect(seen.flatMap((x) => x.rows)).toEqual(items);
    expect(seen[0]).toMatchObject({ page: 1, pages: 3, total: 29 });
  });

  it('has a single page when everything fits or the list is empty', () => {
    expect(pageOf(list(10), 1, 10)).toMatchObject({ pages: 1, total: 10 });
    expect(pageOf([], 1, 10)).toMatchObject({ page: 1, pages: 1, total: 0, rows: [] });
  });

  it('goes to the last page when the list got shorter, and survives broken values', () => {
    expect(pageOf(list(12), 5, 5)).toMatchObject({ page: 3, rows: [11, 12] });
    expect(pageOf(list(12), 0, 5).page).toBe(1);
    expect(pageOf(list(3), NaN, 0)).toMatchObject({ page: 1, pages: 3, rows: [1] });
  });
});

describe('rows per page set by the admin (catalog.listing.sellerStats)', () => {
  it('takes the default for missing or out-of-range values', () => {
    expect(normalizeSellerStats(undefined)).toEqual(SELLER_STATS_DEFAULTS);
    expect(normalizeSellerStats({ productRows: 20, listRows: 0, opportunityChips: '9' })).toEqual({ ...SELLER_STATS_DEFAULTS, productRows: 20 });
  });

  it('accepts the bounds and explains what is outside, in every language', () => {
    for (const [k, [lo, hi]] of Object.entries(SELLER_STATS_BOUNDS)) {
      expect(invalidSellerStats({ [k]: lo })).toBeNull();
      expect(invalidSellerStats({ [k]: hi })).toBeNull();
      for (const bad of [lo - 1, hi + 1, lo + 0.5, '', '10']) {
        const msg = invalidSellerStats({ [k]: bad })!;
        expect(msg).toContain(`entre ${lo} y ${hi}`);
        const label = msg.split(':')[0];
        for (const l of ['en', 'fr', 'ht', 'pt'] as const) expect(localizeMessage(msg, l)).not.toContain(label);
      }
    }
    expect(invalidSellerStats(null)).toBeNull();
    expect(invalidSellerStats([])).toBe('Ajustes de estadísticas del vendedor inválidos.');
  });
});

describe('search and order of «Por producto»', () => {
  const row = (title: string, views: number, stock: number, units = 0, revenue = '0', conversion: number | null = null) => ({ title, views, stock, units, revenue, conversion });
  const items = [row('Camisa Élite azul', 40, 3, 2, '10.00', 1), row('Zapato 10', 30, 0, 2, '90.00', 5), row('Zapato 2', 20, 8), row('bolso', 20, 0, 1, '500.00', 0)];
  const names = (search: string, sort = DEFAULT_STATS_SORT) => productStatsList(items, search, sort).map((p) => p.title);

  it('finds by any words of the name, without accents or capitals, and keeps the original list', () => {
    expect(names('AZUL elite')).toEqual(['Camisa Élite azul']);
    expect(names('  zapato ')).toEqual(['Zapato 10', 'Zapato 2']);
    expect(names('zapato azul')).toEqual([]);
    productStatsList(items, '', { key: 'stock', desc: false });
    expect(items[0].title).toBe('Camisa Élite azul');
  });

  it('orders by each kind of column', () => {
    expect(names('')).toEqual(items.map((p) => p.title));
    expect(names('', { key: 'stock', desc: false })).toEqual(['Zapato 10', 'bolso', 'Camisa Élite azul', 'Zapato 2']);
    expect(names('', { key: 'units', desc: true })).toEqual(['Zapato 10', 'Camisa Élite azul', 'bolso', 'Zapato 2']);
    expect(names('', { key: 'title', desc: false })).toEqual(['bolso', 'Camisa Élite azul', 'Zapato 2', 'Zapato 10']);
  });

  it('leaves products without a figure at the end in both directions', () => {
    expect(names('', { key: 'conversion', desc: true })).toEqual(['Zapato 10', 'Camisa Élite azul', 'bolso', 'Zapato 2']);
    expect(names('', { key: 'conversion', desc: false })).toEqual(['bolso', 'Camisa Élite azul', 'Zapato 10', 'Zapato 2']);
  });

  it('starts with what matters on the first click and reverses on the second', () => {
    expect(nextStatsSort(DEFAULT_STATS_SORT, 'stock')).toEqual({ key: 'stock', desc: false });
    expect(nextStatsSort(DEFAULT_STATS_SORT, 'units')).toEqual({ key: 'units', desc: true });
    expect(nextStatsSort({ key: 'stock', desc: false }, 'stock')).toEqual({ key: 'stock', desc: true });
  });
});
