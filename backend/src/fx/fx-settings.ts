/**
 * Daily exchange rates ("taux du jour") for showing prices in the buyer's local currency
 * (Admin → Configuración → Monedas). Orders, the ledger, commissions and payouts stay in the
 * marketplace currency: a rate is only ever used to show an equivalent amount.
 *
 * The provider key is a secret (env var or Render Secret File), never a setting:
 *   OPEN_EXCHANGE_RATES → OPEN_EXCHANGE_RATES_APP_ID / open_exchange_rates_app_id
 *   EXCHANGERATE_API    → no key (open access endpoint, rates updated once a day)
 */
export const FX_PROVIDERS = ['OPEN_EXCHANGE_RATES', 'EXCHANGERATE_API'] as const;
export type FxProvider = (typeof FX_PROVIDERS)[number];

export interface FxCurrencySetting {
  /** ISO 4217 code, e.g. DOP. Never the marketplace currency itself. */
  code: string;
  /** Added on top of the market rate for this currency (0 = market rate). */
  marginPercent: number;
  /** Buyers whose delivery country is one of these (ISO alpha-2) see prices in this currency. */
  countries: string[];
}

export interface FxRateSettings {
  /** Fetch rates in the background. Off: nothing is fetched and no converted price is shown. */
  enabled: boolean;
  /**
   * Show buyers the equivalent of each price in their local currency (by delivery country).
   * Payments are still charged in the marketplace currency. Needs `enabled` and a current rate.
   */
  showToBuyers: boolean;
  /** Let buyers switch between their local currency and the marketplace currency. */
  showSelector: boolean;
  provider: FxProvider;
  /** Used when the main provider fails. NONE = keep the last rates until the next attempt. */
  fallbackProvider: FxProvider | 'NONE';
  /** Hours between two fetches (24 = once a day). */
  refreshHours: number;
  /** A rate older than this is not used: buyers see the marketplace currency only. */
  maxAgeHours: number;
  /** A new rate that moves more than this against the current one waits for an administrator. */
  maxChangePercent: number;
  currencies: FxCurrencySetting[];
}

export const FX_LIMITS = {
  refreshHours: [1, 168],
  maxAgeHours: [1, 336],
  maxChangePercent: [1, 50],
  marginPercent: [0, 15],
  currencies: 50,
} as const;

export const DEFAULT_FX_RATES: FxRateSettings = {
  enabled: false,
  showToBuyers: false,
  showSelector: true,
  provider: 'OPEN_EXCHANGE_RATES',
  fallbackProvider: 'EXCHANGERATE_API',
  refreshHours: 24,
  maxAgeHours: 48,
  maxChangePercent: 10,
  currencies: [
    { code: 'DOP', marginPercent: 0, countries: ['DO'] },
    { code: 'HTG', marginPercent: 0, countries: ['HT'] },
  ],
};

const CODE = /^[A-Z]{3}$/;
/** ISO 4217 codes known to the runtime (Intl): rejects made-up codes such as CAN or COL. */
const ISO_CURRENCIES = new Set<string>((Intl as any).supportedValuesOf?.('currency') ?? []);
export const isIsoCurrency = (code: string) => CODE.test(code) && (ISO_CURRENCIES.size === 0 || ISO_CURRENCIES.has(code));
const COUNTRY = /^[A-Z]{2}$/;
const countryList = (v: unknown) =>
  Array.isArray(v) ? [...new Set(v.filter((c): c is string => typeof c === 'string').map((c) => c.trim().toUpperCase()).filter((c) => COUNTRY.test(c)))].slice(0, 60) : [];
const inRange = (v: unknown, [min, max]: readonly [number, number], integer = true) =>
  typeof v === 'number' && Number.isFinite(v) && (!integer || Number.isInteger(v)) && v >= min && v <= max;
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function normalizeFxRates(v: any): FxRateSettings {
  const d = DEFAULT_FX_RATES;
  const o = isObject(v) ? v : {};
  const provider = (FX_PROVIDERS as readonly string[]).includes(o.provider) ? o.provider : d.provider;
  const fallback = o.fallbackProvider === 'NONE' || (FX_PROVIDERS as readonly string[]).includes(o.fallbackProvider) ? o.fallbackProvider : d.fallbackProvider;
  const seen = new Set<string>();
  const currencies = Array.isArray(o.currencies)
    ? o.currencies
        .filter((c: any) => isObject(c) && typeof c.code === 'string' && CODE.test(c.code.trim().toUpperCase()))
        .map((c: any) => ({
          code: c.code.trim().toUpperCase(),
          marginPercent: inRange(c.marginPercent, FX_LIMITS.marginPercent, false) ? Math.round(c.marginPercent * 100) / 100 : 0,
          countries: countryList(c.countries),
        }))
        .filter((c: FxCurrencySetting) => !seen.has(c.code) && !!seen.add(c.code))
        .slice(0, FX_LIMITS.currencies)
    : d.currencies;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : d.enabled,
    showToBuyers: typeof o.showToBuyers === 'boolean' ? o.showToBuyers : d.showToBuyers,
    showSelector: typeof o.showSelector === 'boolean' ? o.showSelector : d.showSelector,
    provider,
    fallbackProvider: fallback === provider ? 'NONE' : fallback,
    refreshHours: inRange(o.refreshHours, FX_LIMITS.refreshHours) ? o.refreshHours : d.refreshHours,
    maxAgeHours: inRange(o.maxAgeHours, FX_LIMITS.maxAgeHours) ? o.maxAgeHours : d.maxAgeHours,
    maxChangePercent: inRange(o.maxChangePercent, FX_LIMITS.maxChangePercent, false) ? o.maxChangePercent : d.maxChangePercent,
    currencies,
  };
}

/** Admin input check: null when valid, else the Spanish error message. */
export function invalidFxRates(v: any, marketplaceCurrency: string): string | null {
  if (!isObject(v)) return 'Configuración de monedas inválida.';
  for (const k of ['enabled', 'showToBuyers', 'showSelector'])
    if (v[k] != null && typeof v[k] !== 'boolean') return 'Configuración de monedas inválida.';
  if (v.provider != null && !(FX_PROVIDERS as readonly string[]).includes(v.provider)) return 'Proveedor de tasas no soportado.';
  if (v.fallbackProvider != null && v.fallbackProvider !== 'NONE' && !(FX_PROVIDERS as readonly string[]).includes(v.fallbackProvider))
    return 'Proveedor de respaldo no soportado.';
  if (v.refreshHours != null && !inRange(v.refreshHours, FX_LIMITS.refreshHours))
    return `La frecuencia de actualización debe ser un número entero de horas entre ${FX_LIMITS.refreshHours[0]} y ${FX_LIMITS.refreshHours[1]}.`;
  if (v.maxAgeHours != null && !inRange(v.maxAgeHours, FX_LIMITS.maxAgeHours))
    return `La antigüedad máxima debe ser un número entero de horas entre ${FX_LIMITS.maxAgeHours[0]} y ${FX_LIMITS.maxAgeHours[1]}.`;
  const refresh = v.refreshHours ?? DEFAULT_FX_RATES.refreshHours;
  const maxAge = v.maxAgeHours ?? DEFAULT_FX_RATES.maxAgeHours;
  if (maxAge < refresh) return 'La antigüedad máxima no puede ser menor que la frecuencia de actualización.';
  if (v.maxChangePercent != null && !inRange(v.maxChangePercent, FX_LIMITS.maxChangePercent, false))
    return `La variación máxima debe estar entre ${FX_LIMITS.maxChangePercent[0]} % y ${FX_LIMITS.maxChangePercent[1]} %.`;
  if (v.currencies != null) {
    if (!Array.isArray(v.currencies) || v.currencies.length > FX_LIMITS.currencies) return `Puedes activar hasta ${FX_LIMITS.currencies} monedas.`;
    const seen = new Set<string>();
    const countryOwner = new Map<string, string>();
    for (const c of v.currencies) {
      const code = isObject(c) && typeof c.code === 'string' ? c.code.trim().toUpperCase() : '';
      if (!CODE.test(code)) return 'Cada moneda debe ser un código ISO de 3 letras, por ejemplo DOP.';
      if (!isIsoCurrency(code)) return `${code} no es un código de moneda ISO 4217 válido (por ejemplo CAD, COP, EUR).`;
      if (code === marketplaceCurrency) return 'La moneda del marketplace no necesita tasa de cambio.';
      if (seen.has(code)) return `La moneda ${code} está repetida.`;
      seen.add(code);
      if (c.marginPercent != null && !inRange(c.marginPercent, FX_LIMITS.marginPercent, false))
        return `El margen debe estar entre ${FX_LIMITS.marginPercent[0]} % y ${FX_LIMITS.marginPercent[1]} %.`;
      if (c.countries != null) {
        if (!Array.isArray(c.countries) || c.countries.length > 60) return 'Configuración de monedas inválida.';
        for (const raw of c.countries) {
          const cc = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
          if (!COUNTRY.test(cc)) return 'Cada país debe ser un código ISO de 2 letras, por ejemplo DO.';
          const other = countryOwner.get(cc);
          if (other && other !== code) return `El país ${cc} está en dos monedas (${other} y ${code}).`;
          countryOwner.set(cc, code);
        }
      }
    }
  }
  return null;
}
