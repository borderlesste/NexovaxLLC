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
}

export const PRODUCT_AI_LIMIT_MIN = 1;
export const PRODUCT_AI_LIMIT_MAX = 500;

export const DEFAULT_PRODUCT_AI: ProductAiSettings = {
  enabled: true,
  model: 'claude-haiku-5-5',
  dailyLimit: 30,
};

const MODEL = /^[a-z0-9][a-z0-9.\-]{2,80}$/;

export function normalizeProductAi(v: any): ProductAiSettings {
  const d = DEFAULT_PRODUCT_AI;
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const n = Number(o.dailyLimit);
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : d.enabled,
    model: typeof o.model === 'string' && MODEL.test(o.model.trim()) ? o.model.trim() : d.model,
    dailyLimit: Number.isInteger(n) && n >= PRODUCT_AI_LIMIT_MIN && n <= PRODUCT_AI_LIMIT_MAX ? n : d.dailyLimit,
  };
}

/** Admin input check: null when valid, else the Spanish error message. */
export function invalidProductAi(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Configuración del asistente de IA inválida.';
  if (v.enabled != null && typeof v.enabled !== 'boolean') return 'Configuración del asistente de IA inválida.';
  if (v.model != null && (typeof v.model !== 'string' || !MODEL.test(v.model.trim()))) return 'El modelo debe ser un identificador como claude-haiku-5-5.';
  if (v.dailyLimit != null && (!Number.isInteger(v.dailyLimit) || v.dailyLimit < PRODUCT_AI_LIMIT_MIN || v.dailyLimit > PRODUCT_AI_LIMIT_MAX))
    return `Los análisis por tienda al día deben ser un número entero entre ${PRODUCT_AI_LIMIT_MIN} y ${PRODUCT_AI_LIMIT_MAX}.`;
  return null;
}
