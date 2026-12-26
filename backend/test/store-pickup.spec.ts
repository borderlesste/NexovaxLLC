jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { CheckoutService } from '../src/checkout/checkout.service';
import { DEFAULT_STORE_PICKUP, normalizeStorePickup, storePickupProblem } from '../src/shipping/store-pickup';

describe('store pickup', () => {
  it('settings: unknown values fall back, and the form says what is wrong', () => {
    expect(normalizeStorePickup(undefined)).toEqual(DEFAULT_STORE_PICKUP);
    expect(normalizeStorePickup({ collectDays: 1, reminderDays: 5, extendDays: 0, maxExtensions: 99, newStoresEnabled: false }))
      .toEqual({ collectDays: 1, reminderDays: 0, extendDays: 7, maxExtensions: 2, newStoresEnabled: false, chooseLocation: false });
    expect(storePickupProblem(DEFAULT_STORE_PICKUP)).toBeNull();
    for (const bad of [null, { ...DEFAULT_STORE_PICKUP, collectDays: 0 }, { ...DEFAULT_STORE_PICKUP, reminderDays: 7 }, { ...DEFAULT_STORE_PICKUP, extendDays: 1.5 }, { ...DEFAULT_STORE_PICKUP, maxExtensions: 11 }, { ...DEFAULT_STORE_PICKUP, newStoresEnabled: 'yes' }])
      expect(storePickupProblem(bad)).toMatch(/^Retiro en tienda/);
  });

  /** Two stores of Pennsylvania (6 %) and a buyer of New Jersey (6.625 %). */
  describe('tax', () => {
    const rates: Record<string, string> = { PA: '0.06', NJ: '0.06625' };
    const taxOf = (region?: string | null) => ({ countryCode: 'US', taxName: `${region} Sales Tax`, rate: rates[region ?? ''] ?? '0', reducedRate: null, pricesIncludeTax: false, appliesToShipping: true, calculationProvider: 'RATES', regionCode: region });
    const forDestination = jest.fn(async (_c?: string, region?: string) => taxOf(region));
    const opt = (code: string, amount: string) => ({ code, provider: 'MARKETPLACE', amount, estimatedDays: 1, description: '' });
    const place = { line1: '200 Market St', line2: null, city: 'Harrisburg', region: 'PA', postal_code: '17101', country_code: 'US' };
    const group = (sellerId: string) => ({ sellerId, items: [{ productId: `p-${sellerId}`, variantId: `v-${sellerId}`, quantity: 1, unitPrice: '100.00', purchasable: true }] });

    const quote = async (sellers: string[], shipping: Record<string, string>) => {
      const svc = new CheckoutService({ many: async () => [], one: async () => null } as any, { get: async () => undefined, currency: async () => 'USD' } as any,
        { getCart: async () => ({ id: 'cart', currency: 'USD', groups: sellers.map(group) }) } as any, {} as any, { forDestination, classesFor: async () => new Map() } as any, {} as any,
        { providerFor: () => null, moncash: { offer: async () => null } } as any, { evaluate: async () => ({ errors: [], results: [] }), guardAttempts: async () => undefined, recordFailures: async () => undefined } as any,
        {} as any, {} as any, {} as any);
      const self = svc as any;
      self.buyerAddress = async () => ({ id: 'a', country_code: 'US', region: 'NJ', row_version: '1' });
      self.destinationBlocks = async () => new Map();
      self.groupOptions = async () => new Map(sellers.map((s) => {
        const options = [opt('FLAT:STANDARD', '10.00'), opt('PICKUP', '0.00')];
        return [s, { options, messages: [], liveRates: false, origins: [{ id: 'o', country: 'US', place, options }] }];
      }));
      return svc.quote('buyer', { addressId: 'a', shipping });
    };

    it('a shipped order pays the tax of the buyer, a collected one the tax of the store', async () => {
      const shipped = await quote(['s1'], { s1: 'FLAT:STANDARD' });
      expect([shipped.taxTotal, shipped.tax.name, shipped.tax.rate]).toEqual(['7.29', 'NJ Sales Tax', 0.06625]);
      const collected = await quote(['s1'], { s1: 'PICKUP' });
      expect([collected.taxTotal, collected.tax.name, collected.tax.rate, collected.total]).toEqual(['6.00', 'PA Sales Tax', 0.06, '106.00']);
    });

    it('a cart with both keeps each store with its own', async () => {
      const q = await quote(['s1', 's2'], { s1: 'PICKUP', s2: 'FLAT:STANDARD' });
      expect(q.groups.map((g: any) => g.tax)).toEqual(['6.00', '7.29']);
      expect(q.taxTotal).toBe('13.29');
      expect(q.tax.rate).toBe(0); // no single rate to show
      expect(JSON.stringify(q)).not.toContain('Market St'); // the address of the store is for who already bought
    });

    /** What the order keeps as evidence (placeOrder → calculate). */
    const evidence = async (pickups: Map<string, any>) => {
      const rows: { sql: string; args: any[] }[] = [];
      const db = { one: async (sql: string) => (sql.includes('max(revision)') ? { r: 1 } : { id: 'run', decimal_places: 2 }), many: async () => [], exec: async (sql: string, args: any[]) => { rows.push({ sql, args }); return 1; } };
      const svc = new CheckoutService(db as any, {} as any, {} as any, {} as any, { forDestination } as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any) as any;
      svc.commissionRule = async () => null;
      const items = ['s1', 's2'].map((s) => ({ id: `i-${s}`, seller_id: s, product_id: 'p', variant_id: 'v', category_id: 'c', quantity: 1, unit_price: '100.00', tax_class: 'STANDARD' }));
      await svc.calculate({}, 'session', 'USD', items, new Map(), 'corr', 'US', [], undefined, [], { country_code: 'US', region: 'NJ' }, pickups);
      const tax = (table: string) => rows.filter((r) => r.sql.includes(`insert into public.${table}`)).map((r) => JSON.parse(r.args.find((a) => typeof a === 'string' && a.startsWith('{"engine"'))).tax);
      return { item: tax('checkout_item_financial_snapshots'), seller: tax('checkout_seller_financial_snapshots'), order: tax('checkout_financial_snapshots')[0] };
    };

    it('the order keeps where each store was taxed', async () => {
      const none = await evidence(new Map());
      expect(none.order).toMatchObject({ code: 'NJ Sales Tax', rate: '0.06625', region: 'NJ' });
      expect(none.order).not.toHaveProperty('place');
      const both = await evidence(new Map([['s1', place], ['s2', place]]));
      expect(both.order).toMatchObject({ code: 'PA Sales Tax', rate: '0.06', region: 'PA', place: 'STORE_PICKUP' });
      const one = await evidence(new Map([['s1', place]]));
      expect(one.item.map((t: any) => [t.region, t.amount, t.place])).toEqual([['PA', '6.00', 'STORE_PICKUP'], ['NJ', '6.63', undefined]]);
      expect(one.seller.map((t: any) => t.region)).toEqual(['PA', 'NJ']);
      expect(one.order).toMatchObject({ rate: null, mixed: true, region: 'NJ' });
    });
  });
});
