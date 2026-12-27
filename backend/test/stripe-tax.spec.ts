import { StripeTaxService, stateCode } from '../src/tax/stripe-tax.service';

describe('Stripe Tax', () => {
  it('normalizes US states', () => {
    expect(stateCode('US', 'California')).toBe('CA');
    expect(stateCode('US', 'ny')).toBe('NY');
    expect(stateCode('US', 'New York')).toBe('NY');
    expect(stateCode('US', '')).toBeUndefined();
  });

  it('maps lines to Stripe and reads the tax per reference', async () => {
    const created: any[] = [];
    const stripe: any = {
      enabled: true,
      api: {
        tax: {
          calculations: {
            create: async (p: any) => { created.push(p); return { id: 'taxcalc_1', shipping_cost: { amount_tax: 0 } }; },
            listLineItems: async function* () {
              yield { reference: 'item-1', amount_tax: 725 };
            },
          },
        },
      },
    };
    const svc = new StripeTaxService({} as any, stripe);
    const r = await svc.calculate('USD', { country_code: 'US', region: 'California', postal_code: '94105', city: 'San Francisco', line1: '1 Market St' }, [
      { reference: 'item-1', amount: 10000n, quantity: 2, taxClass: 'STANDARD' },
      { reference: 'ship:g1', amount: 699n, shipping: true },
      { reference: 'zero', amount: 0n },
    ]);
    expect(r.id).toBe('taxcalc_1');
    expect(r.byRef.get('item-1')).toBe(725n);
    expect(r.total).toBe(725n);
    const p = created[0];
    expect(p.customer_details.address).toMatchObject({ country: 'US', state: 'CA', postal_code: '94105' });
    expect(p.line_items).toEqual([
      { reference: 'item-1', amount: 10000, quantity: 2, tax_code: 'txcd_99999999', tax_behavior: 'exclusive' },
    ]);
    // Stripe rejects the shipping tax code on a line item: shipping goes in shipping_cost.
    expect(p.shipping_cost).toEqual({ amount: 699, tax_behavior: 'exclusive', tax_code: 'txcd_92010001' });
  });

  it('sends each tax class with its own Stripe code', async () => {
    const created: any[] = [];
    const stripe: any = {
      enabled: true,
      api: { tax: { calculations: {
        create: async (p: any) => { created.push(p); return { id: 'taxcalc_3' }; },
        listLineItems: async function* () { yield { reference: 'shirt', amount_tax: 0 }; },
      } } },
    };
    const svc = new StripeTaxService({} as any, stripe);
    await svc.calculate('USD', { country_code: 'US', region: 'PA', postal_code: '17101' }, [
      { reference: 'shirt', amount: 2000n, taxClass: 'CLOTHING' },
      { reference: 'bag', amount: 3000n, taxClass: 'STANDARD' },
      { reference: 'free', amount: 1000n, taxClass: 'EXEMPT' },
      { reference: 'none', amount: 1000n },
    ]);
    expect(created[0].line_items.map((l: any) => [l.reference, l.tax_code])).toEqual([
      ['shirt', 'txcd_30011000'], ['bag', 'txcd_99999999'], ['free', 'txcd_00000000'], ['none', 'txcd_99999999'],
    ]);
  });

  it('adds up the shipping of several sellers and splits its tax back', async () => {
    const created: any[] = [];
    const stripe: any = {
      enabled: true,
      api: {
        tax: {
          calculations: {
            create: async (p: any) => { created.push(p); return { id: 'taxcalc_2', shipping_cost: { amount_tax: 100 } }; },
            listLineItems: async function* () { yield { reference: 'item-1', amount_tax: 500 }; },
          },
        },
      },
    };
    const svc = new StripeTaxService({} as any, stripe);
    const r = await svc.calculate('USD', { country_code: 'US', region: 'TX', postal_code: '73301' }, [
      { reference: 'item-1', amount: 6000n },
      { reference: 'ship:a', amount: 300n, shipping: true },
      { reference: 'ship:b', amount: 700n, shipping: true },
    ]);
    expect(created[0].shipping_cost.amount).toBe(1000);
    expect(r.byRef.get('ship:a')).toBe(30n);
    expect(r.byRef.get('ship:b')).toBe(70n);
    expect(r.total).toBe(600n);
  });

  describe('orders collected at the store', () => {
    const buyer = { country_code: 'US', region: 'NJ', postal_code: '08601', city: 'Trenton', line1: '1 Main St' };
    const shop = { country_code: 'US', region: 'Pennsylvania', postal_code: '17101', city: 'Harrisburg', line1: '200 Market St' };
    const setup = (fail?: 'location' | 'calculation') => {
      const created: any[] = [];
      const raw = jest.fn(async () => { if (fail === 'location') throw new Error('not allowed'); return { id: 'taxloc_1' }; });
      const stripe: any = {
        enabled: true, environment: 'LIVE',
        api: {
          rawRequest: raw,
          tax: { calculations: {
            create: async (...a: any[]) => {
              if (fail === 'calculation' && a[0].line_items.some((l: any) => l.performance_location)) throw new Error('not_allowed');
              created.push(a);
              return { id: 'taxcalc_4' };
            },
            listLineItems: async function* () { yield { reference: 'pick', amount_tax: 60 }; },
          } },
        },
      };
      const svc = new StripeTaxService({} as any, stripe);
      (svc as any).logger = { warn() {} };
      return { svc, created, raw };
    };
    const mixed = [{ reference: 'pick', amount: 1000n, place: shop }, { reference: 'ship', amount: 2000n, place: null }, { reference: 'free', amount: 500n, taxClass: 'EXEMPT' as const, place: shop }];

    it('are taxed at the address of the store when the whole cart is collected there', async () => {
      const { svc, created, raw } = setup();
      await svc.calculate('USD', buyer, [{ reference: 'pick', amount: 1000n, place: shop }, { reference: 'ship:g', amount: 0n, shipping: true, place: shop }]);
      expect(created[0]).toHaveLength(1);
      expect(created[0][0].customer_details.address).toMatchObject({ state: 'PA', postal_code: '17101', city: 'Harrisburg' });
      expect(created[0][0].line_items[0]).not.toHaveProperty('performance_location');
      expect(raw).not.toHaveBeenCalled();
    });

    it('use the place of the store line by line when other products are shipped, and create it once', async () => {
      const { svc, created, raw } = setup();
      expect((await svc.calculate('USD', buyer, mixed)).placesRefused).toBe(false);
      await svc.calculate('USD', buyer, mixed);
      expect(raw).toHaveBeenCalledTimes(1);
      expect((raw.mock.calls as any)[0].slice(0, 3)).toEqual(['POST', '/v1/tax/locations', { type: 'performance', address: expect.objectContaining({ state: 'PA', postal_code: '17101' }) }]);
      expect(created[0][0].customer_details.address).toMatchObject({ state: 'NJ' });
      expect(created[0][0].line_items.map((l: any) => [l.reference, l.performance_location])).toEqual([['pick', 'taxloc_1'], ['ship', undefined], ['free', undefined]]);
      expect(created[0][1]).toEqual({ apiVersion: '2025-05-28.basil' });
    });

    it.each(['location', 'calculation'] as const)('never block the purchase when Stripe refuses the %s', async (what) => {
      const { svc, created } = setup(what);
      const r = await svc.calculate('USD', buyer, mixed, { cache: true });
      expect([r.id, r.placesRefused]).toEqual(['taxcalc_4', true]); // told to the order, which keeps the address really used
      expect((await svc.calculate('USD', buyer, mixed, { cache: true })).placesRefused).toBe(true);
      expect(created).toHaveLength(1);
      expect(created[0]).toHaveLength(1);
      expect(created[0][0].line_items.some((l: any) => l.performance_location)).toBe(false);
    });
  });
});
