import { ShippingService } from '../src/shipping/shipping.service';

const item = (over: Record<string, unknown> = {}) => ({
  title: 'Camiseta', qty: 2, unit_price: '25.00', currency_code: 'USD', weight_value: '0.5', weight_unit: 'kg',
  sku: 'TS-01', hs_code: '6109.10', country_of_origin_code: 'US', brand: 'Nexovax', seller_slug: 'tienda', ...over,
});

function serviceWithShippoSpy() {
  const customsDeclaration = jest.fn().mockResolvedValue('cust_123');
  const svc = new ShippingService({} as any, {} as any, { customsDeclaration } as any);
  return { svc, customsDeclaration };
}

describe('Shippo customs declaration (multi-unit parcels)', () => {
  it('declares the line total: 2 units of 0.5 kg / US$25 -> 1 kg / US$50', () => {
    const { lines, declared } = ShippingService.customsLines('US', [item()]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ quantity: 2, net_weight: '1.000', mass_unit: 'kg', value_amount: '50.00', value_currency: 'USD', tariff_number: '610910' });
    expect(declared).toBe(50);
  });

  it('converts legacy weights in ounces, pounds and grams to kg', () => {
    expect(ShippingService.toKg(16, 'oz')).toBeCloseTo(0.4536, 4);
    expect(ShippingService.toKg(1, 'OZ')).toBeCloseTo(0.02835, 5);
    expect(ShippingService.toKg(2, 'lb')).toBeCloseTo(0.9072, 4);
    expect(ShippingService.toKg(500, 'g')).toBeCloseTo(0.5, 6);
    expect(ShippingService.toKg(1.2, null)).toBe(1.2);
    const { lines } = ShippingService.customsLines('US', [item({ qty: 3, weight_value: '8', weight_unit: 'oz' })]);
    expect(lines[0].net_weight).toBe((8 * 0.028349523125 * 3).toFixed(3)); // 0.680 kg
  });

  it('sums money exactly (no float drift) and skips lines with no units in the parcel', () => {
    const { lines, declared } = ShippingService.customsLines('US', [item({ qty: 3, unit_price: '0.10' }), item({ qty: 0 })]);
    expect(lines).toHaveLength(1);
    expect(lines[0].value_amount).toBe('0.30');
    expect(declared).toBe(0.3);
  });

  it('outbound and return labels send the multiplied lines to Shippo', async () => {
    const { svc, customsDeclaration } = serviceWithShippoSpy();
    await expect((svc as any).customsFor('US', 'Seller', 'NX-1', [item()])).resolves.toBe('cust_123');
    const sent = customsDeclaration.mock.calls[0][0];
    expect(sent.eelPfc).toBe('NOEEI_30_37_a');
    expect(sent.items[0]).toMatchObject({ quantity: 2, net_weight: '1.000', value_amount: '50.00' });
  });

  it('uses the multiplied total for the US$2,500 AES threshold', async () => {
    const { svc, customsDeclaration } = serviceWithShippoSpy();
    await expect((svc as any).customsFor('US', 'Seller', 'NX-2', [item({ qty: 101 })])).rejects.toMatchObject({ code: 'CUSTOMS_ITN_REQUIRED' });
    expect(customsDeclaration).not.toHaveBeenCalled();
  });
});
