jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { CheckoutService } from '../src/checkout/checkout.service';
import { DEFAULT_SECURITY_CONTROLS } from '../src/common/security-controls';
import { distanceUnit, kilometres, PickupDistanceService, postalKey } from '../src/geo/pickup-distance.service';
import { DEFAULT_STORE_PICKUP, isPickupPoint, normalizeStorePickup, pickupPointCode, pickupPointLocation, storePickupProblem } from '../src/shipping/store-pickup';

describe('setting: the buyer chooses where to collect', () => {
  it('is off until somebody turns it on, and settings saved before it still work', () => {
    const { chooseLocation: _new, ...before } = DEFAULT_STORE_PICKUP;
    expect(normalizeStorePickup(before)).toEqual({ ...before, chooseLocation: false });
    expect(storePickupProblem(before)).toBeNull();
    expect(normalizeStorePickup({ ...before, chooseLocation: true }).chooseLocation).toBe(true);
    expect(storePickupProblem({ ...before, chooseLocation: 'yes' })).toContain('inválida');
  });
  it('tells a chosen point from the store pickup the system decides', () => {
    expect([isPickupPoint('PICKUP'), isPickupPoint(pickupPointCode('L1')), pickupPointLocation('PICKUP:L1'), pickupPointLocation('PICKUP')]).toEqual([false, true, 'L1', null]);
  });
});

// Store with a main address (what the system picks) and a second one in Pittsburgh.
describe('checkout with a chosen pickup point', () => {
  const address = { id: 'address', row_version: '1', country_code: 'US', region: 'NJ', postal_code: '07001', city: 'Avenel', line1: '10 Test Street', recipient_name: 'Ana' };
  const point = (id: string, city: string) => ({ location_id: id, seller_id: 'seller', hours: '', id: `from-${id}`, line1: `9 Secret St ${id}`, line2: null, city, region: 'PA', postal_code: '15201', country_code: 'US' });

  function checkout(o: { on?: boolean } = {}) {
    let points = [point('main', 'Harrisburg'), point('west', 'Pittsburgh')];
    let stock = [{ id: 'stock-main', location_id: 'main', available: 5 }, { id: 'stock-west', location_id: 'west', available: 2 }]
      .map((x, i) => ({ ...x, variant_id: 'variant', seller_id: 'seller', ship_from_address_id: `from-${x.location_id}`, origin_country: 'US', fulfillment_priority: i * 90 + 10, pickup_enabled: true }));
    let beforeTx: (() => void) | undefined;
    const db = {
      one: jest.fn(async (sql: string, p?: any[]) => {
        if (sql.includes('from public.addresses')) return { ...address };
        if (sql.includes('cs.idempotency_key')) return null;
        if (sql.includes('seller_ship_from_addresses')) return { ...point('main', 'Harrisburg'), id: p![0], pickup_enabled: true };
        return { id: 'checkout', currency_code: 'USD', amount: '10.00', cfg_id: 'c', acc_id: 'a' };
      }),
      many: jest.fn(async (sql: string) => {
        if (sql.includes("'pickup_hours' as hours")) return points;
        if (sql.includes('from public.checkout_items')) return [{ id: 'item', seller_id: 'seller', variant_id: 'variant', product_id: 'product', quantity: 1, seller_group_id: 'sg', unit_price: '10.00' }];
        if (sql.includes('from public.cart_items')) return [{ seller_id: 'seller', variant_id: 'variant', qty: 1 }];
        if (sql.includes('from public.inventory_items')) return stock;
        return [];
      }),
      exec: jest.fn(async (_sql: string, _p: any[]) => 1),
      tx: jest.fn(async (run: (c: object) => Promise<string>) => { beforeTx?.(); return run({}); }),
    };
    const option = (code: string, amount: string) => ({ code, provider: 'MARKETPLACE', serviceToken: code, amount });
    const shipping = {
      originFor: async () => null, pickupOption: async () => option('PICKUP', '0.00'),
      options: async () => ({ options: [option('FLAT:STANDARD', '5.00'), option('PICKUP', '0.00')], messages: [], liveRates: false }),
    };
    const settings = {
      currency: async () => 'USD',
      get: async (k: string) => (k === 'shipping.pickup' ? { ...DEFAULT_STORE_PICKUP, chooseLocation: o.on !== false } : k === 'security.controls' ? DEFAULT_SECURITY_CONTROLS : k === 'fx.rates' ? { enabled: false, currencies: [] } : undefined),
    };
    const forDestination = jest.fn(async (_c: string, region?: string) => ({ taxName: `${region} Tax`, countryCode: 'US', regionCode: region, rate: region === 'PA' ? '0.06' : '0', reducedRate: null, appliesToShipping: false, pricesIncludeTax: false, calculationProvider: 'RATES' }));
    const svc = new CheckoutService(db as any, settings as any,
      { getCart: async () => ({ id: 'cart', currency: 'USD', groups: [{ sellerId: 'seller', items: [{ productId: 'product', variantId: 'variant', quantity: 1, unitPrice: '10.00', purchasable: true }] }] }), ensureMutableCart: async () => ({ id: 'cart' }) } as any,
      {} as any, { forDestination, classesFor: async () => new Map() } as any, shipping as any,
      { providerFor: () => ({ code: 'STRIPE', environment: 'TEST' }), releaseAbandoned: async () => undefined, startProviderPayment: jest.fn(), moncash: { offer: async () => null, terms: async () => null } } as any,
      { evaluate: async () => ({ errors: [], results: [] }), lockCodes: async () => undefined, guardAttempts: async () => undefined, recordFailures: async () => undefined } as any,
      {} as any, {} as any, { forItems: async () => ({ items: {}, variants: {} }) } as any);
    const calculate = jest.spyOn(svc as any, 'calculate').mockResolvedValue(undefined);
    jest.spyOn(svc, 'resultFor').mockResolvedValue({ checkoutId: 'checkout' } as any);
    const quote = (code?: string) => svc.quote('buyer', { addressId: 'address', shipping: code ? { seller: code } : undefined });
    return {
      svc, calculate, quote,
      onlyPoints: () => { shipping.options = async () => ({ options: [option('PICKUP', '0.00')], messages: [], liveRates: false }); },
      noPoints: () => { points = []; },
      inTransaction: (change: () => void) => { beforeTx = change; },
      sold: (location: string) => { stock = stock.map((s) => (s.location_id === location ? { ...s, available: 0 } : s)); },
      pickupOff: (location: string) => { stock = stock.map((s) => (s.location_id === location ? { ...s, pickup_enabled: false } : s)); },
      place: async (code: string) => svc.placeOrder('buyer', { addressId: 'address', addressVersion: (await quote()).addressVersion!, shipping: { seller: code }, paymentMethod: 'CARD', idempotencyKey: 'checkout-attempt' }),
      reservedFrom: () => db.exec.mock.calls.filter(([sql]) => String(sql).includes('reserve_checkout_inventory')).map(([, p]) => p[2]),
      groupFrom: () => db.one.mock.calls.filter(([sql]) => String(sql).includes('insert into public.checkout_fulfillment_groups')).map(([, p]) => [p![4], p![5]]),
    };
  }

  it('off: the store pickup of always, without points', async () => {
    const q = await checkout({ on: false }).quote();
    expect(q.groups[0].shippingOptions.map((o: any) => o.code)).toEqual(['FLAT:STANDARD', 'PICKUP']);
    await expect(checkout({ on: false }).place('PICKUP:west')).rejects.toMatchObject({ code: 'PICKUP_POINT_UNAVAILABLE' });
  });

  it('on: one option per address with its city, never the street, and never chosen by itself', async () => {
    const f = checkout();
    const q = await f.quote();
    expect(q.groups[0].shippingOptions.map((o: any) => [o.code, o.point?.city])).toEqual([['FLAT:STANDARD', undefined], ['PICKUP:main', 'Harrisburg'], ['PICKUP:west', 'Pittsburgh']]);
    expect(q.groups[0].selectedShipping).toBe('FLAT:STANDARD');
    expect(JSON.stringify(q)).not.toMatch(/Secret|15201|from-/);
    f.onlyPoints();
    expect((await f.quote()).groups[0].selectedShipping).toBeNull();
  });

  it('the price and the tax are those of the chosen address', async () => {
    const q = await checkout().quote('PICKUP:west');
    expect([q.groups[0].selectedShipping, q.shipping, q.taxTotal, q.total]).toEqual(['PICKUP:west', '0.00', '0.60', '10.60']);
    expect((await checkout().quote('FLAT:STANDARD')).total).toBe('15.00');
  });

  it('two points in one city are numbered', async () => {
    const f = checkout();
    (f.svc as any).db.many = async () => [point('a', 'Harrisburg'), point('b', 'harrisburg'), point('c', 'Pittsburgh')];
    const points = (await (f.svc as any).pickupPoints([{ seller_id: 'seller', variant_id: 'v', qty: 1 }], 'US', 'USD')).get('seller');
    expect([...points.values()].map((p: any) => p.options[0].point.number)).toEqual([1, 2, null]);
  });

  it('the order leaves from the chosen address, not from the one the system would pick', async () => {
    const f = checkout();
    await expect(f.place('PICKUP:west')).resolves.toMatchObject({ checkoutId: 'checkout' });
    expect(f.reservedFrom()).toEqual(['stock-west']);
    expect(f.groupFrom()).toEqual([['west', 'from-west']]);
    expect(f.calculate.mock.calls[0].at(-1)).toEqual(new Map([['seller', expect.objectContaining({ city: 'Pittsburgh', region: 'PA' })]]));
    const shipped = checkout();
    await shipped.place('FLAT:STANDARD');
    expect(shipped.reservedFrom()).toEqual(['stock-main']);
  });

  it.each(['sold', 'pickupOff'] as const)('nothing is taken from another address when the point changes at the last moment (%s)', async (change) => {
    const f = checkout();
    f.inTransaction(() => f[change]('west'));
    await expect(f.place('PICKUP:west')).rejects.toMatchObject({ code: 'PICKUP_POINT_UNAVAILABLE' });
    expect(f.reservedFrom()).toEqual([]);
  });

  it('without any address with the whole order the pickup is not offered', async () => {
    const f = checkout();
    f.noPoints();
    expect((await f.quote('PICKUP:west')).groups[0]).toMatchObject({ selectedShipping: 'FLAT:STANDARD', shippingOptions: [{ code: 'FLAT:STANDARD' }] });
    await expect(f.place('PICKUP')).rejects.toMatchObject({ code: 'SHIPPING_OPTION_UNAVAILABLE' });
  });
});

describe('approximate distance', () => {
  const harrisburg = { lat: 40.2737, lng: -76.88442 }, pittsburgh = { lat: 40.44062, lng: -79.99589 };
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('measures over the Earth, in the unit of the country', () => {
    expect(kilometres(harrisburg, pittsburgh)).toBeGreaterThan(260);
    expect(kilometres(harrisburg, pittsburgh)).toBeLessThan(268);
    expect(kilometres(harrisburg, harrisburg)).toBe(0);
    expect(['US', 'DO', 'HT', null].map(distanceUnit)).toEqual(['mi', 'km', 'km', 'km']);
  });
  it('asks for the postal code as the source has it', () => {
    expect([postalKey('US', '17101-1234'), postalKey('US', 'x'), postalKey('CA', 'm5v 2t6'), postalKey('DO', '10101'), postalKey('DO', null), postalKey('GB', '../../x')]).toEqual(['17101', null, 'M5V', '10101', null, null]);
  });

  const places: Record<string, any> = {
    '/postal/US/17101': [{ countryCode: 'US', latitude: 40.2618, longitude: -76.8831 }],
    '/places/5192726': { countryCode: 'US', latitude: harrisburg.lat, longitude: harrisburg.lng },
    '/places/5206379': { countryCode: 'US', latitude: pittsburgh.lat, longitude: pittsburgh.lng },
  };
  const row = (city: string, city_id: string | null, postal_code: string | null = null) => ({ city, city_id, postal_code, region: 'PA', country_code: 'US' });

  function service(o: { on?: boolean; buyer?: any; rows?: any[]; answer?: (path: string) => any } = {}) {
    const cache = new Map<string, any>();
    const db = {
      one: jest.fn(async (sql: string, p: any[]) => (sql.includes('from public.addresses') ? (p[1] === 'buyer' ? o.buyer ?? null : null) : p[1] === 'pittsburgh' ? { id: '5206379', name: 'Pittsburgh', admin1_code: 'PA' } : null)),
      many: jest.fn(async (sql: string, p: any[]): Promise<any[]> => {
        if (sql.includes('inventory_locations')) return o.rows ?? [{ id: 'main', ...row('Harrisburg', '5192726', '17101') }, { id: 'west', ...row('Pittsburgh', '5206379') }];
        if (sql.includes('nx_geo_coordinates')) return p[2].map((code: string, i: number) => cache.get(`${p[0][i]}:${code}`)).filter(Boolean);
        return [];
      }),
      exec: jest.fn(async (_sql: string, [kind, country_code, code, lat, lng]: any[]) => { cache.set(`${kind}:${code}`, { kind, country_code, code, lat, lng, stale: false }); return 1; }),
    };
    const asked: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      const path = String(url).replace('https://countries.dev', '');
      asked.push(path);
      const a = o.answer ? o.answer(path) : places[path];
      return { ok: a !== undefined && a !== 500, status: a === undefined ? 404 : a === 500 ? 500 : 200, json: async () => a } as any;
    }) as any;
    const svc = new PickupDistanceService(db as any, { get: async () => ({ chooseLocation: o.on !== false }) } as any);
    return { svc, asked, db, cache };
  }
  const locations = ['main', 'west'];

  it('off: nothing is measured and nobody is asked', async () => {
    const f = service({ on: false });
    expect(await f.svc.distances('buyer', { lat: 1, lng: 1, locations })).toEqual({ from: null, unit: 'km', distances: {} });
    expect(f.asked).toEqual([]);
  });

  it('from the position of the buyer, asking for each place only once', async () => {
    const f = service();
    const from = { lat: 40.27, lng: -76.88, locations };
    const first = await f.svc.distances('buyer', from);
    expect(first).toEqual({ from: 'GPS', unit: 'mi', distances: { main: { value: 1 }, west: { value: 164 } } });
    const asked = f.asked.length;
    expect(await f.svc.distances('buyer', from)).toEqual(first);
    expect(f.asked).toHaveLength(asked);
    // Only places leave the server: never the position of the buyer.
    expect(f.asked.sort()).toEqual(['/places/5192726', '/places/5206379', '/postal/US/17101']);
    expect(JSON.stringify([...f.cache.keys()])).not.toContain('40.27');
  });

  it('from an address of the buyer, never from one of somebody else', async () => {
    const f = service({ buyer: row('Harrisburg', '5192726') });
    // The buyer has no postal code: between centres of the same city there is no distance to give.
    expect(await f.svc.distances('buyer', { addressId: 'a', locations })).toEqual({ from: 'ADDRESS', unit: 'mi', distances: { main: { sameCity: true }, west: { value: 164 } } });
    expect(await f.svc.distances('other', { addressId: 'a', locations })).toEqual({ from: null, unit: 'mi', distances: {} });
  });

  it('from a city of the catalog; a made up one is never asked outside', async () => {
    const f = service();
    expect((await f.svc.distances('buyer', { city: 'Pittsburgh', country: 'US', locations })).distances).toEqual({ main: { value: 164 }, west: { sameCity: true } });
    const g = service();
    expect(await g.svc.distances('buyer', { city: 'Nowhere', country: 'US', locations })).toMatchObject({ from: null, distances: {} });
    expect(g.asked).toEqual([]);
  });

  it('a failure of the source leaves the point without distance and is not remembered; an unknown place is', async () => {
    const f = service({ answer: (p) => (p === '/places/5206379' ? 500 : places[p]) });
    expect((await f.svc.distances('buyer', { lat: 40.27, lng: -76.88, locations })).distances).toEqual({ main: { value: 1 } });
    expect([...f.cache.keys()]).not.toContain('CITY:5206379');
    const g = service({ rows: [{ id: 'x', ...row('Pueblo', String(1_000_000_000_005), '99999') }] });
    expect((await g.svc.distances('buyer', { lat: 1, lng: 1, locations })).distances).toEqual({});
    expect(g.asked).toEqual(['/postal/US/99999']);
    expect(g.cache.get('POSTAL:99999').lat).toBeNull();
  });

  it('an answer about another country is not used', async () => {
    const f = service({ answer: () => ({ countryCode: 'FR', latitude: 48, longitude: 2 }) });
    expect((await f.svc.distances('buyer', { lat: 40.27, lng: -76.88, locations })).distances).toEqual({});
    expect(f.cache.size).toBe(0);
  });

  it('before the migration the points are shown without distance', async () => {
    const f = service();
    const many = f.db.many.getMockImplementation()!;
    f.db.many.mockImplementation(async (sql: string, p: any[]) => { if (sql.includes('nx_geo_coordinates')) throw new Error('relation does not exist'); return many(sql, p); });
    expect((await f.svc.distances('buyer', { lat: 40.27, lng: -76.88, locations })).distances).toEqual({});
  });
});
