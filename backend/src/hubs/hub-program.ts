import { createHash } from 'node:crypto';

/**
 * Pickup points («Hubs»): program rules (Admin → Hubs → Ajustes, setting `hubs.program`).
 * A Hub works inside one country: Dominican Republic or Haiti. With no country in `applicationCountries`
 * the program is off: nobody can apply and nothing about it is shown to the public.
 */
export const HUB_COUNTRIES = ['DO', 'HT'] as const;
export type HubCountry = (typeof HUB_COUNTRIES)[number];
export const HUB_LANGS = ['es', 'en', 'fr', 'ht', 'pt'] as const;
export type HubLang = (typeof HUB_LANGS)[number];

export interface HubProgramSettings {
  /** Countries that accept new applications (empty = closed). */
  applicationCountries: HubCountry[];
  /** Ask for the official ID and a photo of the person in charge. */
  requireIdentity: boolean;
  /** Limits proposed when a Hub is approved: value of one package, and of everything it holds at once. */
  maxPackageValue: number;
  maxHeldValue: number;
  /** Sworn declaration accepted with every submission. A blank language shows the Spanish text. */
  declaration: Record<HubLang, string>;
}

export const HUB_PROGRAM_LIMITS = { maxPackageValue: [1, 5000], maxHeldValue: [1, 100000], declaration: [40, 1500] } as const;

export const DEFAULT_HUB_PROGRAM: HubProgramSettings = {
  applicationCountries: [],
  requireIdentity: true,
  maxPackageValue: 50,
  maxHeldValue: 250,
  declaration: {
    es: 'Declaro que toda la información proporcionada es verdadera. En caso de fraude o datos falsos, acepto que esto puede llevarme ante la justicia.',
    en: 'I declare that all the information provided is true. In case of fraud or false information, I accept that this may lead to legal action against me.',
    fr: 'Je déclare que toutes les informations fournies sont vraies. En cas de fraude ou de fausses informations, j’accepte que cela puisse me conduire devant la justice.',
    ht: 'Mwen deklare tout enfòmasyon mwen bay yo se verite. Si gen fwod oswa fo enfòmasyon, mwen aksepte sa ka mennen m devan lajistis.',
    pt: 'Declaro que todas as informações fornecidas são verdadeiras. Em caso de fraude ou dados falsos, aceito que isso pode me levar à justiça.',
  },
};

const num = (v: unknown) => (v == null || v === '' ? NaN : Number(v));
const within = (v: unknown, [min, max]: readonly [number, number], def: number) => {
  const n = num(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : def;
};

export function normalizeHubProgram(v: unknown): HubProgramSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<HubProgramSettings>;
  const d = DEFAULT_HUB_PROGRAM;
  const texts = (o.declaration && typeof o.declaration === 'object' ? o.declaration : {}) as Partial<Record<HubLang, unknown>>;
  const text = (l: HubLang) => (typeof texts[l] === 'string' ? (texts[l] as string).trim().slice(0, HUB_PROGRAM_LIMITS.declaration[1]) : undefined);
  const es = text('es') || d.declaration.es;
  const maxPackageValue = within(o.maxPackageValue, HUB_PROGRAM_LIMITS.maxPackageValue, d.maxPackageValue);
  return {
    applicationCountries: Array.isArray(o.applicationCountries) ? HUB_COUNTRIES.filter((c) => (o.applicationCountries as string[]).includes(c)) : [],
    requireIdentity: typeof o.requireIdentity === 'boolean' ? o.requireIdentity : d.requireIdentity,
    maxPackageValue,
    maxHeldValue: Math.max(maxPackageValue, within(o.maxHeldValue, HUB_PROGRAM_LIMITS.maxHeldValue, d.maxHeldValue)),
    // A translation is only kept while it is known: with another Spanish text, a missing language stays blank (Spanish is shown).
    declaration: Object.fromEntries(HUB_LANGS.map((l) => [l, l === 'es' ? es : (text(l) ?? (es === d.declaration.es ? d.declaration[l] : ''))])) as Record<HubLang, string>,
  };
}

/** Message for the admin when a value is out of range (null = valid). */
export function invalidHubProgram(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de los Hubs inválida.';
  const o = v as Partial<HubProgramSettings>;
  if (!Array.isArray(o.applicationCountries) || o.applicationCountries.some((c) => !(HUB_COUNTRIES as readonly string[]).includes(c)))
    return 'Los Hubs solo pueden abrirse en República Dominicana y Haití.';
  const [pMin, pMax] = HUB_PROGRAM_LIMITS.maxPackageValue;
  const p = num(o.maxPackageValue);
  if (!Number.isFinite(p) || p < pMin || p > pMax) return `El valor máximo por paquete debe estar entre ${pMin} y ${pMax}.`;
  const [, hMax] = HUB_PROGRAM_LIMITS.maxHeldValue;
  const h = num(o.maxHeldValue);
  if (!Number.isFinite(h) || h < p || h > hMax) return `El valor máximo guardado a la vez debe estar entre el máximo por paquete y ${hMax}.`;
  const [tMin, tMax] = HUB_PROGRAM_LIMITS.declaration;
  const texts = (o.declaration ?? {}) as Partial<Record<HubLang, unknown>>;
  for (const l of HUB_LANGS) {
    const t = typeof texts[l] === 'string' ? (texts[l] as string).trim() : '';
    if (!t && l !== 'es') continue;
    if (t.length < tMin || t.length > tMax) return `El texto de la declaración debe tener entre ${tMin} y ${tMax} caracteres.`;
  }
  return null;
}

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');

/** The declaration shown to one person: their language, or Spanish when that text is missing. The hash ties what was read to what is accepted. */
export function declarationFor(s: HubProgramSettings, locale: string): { locale: HubLang; text: string; hash: string } {
  const l = (HUB_LANGS as readonly string[]).includes(locale) && s.declaration[locale as HubLang] ? (locale as HubLang) : 'es';
  return { locale: l, text: s.declaration[l], hash: sha256(s.declaration[l]) };
}

/** The current text with that hash (null = the text changed since the person read it). */
export function declarationByHash(s: HubProgramSettings, hash: string, locale: string) {
  const own = declarationFor(s, locale);
  if (own.hash === hash) return own;
  return HUB_LANGS.map((l) => declarationFor(s, l)).find((d) => d.hash === hash) ?? null;
}

export const HUB_FILE_KINDS = ['EXTERIOR', 'INTERIOR', 'ID_DOCUMENT', 'CONTACT_PHOTO'] as const;
export type HubFileKind = (typeof HUB_FILE_KINDS)[number];
/** How many files of each kind an application takes. */
export const HUB_FILE_COUNTS: Record<HubFileKind, [min: number, max: number]> = { EXTERIOR: [1, 3], INTERIOR: [1, 3], ID_DOCUMENT: [1, 2], CONTACT_PHOTO: [1, 1] };
/** Deleted after the review; the photos of the premises stay while the Hub exists. */
export const IDENTITY_KINDS: HubFileKind[] = ['ID_DOCUMENT', 'CONTACT_PHOTO'];

export const HUB_CHANGE_REASONS = ['PHOTOS', 'DOCUMENT', 'ADDRESS', 'CONTACT', 'HOURS_CAPACITY', 'OTHER'] as const;
export const HUB_REJECT_REASONS = ['UNVERIFIED', 'MISMATCH', 'REQUIREMENTS', 'AREA_COVERED', 'OTHER'] as const;
export type HubReason = (typeof HUB_CHANGE_REASONS)[number] | (typeof HUB_REJECT_REASONS)[number];

/** What the administrator confirms before approving (IDENTITY only when the documents were requested). */
export const HUB_CHECKS = ['CALLED', 'ADDRESS', 'PHOTOS', 'IDENTITY'] as const;
export type HubCheck = (typeof HUB_CHECKS)[number];

export const HUB_TABLES = ['nx_hub_applications', 'nx_hub_files', 'nx_hub_declarations', 'nx_hubs', 'nx_hub_events'];
export const hubRef = (n: unknown) => `HUB-${n}`;
