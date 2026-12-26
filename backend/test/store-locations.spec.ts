import { allocateStock, DEFAULT_STORE_LOCATIONS, LocationStock, normalizeStoreLocations, restockParts, storeLocationsProblem } from '../src/shipping/store-locations';

const at = (locationId: string, country: string, priority: number, variantId: string, available: number): LocationStock => ({ locationId, country, priority, variantId, available });
/** «variant×qty from location» of every line, and what is missing. */
const plan = (lines: [string, number][], stock: LocationStock[], destination?: string | null) =>
  allocateStock(lines.map(([variantId, qty]) => ({ variantId, qty, line: variantId })), stock, destination)
    .flatMap((r) => [...r.taken.map((t) => `${r.line}x${t.qty}@${t.from.locationId}`), ...(r.missing ? [`${r.line} missing ${r.missing}`] : [])]);

describe('which address an order leaves from', () => {
  const stores = [at('main', 'US', 10, 'a', 5), at('main', 'US', 10, 'b', 5), at('rd', 'DO', 100, 'a', 5), at('rd', 'DO', 100, 'b', 5)];

  it('one address: always that one, whatever the buyer’s country', () => {
    const one = stores.slice(0, 2);
    expect(plan([['a', 2], ['b', 1]], one, 'DO')).toEqual(['ax2@main', 'bx1@main']);
    expect(plan([['a', 9]], one, 'US')).toEqual(['ax5@main', 'a missing 4']);
  });

  it('the address of the buyer’s country goes before the main one', () => {
    expect(plan([['a', 2], ['b', 1]], stores, 'DO')).toEqual(['ax2@rd', 'bx1@rd']);
    expect(plan([['a', 2], ['b', 1]], stores, 'US')).toEqual(['ax2@main', 'bx1@main']);
    expect(plan([['a', 2]], stores, 'HT')).toEqual(['ax2@main']);
    expect(plan([['a', 2]], stores, null)).toEqual(['ax2@main']);
  });

  it('prefers one address with everything to splitting the order', () => {
    const s = [at('main', 'US', 10, 'a', 5), at('main', 'US', 10, 'b', 0), at('pa', 'US', 100, 'a', 1), at('ca', 'US', 101, 'a', 5), at('ca', 'US', 101, 'b', 5)];
    expect(plan([['a', 2], ['b', 1]], s, 'US')).toEqual(['ax2@ca', 'bx1@ca']);
  });

  it('two addresses of the country before one abroad, and one abroad before mixing countries', () => {
    const together = [at('main', 'US', 10, 'a', 5), at('ca', 'US', 100, 'b', 5), at('rd', 'DO', 101, 'a', 5), at('rd', 'DO', 101, 'b', 5)];
    expect(plan([['a', 1], ['b', 1]], together, 'US')).toEqual(['ax1@main', 'bx1@ca']);
    const missing = [at('main', 'US', 10, 'a', 5), at('rd', 'DO', 101, 'a', 5), at('rd', 'DO', 101, 'b', 5)];
    expect(plan([['a', 1], ['b', 1]], missing, 'US')).toEqual(['ax1@rd', 'bx1@rd']);
  });

  it('splits only when no address has enough, and never sells the same unit twice', () => {
    expect(plan([['a', 7]], stores, 'DO')).toEqual(['ax5@rd', 'ax2@main']);
    expect(plan([['a', 4], ['a', 4]], stores, 'DO')).toEqual(['ax4@rd', 'ax1@rd', 'ax3@main']);
    expect(plan([['c', 1]], stores, 'US')).toEqual(['c missing 1']);
  });
});

describe('units of a cancelled order going back', () => {
  const row = (id: string, qty: number, part: number | null, location: string | null) => ({ id, variant_id: `v${id}`, seller_id: 's', qty, part, location });
  const parts = (...rows: ReturnType<typeof row>[]) => restockParts(rows).map((p) => [p.variant_id, p.location, p.qty]);

  it('returns to each address what left from it', () => {
    expect(parts(row('1', 5, 3, 'A'), row('1', 5, 2, 'B'), row('2', 1, 1, 'B'))).toEqual([['v1', 'A', 3], ['v1', 'B', 2], ['v2', 'B', 1]]);
  });

  it('never adds more or less than what was bought', () => {
    expect(parts(row('1', 2, 2, 'A'), row('1', 2, 2, 'B'))).toEqual([['v1', 'A', 2]]);
    expect(parts(row('1', 4, 1, 'A'), row('1', 4, 1, 'B'))).toEqual([['v1', 'A', 3], ['v1', 'B', 1]]);
    expect(parts(row('1', 3, null, null))).toEqual([['v1', null, 3]]);
  });
});

describe('setting shipping.locations', () => {
  it('is off by default and ignores invalid values', () => {
    expect(DEFAULT_STORE_LOCATIONS).toEqual({ enabled: false, maxPerStore: 5 });
    expect(normalizeStoreLocations(undefined)).toEqual({ enabled: false, maxPerStore: 5 });
    expect(normalizeStoreLocations({ enabled: 'yes', maxPerStore: 1000 })).toEqual({ enabled: false, maxPerStore: 5 });
    expect(normalizeStoreLocations({ enabled: true, maxPerStore: 12, extra: 1 })).toEqual({ enabled: true, maxPerStore: 12 });
  });

  it('refuses what an administrator can’t save', () => {
    expect(storeLocationsProblem({ enabled: true, maxPerStore: 2 })).toBeNull();
    for (const bad of [null, [], {}, { enabled: 1, maxPerStore: 5 }, { enabled: true, maxPerStore: 1 }, { enabled: true, maxPerStore: 51 }, { enabled: true, maxPerStore: 2.5 }]) expect(storeLocationsProblem(bad)).toEqual(expect.any(String));
  });
});
