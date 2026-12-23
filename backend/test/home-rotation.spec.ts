import { CatalogService } from '../src/catalog/catalog.service';
import { normalizeLandingHero } from '../src/catalog/hero';
import { HOME_SECTION_KEYS, normalizeHomeLayout } from '../src/catalog/home-layout';
import { pickWeighted } from '../src/analytics/reco-pick';
import { drawItems, rotateHome } from '../../frontend/src/lib/home-rotation';

const items = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, imageUrl: '/x' }));
const ids = (l: any[]) => l.map((p) => p.id);
const section = (home: any, key: string) => home.sections.find((s: any) => s.key === key);

/** GET /home with some sections on; listings answered from the query. */
async function build(on: string[], patch: any = {}, answer?: (q: any) => any[]) {
  const layout = normalizeHomeLayout({ rotation: {}, ...patch });
  layout.sections.forEach((s) => (s.enabled = on.includes(s.key)));
  const settings = { get: jest.fn(async (k: string) => (k === 'home.layout' ? layout : true)) };
  const catalog = new CatalogService({} as any, settings as any);
  const queries: any[] = [];
  jest.spyOn(catalog, 'categories').mockResolvedValue([{ id: 'c', slug: 'moda', name: 'Moda', productCount: 9, children: [] }] as any);
  jest.spyOn(catalog, 'listProducts').mockImplementation(async (q: any) => {
    queries.push(q);
    const all = answer?.(q) ?? items(q.sort === 'newest' ? 'new' : q.sort === 'random' ? 'any' : 'top', 80);
    return { items: all.slice(0, q.pageSize), currency: 'USD' } as any;
  });
  return { home: await (catalog as any).buildHome(), queries };
}

describe('home layout: rotation settings', () => {
  it('is on by default, with the newest products above the other product sections', () => {
    const l = normalizeHomeLayout(null);
    expect(l.rotation).toEqual({ enabled: true, newest: 6 });
    expect(l.sections.slice(0, 4).map((s) => s.key)).toEqual(['search', 'categories', 'new_arrivals', 'recommended']);
  });

  it('moves «Novedades» up in layouts saved before the rotation, only until the admin saves again', () => {
    const old = ['search', 'categories', 'recommended', 'flash_deals', 'best_sellers', 'featured', 'new_arrivals', 'deals'].map((key) => ({ key }));
    const l = normalizeHomeLayout({ sections: old });
    expect(l.sections.slice(0, 5).map((s) => s.key)).toEqual(['search', 'categories', 'new_arrivals', 'recommended', 'flash_deals']);
    expect(l.sections).toHaveLength(HOME_SECTION_KEYS.length);
    const saved = normalizeHomeLayout({ rotation: { enabled: true, newest: 6 }, sections: old });
    expect(saved.sections.slice(0, 8).map((s) => s.key)).toEqual(old.map((s) => s.key));
  });

  it('clamps how many of the newest go first', () => {
    expect(normalizeHomeLayout({ rotation: { newest: 99 } }).rotation.newest).toBe(12);
    expect(normalizeHomeLayout({ rotation: { newest: 0, enabled: false } }).rotation).toEqual({ enabled: false, newest: 0 });
  });

  it('keeps the hero list but follows it only when the admin says so', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(normalizeLandingHero({ productIds: [id] })).toMatchObject({ productMode: 'AUTO', productIds: [id] });
    expect(normalizeLandingHero({ productIds: [id], productMode: 'CHOSEN' }).productMode).toBe('CHOSEN');
  });
});

describe('GET /home', () => {
  it('sends a group larger than what each rotating section shows', async () => {
    const { home, queries } = await build(['new_arrivals', 'deals', 'category_rows', 'price_ranges']);
    expect(section(home, 'new_arrivals')).toMatchObject({ rotates: true, limit: 12 });
    expect(section(home, 'new_arrivals').items).toHaveLength(12);
    expect(section(home, 'new_arrivals').pool).toHaveLength(36);
    expect(section(home, 'deals').pool).toHaveLength(18);
    expect(section(home, 'category_rows').rows[0].pool).toHaveLength(18);
    expect(section(home, 'price_ranges').ranges[0].pool).toHaveLength(18);
    // Rotation only offers what can be bought.
    expect(queries.filter((q) => q.sort === 'random').every((q) => q.inStock)).toBe(true);
  });

  it('puts the newest first in the hero, then others', async () => {
    const { home } = await build([]);
    expect(ids(home.hero.items)).toEqual([...ids(items('new', 6)), ...ids(items('any', 6))]);
    expect(home.hero.pool.length).toBeGreaterThan(12);
    expect(home.hero.productMode).toBeUndefined();
  });

  it('shows the admin list in the hero, without a pool, when it is chosen', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const { home } = await build([], { hero: { productMode: 'CHOSEN', productIds: [id] } }, (q) => (q.ids ? [{ id, imageUrl: '/x' }] : items('top', 80)));
    expect(ids(home.hero.items)).toEqual([id]);
    expect(home.hero.pool).toBeUndefined();
  });

  it('goes back to fixed sections when the rotation is off', async () => {
    const { home, queries } = await build(['new_arrivals', 'deals', 'featured'], { rotation: { enabled: false } }, (q) => (q.featured ? [] : items(q.sort, 80)));
    expect(queries.some((q) => q.sort === 'random')).toBe(false);
    expect(JSON.stringify(home)).not.toContain('"pool"');
    expect(ids(home.hero.items)).toEqual(ids(items('newest', 12)));
    expect(rotateHome(home)).toBe(home);
  });
});

describe('what each visit sees', () => {
  it('keeps the newest first and changes the rest', async () => {
    const { home } = await build(['new_arrivals', 'deals', 'category_rows']);
    const visits = Array.from({ length: 30 }, () => rotateHome(home) as any);
    for (const v of visits) {
      const news = ids(section(v, 'new_arrivals').items);
      expect(news.slice(0, 6)).toEqual(ids(items('new', 6)));
      expect(new Set(news).size).toBe(12);
      expect(ids(v.hero.items).slice(0, 6)).toEqual(ids(items('new', 6)));
      expect(v.hero.items).toHaveLength(12);
      expect(section(v, 'deals').items).toHaveLength(6);
      // No product twice between a section and the ones above it.
      const deals = new Set(ids(section(v, 'deals').items));
      expect(ids(section(v, 'category_rows').rows[0].items).some((x) => deals.has(x))).toBe(false);
      expect(JSON.stringify(v)).not.toContain('"pool"');
    }
    const different = (f: (v: any) => any[]) => new Set(visits.map((v) => ids(f(v)).join())).size;
    expect(different((v) => section(v, 'new_arrivals').items)).toBeGreaterThan(20);
    expect(different((v) => section(v, 'deals').items)).toBeGreaterThan(20);
    expect(different((v) => v.hero.items)).toBeGreaterThan(20);
    // The cached answer is shared between visits: it must not change.
    expect(section(home, 'deals').pool).toHaveLength(18);
  });

  it('never shuffles the best sellers, and drops only the ones this visit already showed', async () => {
    const { home } = await build(['new_arrivals', 'best_sellers'], {}, (q) =>
      q.soldDays ? [{ id: 'new3' }, ...items('sold', 20)] : items('new', 80));
    const v = rotateHome(home) as any;
    expect(ids(section(v, 'best_sellers').items)).toEqual(ids(items('sold', 12)));
  });

  it('leaves answers of an API without rotation untouched', () => {
    const old = { sections: [{ key: 'deals', items: items('a', 3) }] };
    expect(rotateHome(old)).toBe(old);
    expect(rotateHome(null)).toBeNull();
  });

  it('draws everything there is when the group is short', () => {
    expect(ids(drawItems(items('a', 3), 6, 2))).toEqual(['a0', 'a1', 'a2']);
    expect(drawItems([], 6, 2)).toEqual([]);
    expect(ids(drawItems(items('a', 9), 4, 9))).toEqual(['a0', 'a1', 'a2', 'a3']);
  });
});

describe('recommendations: places per store', () => {
  const pool = [...items('big', 20).map((p) => ({ ...p, s: 'big' })), ...items('b', 5).map((p) => ({ ...p, s: 'b' })), ...items('c', 5).map((p) => ({ ...p, s: 'c' }))];
  const cap = { group: (p: any) => p.s, max: 3 };

  it('gives a store at most its places while others can fill the strip', () => {
    for (let i = 0; i < 50; i++) {
      const r = pickWeighted(pool, 9, () => 1, Math.random, cap);
      expect(r.filter((p) => p.s === 'big')).toHaveLength(3);
      expect(r).toHaveLength(9);
    }
  });

  it('fills the strip anyway when there are too few stores', () => {
    expect(pickWeighted(pool, 12, () => 1, Math.random, cap)).toHaveLength(12);
  });
});
