import { DEFAULT_HUB_DELIVERY, MAX_PILOT_HUBS, boxCodeText, cleanBoxCode, hubFeeText, hubStoreCountries, invalidHubDelivery, newBoxCode, newDeliveryCode, normalizeHubDelivery, packageSize, sortByDistance, validBoxCode } from '../src/hubs/hub-delivery';
import { toMinor } from '../src/common/money';

describe('Hub packages: fee, size and codes', () => {
  const { S, M, L } = DEFAULT_HUB_DELIVERY.sizes;
  const fee = (value: string, t: typeof S) => hubFeeText(toMinor(value), t);

  it('charges a percentage between a minimum and a maximum', () => {
    expect([fee('10', S), fee('50', S), fee('30.10', S), fee('500', S), fee('0', S)]).toEqual(['1.50', '2.50', '1.51', '5.00', '1.50']);
    expect([fee('20', M), fee('100', M), fee('900', M)]).toEqual(['3.00', '8.00', '12.00']);
    expect([fee('10', L), fee('100', L), fee('900', L)]).toEqual(['6.00', '12.00', '25.00']);
  });

  it('takes the largest size and goes one up when the units outgrow the box', () => {
    expect(packageSize([{ size: 'S', quantity: 4 }], 4)).toBe('S');
    expect(packageSize([{ size: 'S', quantity: 5 }], 4)).toBe('M');
    expect(packageSize([{ size: 'S', quantity: 17 }], 4)).toBe('L');
    expect(packageSize([{ size: 'S', quantity: 1 }, { size: 'M', quantity: 1 }], 4)).toBe('M');
    expect(packageSize([{ size: 'L', quantity: 5 }], 4)).toBeNull();
    expect(packageSize([{ size: 'S', quantity: 2 }], 1)).toBe('M');
    // A product without a declared size never travels through a Hub.
    expect(packageSize([{ size: 'S', quantity: 1 }, { size: null, quantity: 1 }], 4)).toBeNull();
    expect(packageSize([], 4)).toBeNull();
  });

  it('box codes survive how people type them, and catch typing errors', () => {
    for (let i = 0; i < 300; i++) {
      const code = newBoxCode();
      expect(code).toMatch(/^[2-9A-HJKMNP-RT-Y]{7}$/);
      expect(cleanBoxCode(` ${boxCodeText(code).toLowerCase()} `)).toBe(code);
      const at = i % 7;
      const wrong = code.slice(0, at) + (code[at] === 'A' ? 'B' : 'A') + code.slice(at + 1);
      expect(validBoxCode(wrong)).toBe(false);
      const j = i % 5;
      const swapped = code.slice(0, j) + code[j + 1] + code[j] + code.slice(j + 2);
      expect(validBoxCode(swapped)).toBe(swapped === code);
    }
    expect(validBoxCode('')).toBe(false);
    expect(newDeliveryCode()).toMatch(/^\d{6}$/);
  });

  it('lists the Hubs of the city first, whatever the accents', () => {
    const hubs = [{ name: 'C', city: 'Moca', region: 'Espaillat' }, { name: 'B', city: 'Higüey', region: 'La Altagracia' }, { name: 'A', city: 'Bávaro', region: 'La Altagracia' }];
    expect(sortByDistance(hubs, { city: 'higuey', region: 'la altagracia' }).map((h) => h.name)).toEqual(['B', 'A', 'C']);
  });
});

describe('Hub packages: settings', () => {
  const ok = { ...DEFAULT_HUB_DELIVERY };

  it('no country can be opened until the launch checks are ticked', () => {
    expect(invalidHubDelivery({ ...ok, countries: ['DO'] })).toMatch(/Todavía no se puede abrir un país/);
    expect(normalizeHubDelivery({ ...ok, countries: ['DO'] }).countries).toEqual([]);
    expect(invalidHubDelivery({ ...ok, countries: ['DO', 'HT'] }, true)).toBeNull();
    expect(normalizeHubDelivery({ ...ok, countries: ['HT', 'US'] }, true).countries).toEqual(['HT']);
  });

  it('the pilot: countries getting ready, Hubs that take part and payment by card', () => {
    const a = '0b0c7f0e-6f0f-4c54-9d5c-1d1f7a9d6a11';
    // Settings saved before the pilot existed: nobody prepares anything, every Hub takes part and only the card is accepted.
    const { prepareCountries: _p, pilotHubs: _h, cardOnly: _c, ...old } = ok;
    expect(invalidHubDelivery(old)).toBeNull();
    expect(normalizeHubDelivery(old)).toMatchObject({ prepareCountries: [], pilotHubs: [], cardOnly: true });
    // Preparing a country needs none of the launch checks: buyers see nothing yet.
    expect(invalidHubDelivery({ ...ok, prepareCountries: ['DO'] })).toBeNull();
    expect(normalizeHubDelivery({ ...ok, prepareCountries: ['DO', 'US'] as any, pilotHubs: [a, a], cardOnly: false })).toMatchObject({ countries: [], prepareCountries: ['DO'], pilotHubs: [a], cardOnly: false });
    expect(hubStoreCountries({ countries: ['HT'], prepareCountries: ['DO'] })).toEqual(['DO', 'HT']);
    expect(invalidHubDelivery({ ...ok, prepareCountries: ['US'] as any })).toMatch(/República Dominicana y Haití/);
    expect(invalidHubDelivery({ ...ok, pilotHubs: ['x'] })).toMatch(/Hubs para el piloto/);
    expect(invalidHubDelivery({ ...ok, pilotHubs: Array(MAX_PILOT_HUBS + 1).fill(a) })).toMatch(/Hubs para el piloto/);
  });

  it('refuses values that make no sense and repairs stored ones', () => {
    expect(invalidHubDelivery(ok)).toBeNull();
    expect(invalidHubDelivery({ ...ok, countries: ['US'] }, true)).toMatch(/República Dominicana y Haití/);
    expect(invalidHubDelivery({ ...ok, sizes: { ...ok.sizes, S: { percent: 5, min: 6, max: 5 } } })).toMatch(/mínimo/);
    expect(invalidHubDelivery({ ...ok, codeAttempts: 0 })).toMatch(/intentos/);
    expect(invalidHubDelivery({ ...ok, storageDays: 3, reminderDays: 3 })).toMatch(/recordatorio/);
    expect(invalidHubDelivery({ ...ok, transitDays: 0 })).toMatch(/llegar al Hub/);
    expect(invalidHubDelivery({ ...ok, photoDays: 1 })).toMatch(/fotos/);
    expect(normalizeHubDelivery(null)).toEqual(ok);
    expect(normalizeHubDelivery({ ...ok, storageDays: 1, codeAttempts: 'x' as any, sizes: { S: { percent: 5, min: 9, max: 5 } } as any })).toMatchObject({ storageDays: 1, reminderDays: 0, codeAttempts: 3, sizes: { S: { min: 9, max: 9 }, M: ok.sizes.M } });
  });
});
