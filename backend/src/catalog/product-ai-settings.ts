/**
 * AI assistant of the seller product editor (Admin → Configuración → General → Asistente de IA):
 * the seller uploads photos and Claude suggests the listing (name, category, texts, attributes,
 * package size, SEO). The seller reviews everything before publishing; nothing is saved by the AI.
 * The key is the same secret as the Claude translations: ANTHROPIC_API_KEY / anthropic_api_key.
 */
export interface ProductAiSettings {
  enabled: boolean;
  /** Claude model id (it must read images). */
  model: string;
  /** Analyses per store per day (UTC); each analysis is one click of the seller. */
  dailyLimit: number;
  /** Photos ↔ colors: the AI links each product photo to its color (automatic on save/upload, and the admin batch). */
  photoColorsEnabled: boolean;
  /** Photo analyses per store per day (UTC), separate from the seller's clicks above. */
  photoStoreDaily: number;
  /** Photo analyses per day (UTC) for the whole marketplace: the hard ceiling of this feature's cost. */
  photoGlobalDaily: number;
  /** Photo analyses one admin batch may make (the rest wait for the next batch). */
  photoBatchMax: number;
  /** Tries for the same photos and colors when the analysis fails (refusal, cut or invalid answer, provider error). */
  photoMaxAttempts: number;
  /** Photo analyses running at the same time on one server. */
  photoConcurrency: number;
  /** Seconds to wait after the last save or upload before analyzing (one analysis for several changes). */
  photoDebounceSeconds: number;
  /**
   * Daily notice to the store (bell + e-mail) about products sold in two or more colors with photos that have
   * no color: the product page can't tell which color those photos show. Works with or without the AI.
   */
  photoNoticeEnabled: boolean;
  /** Hours a product's photos must stay unchanged before the notice names it (time for the AI or the seller to link them). */
  photoNoticeGraceHours: number;
}

export const PRODUCT_AI_LIMIT_MIN = 1;
export const PRODUCT_AI_LIMIT_MAX = 500;

export const DEFAULT_PRODUCT_AI: ProductAiSettings = {
  enabled: true,
  model: 'claude-haiku-5-5',
  dailyLimit: 30,
  photoColorsEnabled: true,
  photoStoreDaily: 20,
  photoGlobalDaily: 300,
  photoBatchMax: 200,
  photoMaxAttempts: 3,
  photoConcurrency: 2,
  photoDebounceSeconds: 20,
  photoNoticeEnabled: true,
  photoNoticeGraceHours: 2,
};

/** Bounds of the numeric photo settings (admin input and normalization). */
export const PHOTO_LIMITS = {
  photoStoreDaily: [1, 500],
  photoGlobalDaily: [1, 20000],
  photoBatchMax: [1, 5000],
  photoMaxAttempts: [1, 10],
  photoConcurrency: [1, 5],
  photoDebounceSeconds: [5, 600],
  photoNoticeGraceHours: [0, 168],
} as const;
type PhotoKey = keyof typeof PHOTO_LIMITS;
const PHOTO_LABELS: Record<PhotoKey, string> = {
  photoStoreDaily: 'Fotos por color: análisis por tienda al día',
  photoGlobalDaily: 'Fotos por color: análisis al día en todo el marketplace',
  photoBatchMax: 'Fotos por color: análisis por lote',
  photoMaxAttempts: 'Fotos por color: intentos por producto',
  photoConcurrency: 'Fotos por color: análisis simultáneos',
  photoDebounceSeconds: 'Fotos por color: segundos de espera tras guardar',
  photoNoticeGraceHours: 'Fotos sin color: horas de espera antes de avisar a la tienda',
};
const inRange = (k: PhotoKey, n: unknown): n is number => Number.isInteger(n) && (n as number) >= PHOTO_LIMITS[k][0] && (n as number) <= PHOTO_LIMITS[k][1];

const MODEL = /^[a-z0-9][a-z0-9.\-]{2,80}$/;

export function normalizeProductAi(v: any): ProductAiSettings {
  const d = DEFAULT_PRODUCT_AI;
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const n = Number(o.dailyLimit);
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : d.enabled,
    model: typeof o.model === 'string' && MODEL.test(o.model.trim()) ? o.model.trim() : d.model,
    dailyLimit: Number.isInteger(n) && n >= PRODUCT_AI_LIMIT_MIN && n <= PRODUCT_AI_LIMIT_MAX ? n : d.dailyLimit,
    photoColorsEnabled: typeof o.photoColorsEnabled === 'boolean' ? o.photoColorsEnabled : d.photoColorsEnabled,
    photoNoticeEnabled: typeof o.photoNoticeEnabled === 'boolean' ? o.photoNoticeEnabled : d.photoNoticeEnabled,
    ...(Object.fromEntries(
      (Object.keys(PHOTO_LIMITS) as PhotoKey[]).map((k) => [k, inRange(k, Number(o[k])) ? Number(o[k]) : d[k]]),
    ) as Record<PhotoKey, number>),
  };
}

/** Admin input check: null when valid, else the Spanish error message. */
export function invalidProductAi(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Configuración del asistente de IA inválida.';
  if (v.enabled != null && typeof v.enabled !== 'boolean') return 'Configuración del asistente de IA inválida.';
  if (v.model != null && (typeof v.model !== 'string' || !MODEL.test(v.model.trim()))) return 'El modelo debe ser un identificador como claude-haiku-5-5.';
  if (v.dailyLimit != null && (!Number.isInteger(v.dailyLimit) || v.dailyLimit < PRODUCT_AI_LIMIT_MIN || v.dailyLimit > PRODUCT_AI_LIMIT_MAX))
    return `Los análisis por tienda al día deben ser un número entero entre ${PRODUCT_AI_LIMIT_MIN} y ${PRODUCT_AI_LIMIT_MAX}.`;
  if (v.photoColorsEnabled != null && typeof v.photoColorsEnabled !== 'boolean') return 'Configuración del asistente de IA inválida.';
  if (v.photoNoticeEnabled != null && typeof v.photoNoticeEnabled !== 'boolean') return 'Configuración del asistente de IA inválida.';
  for (const k of Object.keys(PHOTO_LIMITS) as PhotoKey[])
    if (v[k] != null && !inRange(k, v[k])) return `${PHOTO_LABELS[k]}: debe ser un número entero entre ${PHOTO_LIMITS[k][0]} y ${PHOTO_LIMITS[k][1]}.`;
  return null;
}
