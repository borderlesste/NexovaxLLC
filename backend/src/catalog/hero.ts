/**
 * Heroes: the landing page one (Admin → Configuración → Portada, stored in `home.layout`) and each store's own
 * (the seller's panel → Configuración, stored on the store profile). Both show a strip of product photos that
 * slides to the left behind the text.
 */
export const HERO_MAX_PRODUCTS = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Product ids as chosen (order kept): valid ids only, no repeats, at most HERO_MAX_PRODUCTS. */
export const heroProductIds = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && UUID.test(x)).map((x) => x.toLowerCase()))]
    .slice(0, HERO_MAX_PRODUCTS);

/** Landing hero. Empty texts use the default wording, translated. */
export interface LandingHero {
  enabled: boolean;
  badge: string; badgeEn: string; badgeFr: string; badgeHt: string; badgePt: string;
  title: string; titleEn: string; titleFr: string; titleHt: string; titlePt: string;
  subtitle: string; subtitleEn: string; subtitleFr: string; subtitleHt: string; subtitlePt: string;
  /** Button texts (empty = default wording: «Comprar ahora», «Vender en NexovaX», «Comparte y gana»). */
  shopLabel: string; shopLabelEn: string; shopLabelFr: string; shopLabelHt: string; shopLabelPt: string;
  sellLabel: string; sellLabelEn: string; sellLabelFr: string; sellLabelHt: string; sellLabelPt: string;
  shareLabel: string; shareLabelEn: string; shareLabelFr: string; shareLabelHt: string; shareLabelPt: string;
  /** «Comparte y gana» button (to /comparte-y-gana): shown or not, and its colour. */
  shareEnabled: boolean;
  shareTone: HeroShareTone;
  /** Which products slide by: AUTO = the newest first, then others that rotate; CHOSEN = always `productIds`. */
  productMode: HeroProductMode;
  /** The admin's own list, kept while the mode is AUTO. */
  productIds: string[];
}

export type HeroProductMode = 'AUTO' | 'CHOSEN';

export const HERO_SHARE_TONES = ['pink', 'accent', 'brand'] as const;
export type HeroShareTone = (typeof HERO_SHARE_TONES)[number];

export const LANDING_HERO_LIMITS = { badge: 60, title: 90, subtitle: 240, shopLabel: 40, sellLabel: 40, shareLabel: 40 } as const;

export function defaultLandingHero(): LandingHero {
  return normalizeLandingHero({});
}

export function normalizeLandingHero(raw: unknown): LandingHero {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { enabled: r.enabled !== false };
  for (const [field, max] of Object.entries(LANDING_HERO_LIMITS))
    for (const lang of ['', 'En', 'Fr', 'Ht', 'Pt']) out[field + lang] = text(r[field + lang], max);
  out.shareEnabled = r.shareEnabled !== false;
  out.shareTone = HERO_SHARE_TONES.includes(r.shareTone as HeroShareTone) ? r.shareTone : 'pink';
  // Heroes saved before the mode existed follow AUTO too: a fixed list made the page look the same for weeks.
  out.productMode = r.productMode === 'CHOSEN' ? 'CHOSEN' : 'AUTO';
  out.productIds = heroProductIds(r.productIds);
  return out as unknown as LandingHero;
}

/** A store's hero, in the seller's own words. Shown when it is on and has a title or at least one product. */
export interface StoreHero {
  enabled: boolean;
  title: string;
  subtitle: string;
  productIds: string[];
}

export const STORE_HERO_LIMITS = { title: 90, subtitle: 240 } as const;

export function normalizeStoreHero(raw: unknown): StoreHero {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    title: text(r.title, STORE_HERO_LIMITS.title),
    subtitle: text(r.subtitle, STORE_HERO_LIMITS.subtitle),
    productIds: heroProductIds(r.productIds),
  };
}

/** Cards in the order the admin or seller chose (the listing returns them in its own order). */
export function inChosenOrder<T extends { id: string }>(ids: string[], items: T[]): T[] {
  const byId = new Map(items.map((p) => [p.id.toLowerCase(), p]));
  return ids.map((id) => byId.get(id)).filter((p): p is T => !!p);
}
