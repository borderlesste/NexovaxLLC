/**
 * Automatic translation of product texts (Admin → Configuración → General → Traducción de productos).
 * The provider's API key is a secret (env var or Render Secret File), never a setting:
 *   CLAUDE → ANTHROPIC_API_KEY / anthropic_api_key
 *   GOOGLE → GOOGLE_TRANSLATE_API_KEY / google_translate_api_key
 */
export const TRANSLATION_PROVIDERS = ['CLAUDE', 'GOOGLE'] as const;
export type TranslationProvider = (typeof TRANSLATION_PROVIDERS)[number];

export interface ProductTranslationSettings {
  /** Translate new and edited products in the background, and show translations in the catalog. */
  enabled: boolean;
  provider: TranslationProvider;
  /** Claude model id (only for CLAUDE). */
  model: string;
  /** Products translated per run of the background job (one run per minute). */
  batchSize: number;
  /** Show «Traducido automáticamente · Ver original» under machine-translated texts. */
  showNotice: boolean;
}

export const TRANSLATION_BATCH_MIN = 1;
export const TRANSLATION_BATCH_MAX = 50;

export const DEFAULT_PRODUCT_TRANSLATION: ProductTranslationSettings = {
  enabled: true,
  provider: 'CLAUDE',
  model: 'claude-haiku-5-5',
  batchSize: 10,
  showNotice: true,
};

export function normalizeProductTranslation(v: any): ProductTranslationSettings {
  const d = DEFAULT_PRODUCT_TRANSLATION;
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const batch = Number(o.batchSize);
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : d.enabled,
    provider: (TRANSLATION_PROVIDERS as readonly string[]).includes(o.provider) ? o.provider : d.provider,
    model: typeof o.model === 'string' && /^[a-z0-9][a-z0-9.\-]{2,80}$/.test(o.model.trim()) ? o.model.trim() : d.model,
    batchSize: Number.isInteger(batch) && batch >= TRANSLATION_BATCH_MIN && batch <= TRANSLATION_BATCH_MAX ? batch : d.batchSize,
    showNotice: typeof o.showNotice === 'boolean' ? o.showNotice : d.showNotice,
  };
}

/** Admin input check: null when valid, else the Spanish error message. */
export function invalidProductTranslation(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Configuración de traducción inválida.';
  if (v.enabled != null && typeof v.enabled !== 'boolean') return 'Configuración de traducción inválida.';
  if (v.showNotice != null && typeof v.showNotice !== 'boolean') return 'Configuración de traducción inválida.';
  if (v.provider != null && !(TRANSLATION_PROVIDERS as readonly string[]).includes(v.provider)) return 'Proveedor de traducción no soportado.';
  if (v.model != null && (typeof v.model !== 'string' || !/^[a-z0-9][a-z0-9.\-]{2,80}$/.test(v.model.trim())))
    return 'El modelo debe ser un identificador como claude-haiku-5-5.';
  if (v.batchSize != null && (!Number.isInteger(v.batchSize) || v.batchSize < TRANSLATION_BATCH_MIN || v.batchSize > TRANSLATION_BATCH_MAX))
    return `Los productos por ejecución deben ser un número entero entre ${TRANSLATION_BATCH_MIN} y ${TRANSLATION_BATCH_MAX}.`;
  return null;
}
