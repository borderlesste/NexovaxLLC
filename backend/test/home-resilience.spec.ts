import { CatalogService } from '../src/catalog/catalog.service';
import { normalizeHomeLayout } from '../src/catalog/home-layout';
import { cached } from '../src/common/single-flight';

const product = (id: string) => ({ id });

/** A home page with only "deals" and "new arrivals" on, and listings answered by `answer`. */
function setup(answer: (q: any) => Promise<any[]>) {
  const layout = normalizeHomeLayout({ avoidRepeats: false });
  layout.sections.forEach((s) => (s.enabled = s.key === 'deals' || s.key === 'new_arrivals'));
  const settings = { get: jest.fn(async (k: string) => (k === 'home.layout' ? layout : false)) };
  const catalog = new CatalogService({} as any, settings as any);
  jest.spyOn(catalog, 'categories').mockResolvedValue([] as any);
  jest.spyOn(catalog, 'listProducts').mockImplementation(async (q: any) => ({ items: await answer(q), currency: 'USD' }) as any);
  const build = (onDegraded?: () => void) => (catalog as any).buildHome(onDegraded);
  const items = (home: any, key: string) => home.sections.find((s: any) => s.key === key).items.map((p: any) => p.id);
  return { build, items };
}

describe('home page resilience', () => {
  it('serves a failed section from the last good build instead of leaving it empty', async () => {
    let dealsFail = false;
    const { build, items } = setup(async (q) => {
      if (q.onSale && dealsFail) throw new Error('canceling statement due to statement timeout');
      return q.onSale ? [product('deal-1'), product('deal-2')] : [product(dealsFail ? 'new-2' : 'new-1')];
    });

    const first = await build();
    expect(items(first, 'deals')).toEqual(['deal-1', 'deal-2']);

    dealsFail = true;
    const degraded = jest.fn();
    const second = await build(degraded);
    expect(items(second, 'deals')).toEqual(['deal-1', 'deal-2']); // last good
    expect(items(second, 'new_arrivals')).toEqual(['new-2']); // fresh
    expect(degraded).toHaveBeenCalled();

    // Still remembered for a second failure in a row.
    expect(items(await build(), 'deals')).toEqual(['deal-1', 'deal-2']);
  });

  it('leaves a section empty when it has never loaded', async () => {
    const { build, items } = setup(async (q) => {
      if (q.onSale) throw new Error('timeout');
      return [product('new-1')];
    });
    const degraded = jest.fn();
    const home = await build(degraded);
    expect(items(home, 'deals')).toEqual([]);
    expect(items(home, 'new_arrivals')).toEqual(['new-1']);
    expect(degraded).toHaveBeenCalled();
  });

  it('does not report a degraded build when every section loads', async () => {
    const { build } = setup(async () => [product('p')]);
    const degraded = jest.fn();
    await build(degraded);
    expect(degraded).not.toHaveBeenCalled();
  });
});

describe('cached()', () => {
  afterEach(() => jest.restoreAllMocks());

  it('lets one value expire sooner through ttlFor', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let n = 0;
    const get = () => cached('test:ttlFor', 30_000, async () => ++n, { ttlFor: (v) => (v === 1 ? 5_000 : undefined) });

    expect(await get()).toBe(1);
    now += 4_000;
    expect(await get()).toBe(1); // short-lived value still fresh
    now += 2_000;
    expect(await get()).toBe(2); // expired after 5 s, not 30 s
    now += 20_000;
    expect(await get()).toBe(2); // normal value keeps the 30 s
  });

  it('keeps serving the last good value when a refresh fails with staleOnError', async () => {
    let now = 2_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let fail = false;
    const get = () =>
      cached('test:stale', 1_000, async () => {
        if (fail) throw new Error('down');
        return 'good';
      }, { staleOnError: true });

    expect(await get()).toBe('good');
    fail = true;
    now += 2_000;
    expect(await get()).toBe('good');
  });
});
