import { changePercent, crossRates, effectiveRate, FxRatesService, parseExchangeRateApi, parseOpenExchangeRates } from '../src/fx/fx-rates.service';
import { DEFAULT_FX_RATES, invalidFxRates, normalizeFxRates } from '../src/fx/fx-settings';
import { localizeMessage } from '../src/common/i18n-errors';

describe('exchange rates (taux du jour)', () => {
  it('parses both providers', () => {
    const oxr = parseOpenExchangeRates({ timestamp: 1765000000, base: 'USD', rates: { DOP: 63.1, HTG: 131.2, BAD: 'x', usd: 1 } });
    expect(oxr).toMatchObject({ provider: 'OPEN_EXCHANGE_RATES', base: 'USD', rates: { DOP: 63.1, HTG: 131.2 } });
    expect(oxr.rateAt.toISOString()).toBe(new Date(1765000000 * 1000).toISOString());
    expect(() => parseOpenExchangeRates({ error: true, description: 'Invalid App ID' })).toThrow(/Invalid App ID/);
    const er = parseExchangeRateApi({ result: 'success', base_code: 'USD', time_last_update_unix: 1765000000, rates: { USD: 1, DOP: 63 } });
    expect(er.rates.DOP).toBe(63);
    expect(() => parseExchangeRateApi({ result: 'error', 'error-type': 'unsupported-code' })).toThrow(/unsupported-code/);
  });

  it('crosses rates through the provider base when the marketplace currency differs', () => {
    const snap = { provider: 'EXCHANGERATE_API' as const, base: 'USD', rates: { USD: 1, EUR: 0.5, DOP: 60 }, rateAt: new Date() };
    expect(crossRates(snap, 'USD', ['DOP', 'XXX'])).toEqual({ rates: { DOP: 60 }, missing: ['XXX'] });
    expect(crossRates(snap, 'EUR', ['DOP', 'USD']).rates).toEqual({ DOP: 120, USD: 2 });
    expect(() => crossRates(snap, 'GBP', ['DOP'])).toThrow(/GBP/);
  });

  it('applies the margin on read and measures changes', () => {
    expect(effectiveRate(60, 2)).toBe(61.2);
    expect(effectiveRate(60, 0)).toBe(60);
    expect(changePercent(null, 60)).toBeNull();
    expect(changePercent(60, 66)).toBeCloseTo(10);
  });

  it('is off by default and validates admin settings', () => {
    expect(DEFAULT_FX_RATES.enabled).toBe(false);
    expect(invalidFxRates({ provider: 'XE' }, 'USD')).toBe('Proveedor de tasas no soportado.');
    expect(invalidFxRates({ currencies: [{ code: 'USD' }] }, 'USD')).toBe('La moneda del marketplace no necesita tasa de cambio.');
    expect(invalidFxRates({ currencies: [{ code: 'DOP' }, { code: 'dop' }] }, 'USD')).toBe('La moneda DOP está repetida.');
    expect(invalidFxRates({ currencies: [{ code: 'DOP', marginPercent: 20 }] }, 'USD')).toMatch(/margen/);
    expect(invalidFxRates({ refreshHours: 24, maxAgeHours: 12 }, 'USD')).toMatch(/antigüedad máxima no puede/);
    expect(invalidFxRates({ ...DEFAULT_FX_RATES, enabled: true }, 'USD')).toBeNull();
    const n = normalizeFxRates({ provider: 'EXCHANGERATE_API', fallbackProvider: 'EXCHANGERATE_API', currencies: [{ code: ' htg ', marginPercent: 1.234 }, { code: 'HTG' }] });
    expect(n.fallbackProvider).toBe('NONE');
    expect(n.currencies).toEqual([{ code: 'HTG', marginPercent: 1.23, countries: [] }]);
  });

  it('translates the new admin messages', () => {
    expect(localizeMessage('La moneda DOP está repetida.', 'en')).toBe('The currency DOP is repeated.');
    expect(localizeMessage('El margen debe estar entre 0 % y 15 %.', 'fr')).toBe('La marge doit être comprise entre 0 % et 15 %.');
  });

  describe('refresh', () => {
    const settings = (over: any = {}) => ({
      get: async () => ({ ...DEFAULT_FX_RATES, enabled: true, provider: 'EXCHANGERATE_API', fallbackProvider: 'NONE', ...over }),
      currency: async () => 'USD',
    });
    function setup(previous: Record<string, string>, lastOk: Date | null, over: any = {}) {
      const inserted: any[][] = [];
      const db: any = {
        one: jest.fn(async (sql: string) => (sql.includes('max(created_at)') ? { at: lastOk } : { id: 'f1' })),
        many: jest.fn(async () => Object.entries(previous).map(([currency_code, rate]) => ({ currency_code, rate }))),
        exec: jest.fn(async (sql: string, params: any[]) => { if (sql.includes('nx_fx_rates')) inserted.push(params); return 1; }),
        tx: jest.fn(async (fn: any) => fn({})),
      };
      const svc = new FxRatesService(db, settings(over) as any);
      jest.spyOn(svc, 'fetchProvider').mockResolvedValue({ provider: 'EXCHANGERATE_API', base: 'USD', rates: { DOP: 63, HTG: 150 }, rateAt: new Date() });
      return { svc, db, inserted };
    }

    it('holds a rate that jumps more than the allowed change and keeps the others', async () => {
      const { svc, inserted } = setup({ DOP: '62', HTG: '130' }, null);
      const out = await svc.refresh();
      expect(out).toMatch(/1 updated, 1 held/);
      const byCode = Object.fromEntries(inserted.map((p) => [p[2], p[6]]));
      expect(byCode).toEqual({ DOP: 'ACTIVE', HTG: 'HELD' }); // HTG moved ~15 %
    });

    it('does nothing when off or not yet due, unless forced', async () => {
      const off = setup({}, null, { enabled: false });
      expect(await off.svc.refresh()).toBeNull();
      expect(off.svc.fetchProvider).not.toHaveBeenCalled();
      const recent = setup({}, new Date(Date.now() - 3600_000));
      expect(await recent.svc.refresh()).toBeNull();
      expect(await recent.svc.refresh({ force: true })).toMatch(/2 updated/);
    });
  });
});

describe('exchange rate not found', () => {
  it('reads well in every language', () => {
    const { notFound } = require('../src/common/errors');
    expect(notFound('Tasa de cambio').message).toBe('Tasa de cambio no encontrada.');
    expect(localizeMessage('Tasa de cambio no encontrada.', 'en')).toBe('Exchange rate not found.');
    expect(localizeMessage('Tasa de cambio no encontrada.', 'fr')).toBe('Taux de change introuvable.');
  });
});

describe('local prices for buyers', () => {
  const base = { ...DEFAULT_FX_RATES, enabled: true, showToBuyers: true };
  function svc(settings: any, rows: any[]) {
    const db: any = { many: jest.fn(async () => rows) };
    return new FxRatesService(db, { get: async () => settings, currency: async () => 'USD' } as any);
  }
  const fresh = new Date().toISOString();

  it('shows nothing while fetching or displaying is off', async () => {
    expect((await svc({ ...base, showToBuyers: false }, []).display()).enabled).toBe(false);
    expect((await svc({ ...base, enabled: false }, []).display()).currencies).toEqual([]);
  });

  it('gives each country its currency with the margin, skipping stale rates', async () => {
    const s = { ...base, currencies: [{ code: 'DOP', marginPercent: 2, countries: ['DO'] }, { code: 'HTG', marginPercent: 0, countries: ['HT'] }] };
    const old = new Date(Date.now() - 72 * 3600_000).toISOString();
    const out = await svc(s, [
      { code: 'DOP', rate: '60', rate_at: fresh, fetched_at: fresh, provider: 'EXCHANGERATE_API' },
      { code: 'HTG', rate: '130', rate_at: old, fetched_at: old, provider: 'EXCHANGERATE_API' },
    ]).display();
    expect(out).toMatchObject({ enabled: true, base: 'USD', currencies: [{ code: 'DOP', rate: 61.2, countries: ['DO'] }] });
    expect(out.attribution?.text).toBe('Rates By Exchange Rate API');
  });

  it('validates countries per currency', () => {
    expect(invalidFxRates({ currencies: [{ code: 'DOP', countries: ['DOM'] }] }, 'USD')).toMatch(/2 letras/);
    expect(invalidFxRates({ currencies: [{ code: 'DOP', countries: ['DO'] }, { code: 'HTG', countries: ['do'] }] }, 'USD')).toBe('El país DO está en dos monedas (DOP y HTG).');
    expect(normalizeFxRates({ currencies: [{ code: 'DOP', countries: ['do', 'DO', 'x'] }] }).currencies[0].countries).toEqual(['DO']);
    expect(localizeMessage('El país DO está en dos monedas (DOP y HTG).', 'en')).toBe('The country DO is in two currencies (DOP and HTG).');
  });
});

describe('local equivalent frozen on the order', () => {
  const { saveCheckoutFxSnapshot, orderFxSnapshot } = require('../src/fx/fx-snapshot');
  const fresh = new Date().toISOString();
  const settings = (over: any = {}) => ({
    get: async () => ({ ...DEFAULT_FX_RATES, enabled: true, showToBuyers: true, currencies: [{ code: 'DOP', marginPercent: 0, countries: ['DO'] }], ...over }),
    currency: async () => 'USD',
  });
  function db(payment: any) {
    const exec = jest.fn(async () => 1);
    return {
      exec,
      many: jest.fn(async () => [{ code: 'DOP', rate: '61.35', rate_at: fresh, fetched_at: fresh, provider: 'OPEN_EXCHANGE_RATES' }]),
      one: jest.fn(async () => payment),
    };
  }

  it('stores the local total for the delivery country at the rate the buyer saw', async () => {
    const d = db({ amount: '20.00', currency_code: 'USD' });
    await saveCheckoutFxSnapshot(d, settings(), 'chk-1', 'do');
    expect(d.exec).toHaveBeenCalledTimes(1);
    const params = (d.exec.mock.calls[0] as any[])[1];
    expect(params).toEqual(['chk-1', 'DO', 'USD', 'DOP', 61.35, fresh, '20.00', '1227.00']);
  });

  it('skips countries without a local currency, the feature off, and never throws', async () => {
    const us = db({ amount: '20.00', currency_code: 'USD' });
    await saveCheckoutFxSnapshot(us, settings(), 'chk-1', 'US');
    const off = db({ amount: '20.00', currency_code: 'USD' });
    await saveCheckoutFxSnapshot(off, settings({ showToBuyers: false }), 'chk-1', 'DO');
    expect(us.exec).not.toHaveBeenCalled();
    expect(off.exec).not.toHaveBeenCalled();
    const broken: any = { many: async () => { throw new Error('relation does not exist'); }, one: async () => null, exec: jest.fn() };
    await expect(saveCheckoutFxSnapshot(broken, settings(), 'chk-1', 'DO')).resolves.toBeUndefined();
    await expect(orderFxSnapshot({ one: async () => { throw new Error('missing table'); } }, 'o1')).resolves.toBeNull();
  });
});

describe('ISO currency codes', () => {
  it('rejects made-up codes and accepts real ones', () => {
    expect(invalidFxRates({ currencies: [{ code: 'CAN', countries: ['CA'] }] }, 'USD')).toBe('CAN no es un código de moneda ISO 4217 válido (por ejemplo CAD, COP, EUR).');
    expect(invalidFxRates({ currencies: [{ code: 'COL', countries: ['CO'] }] }, 'USD')).toMatch(/^COL no es/);
    expect(invalidFxRates({ currencies: [{ code: 'CAD', countries: ['CA'] }, { code: 'COP', countries: ['CO'] }, { code: 'EUR', countries: ['ES', 'FR'] }] }, 'USD')).toBeNull();
    expect(localizeMessage('CAN no es un código de moneda ISO 4217 válido (por ejemplo CAD, COP, EUR).', 'en')).toBe('CAN isn’t a valid ISO 4217 currency code (for example CAD, COP, EUR).');
  });
});
