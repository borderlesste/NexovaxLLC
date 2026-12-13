/**
 * Search analytics settings (Admin → Búsquedas → Ajustes, setting search.analytics).
 * Values are clamped so a typo never breaks the report or keeps data forever.
 */
export interface SearchAnalyticsSettings {
  /** Store new searches. Off: nothing new is saved (the report still shows what is kept). */
  enabled: boolean;
  /** Days a search is kept; older ones are deleted every night. */
  retentionDays: number;
  /** Searches with any of these words (or equal to these phrases) are neither saved nor shown. */
  ignoredTerms: string[];
  /** Minimum searches in the period for a term to appear among the rising ones. */
  trendingMinSearches: number;
  /** Rows shown in each list of the report. */
  reportLimit: number;
  /** Stores see what buyers search in their categories (Vendedor → Estadísticas). */
  sellersEnabled: boolean;
  /** A term is shown to stores only once it was searched at least this many times (never single searches). */
  sellerMinSearches: number;
  /** Weekly notice (bell + e-mail) to each store with the most searched terms in its categories. */
  sellerWeeklyNotice: boolean;
  /**
   * Also save what a visitor types in a search box and leaves without pressing Buscar or opening a
   * suggestion (source TYPED). Most visitors never submit, so without it little demand is seen.
   */
  logTyped: boolean;
  /** Minimum characters for a typed (not submitted) search to be saved. */
  typedMinChars: number;
  /** The same term from the same connection counts once within these minutes. */
  dedupeMinutes: number;
  /** Most searches saved per connection (IP) and hour; many people can share one IP on mobile data. */
  ipHourlyLimit: number;
  /** Do not save searches made by signed-in staff (admin, moderators, support), e.g. while testing. */
  excludeStaff: boolean;
}

export const SEARCH_ANALYTICS_LIMITS = {
  retentionDays: [7, 730],
  trendingMinSearches: [1, 1000],
  reportLimit: [10, 200],
  sellerMinSearches: [2, 100],
  typedMinChars: [2, 20],
  dedupeMinutes: [1, 1440],
  ipHourlyLimit: [10, 5000],
  ignoredTerms: 300,
  ignoredTermLength: 60,
} as const;

export const DEFAULT_SEARCH_ANALYTICS: SearchAnalyticsSettings = {
  enabled: true,
  retentionDays: 90,
  ignoredTerms: [],
  trendingMinSearches: 3,
  reportLimit: 50,
  sellersEnabled: true,
  sellerMinSearches: 3,
  sellerWeeklyNotice: true,
  logTyped: true,
  typedMinChars: 3,
  dedupeMinutes: 30,
  ipHourlyLimit: 300,
  excludeStaff: false,
};

/** Search key: lower case, no accents, single spaces, at most 100 characters (same as the stored term). */
export function normalizeSearchTerm(v: unknown) {
  return String(v ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim();
}

const clampInt = (v: unknown, [min, max]: readonly [number, number], def: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : def;
};

export function normalizeSearchAnalytics(v: any): SearchAnalyticsSettings {
  const d = DEFAULT_SEARCH_ANALYTICS;
  const L = SEARCH_ANALYTICS_LIMITS;
  const terms = Array.isArray(v?.ignoredTerms) ? v.ignoredTerms : [];
  return {
    enabled: typeof v?.enabled === 'boolean' ? v.enabled : d.enabled,
    retentionDays: clampInt(v?.retentionDays, L.retentionDays, d.retentionDays),
    ignoredTerms: [...new Set<string>(terms.map(normalizeSearchTerm).filter((x: string) => x.length > 0 && x.length <= L.ignoredTermLength))].slice(0, L.ignoredTerms),
    trendingMinSearches: clampInt(v?.trendingMinSearches, L.trendingMinSearches, d.trendingMinSearches),
    reportLimit: clampInt(v?.reportLimit, L.reportLimit, d.reportLimit),
    sellersEnabled: typeof v?.sellersEnabled === 'boolean' ? v.sellersEnabled : d.sellersEnabled,
    sellerMinSearches: clampInt(v?.sellerMinSearches, L.sellerMinSearches, d.sellerMinSearches),
    sellerWeeklyNotice: typeof v?.sellerWeeklyNotice === 'boolean' ? v.sellerWeeklyNotice : d.sellerWeeklyNotice,
    logTyped: typeof v?.logTyped === 'boolean' ? v.logTyped : d.logTyped,
    typedMinChars: clampInt(v?.typedMinChars, L.typedMinChars, d.typedMinChars),
    dedupeMinutes: clampInt(v?.dedupeMinutes, L.dedupeMinutes, d.dedupeMinutes),
    ipHourlyLimit: clampInt(v?.ipHourlyLimit, L.ipHourlyLimit, d.ipHourlyLimit),
    excludeStaff: typeof v?.excludeStaff === 'boolean' ? v.excludeStaff : d.excludeStaff,
  };
}

/** Spanish message when a value is out of range (the admin form shows it), or null. */
export function invalidSearchAnalytics(v: any): string | null {
  const L = SEARCH_ANALYTICS_LIMITS;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Configuración de búsquedas inválida.';
  for (const k of ['enabled', 'sellersEnabled', 'sellerWeeklyNotice', 'logTyped', 'excludeStaff']) if (v[k] != null && typeof v[k] !== 'boolean') return 'Configuración de búsquedas inválida.';
  const int = (x: unknown, [min, max]: readonly [number, number]) => x == null || (Number.isInteger(x) && (x as number) >= min && (x as number) <= max);
  if (!int(v.retentionDays, L.retentionDays)) return `Los días que se conservan las búsquedas deben estar entre ${L.retentionDays[0]} y ${L.retentionDays[1]}.`;
  if (!int(v.trendingMinSearches, L.trendingMinSearches)) return `El mínimo de búsquedas para «En alza» debe estar entre ${L.trendingMinSearches[0]} y ${L.trendingMinSearches[1]}.`;
  if (!int(v.sellerMinSearches, L.sellerMinSearches)) return `El mínimo de búsquedas para mostrar un término a las tiendas debe estar entre ${L.sellerMinSearches[0]} y ${L.sellerMinSearches[1]}.`;
  if (!int(v.typedMinChars, L.typedMinChars)) return `Los caracteres mínimos de una búsqueda escrita deben estar entre ${L.typedMinChars[0]} y ${L.typedMinChars[1]}.`;
  if (!int(v.dedupeMinutes, L.dedupeMinutes)) return `Los minutos para no contar dos veces el mismo término deben estar entre ${L.dedupeMinutes[0]} y ${L.dedupeMinutes[1]}.`;
  if (!int(v.ipHourlyLimit, L.ipHourlyLimit)) return `El máximo de búsquedas por conexión y hora debe estar entre ${L.ipHourlyLimit[0]} y ${L.ipHourlyLimit[1]}.`;
  if (!int(v.reportLimit, L.reportLimit)) return `Las filas por lista deben estar entre ${L.reportLimit[0]} y ${L.reportLimit[1]}.`;
  if (v.ignoredTerms != null) {
    if (!Array.isArray(v.ignoredTerms) || v.ignoredTerms.length > L.ignoredTerms) return `Puedes ignorar hasta ${L.ignoredTerms} palabras.`;
    if (v.ignoredTerms.some((x: unknown) => typeof x !== 'string' || x.trim().length > L.ignoredTermLength || /[\u0000-\u001f<>]/.test(x)))
      return `Cada palabra ignorada puede tener hasta ${L.ignoredTermLength} caracteres.`;
  }
  return null;
}

/** True when the (normalized) term is an ignored phrase or contains an ignored word/phrase. */
export function isIgnoredTerm(term: string, ignored: string[]) {
  if (!ignored.length) return false;
  const padded = ` ${term} `;
  return ignored.some((w) => term === w || padded.includes(` ${w} `));
}
