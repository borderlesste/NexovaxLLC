/**
 * Admin texts written in the five languages of the site: finds the ones saved in some languages but not in all.
 * A text empty in every language is fine (the site shows its default wording, already translated).
 */
export const TEXT_LANGS = [
  { suffix: '', locale: 'es', name: 'Español' },
  { suffix: 'En', locale: 'en', name: 'English' },
  { suffix: 'Fr', locale: 'fr', name: 'Français' },
  { suffix: 'Ht', locale: 'ht', name: 'Kreyòl ayisyen' },
  { suffix: 'Pt', locale: 'pt', name: 'Português (Brasil)' },
] as const;
export type TextLocale = (typeof TEXT_LANGS)[number]['locale'];

/** `label` is a Spanish UI string with {n} / {a}; `a` is another UI string (or the admin's own title). */
export interface LanguageGap { label: string; n?: number; a?: string; missing: string[] }
type Texts = Record<string, any> | null | undefined;

function gap(label: string, read: (l: (typeof TEXT_LANGS)[number]) => unknown, at: { n?: number; a?: string } = {}): LanguageGap[] {
  const missing = TEXT_LANGS.filter((l) => !String(read(l) ?? '').trim()).map((l) => l.name);
  return missing.length && missing.length < TEXT_LANGS.length ? [{ label, ...at, missing }] : [];
}
/** Fields stored as `title`, `titleEn`, `titleFr`… */
const suffixed = (o: Texts, field: string, label: string, at?: { n?: number; a?: string }) => gap(label, (l) => o?.[field + l.suffix], at);
/** Texts stored as { es, en, fr, ht, pt }. */
export const byLocale = (texts: Texts, label: string, at?: { n?: number; a?: string }) => gap(label, (l) => texts?.[l.locale], at);

export const faqGaps = (faq: Texts[] | undefined) =>
  (faq ?? []).flatMap((f, i) => [...suffixed(f, 'q', 'Pregunta {n}', { n: i + 1 }), ...suffixed(f, 'a', 'Respuesta {n}', { n: i + 1 })]);
export const sellerHelpGaps = (sections: Texts[] | undefined) =>
  (sections ?? []).flatMap((s, i) => [...suffixed(s, 'title', 'Título {n}', { n: i + 1 }), ...suffixed(s, 'body', 'Texto {n}', { n: i + 1 })]);
export const commissionsGaps = (c: Texts) => suffixed(c, 'body', 'Texto');
export const companyGaps = (c: Texts) => [...suffixed(c, 'supportHours', 'Horario de atención'), ...suffixed(c, 'footerText', 'Texto del pie de página')];
export const seoGaps = (s: Texts) => [...suffixed(s, 'title', 'Título de la portada'), ...suffixed(s, 'description', 'Meta descripción')];
/** Buyers only see the instructions while bank transfer is on. */
export const bankTransferGaps = (b: Texts) => (b?.enabled ? suffixed(b, 'instructions', 'Instrucciones para el comprador') : []);
export const rejectionReasonGaps = (reasons: Texts[] | undefined) => (reasons ?? []).flatMap((r, i) => byLocale(r, 'Motivo {n}', { n: i + 1 }));
export const templateGaps = (templates: { title: string; texts: Texts }[] | undefined) =>
  (templates ?? []).flatMap((x) => byLocale(x.texts, 'Mensaje «{a}»', { a: x.title || '(sin título)' }));

/** Home page: hero and the titles of the sections that are on. `names`: Spanish names of each hero field and section. */
export function homeGaps(layout: { hero?: Texts; sections?: Texts[] } | undefined, names: { hero: Record<string, string>; sections: Record<string, string> }): LanguageGap[] {
  const hero = layout?.hero;
  return [
    ...Object.entries(names.hero).flatMap(([field, label]) => (!hero || (field === 'shareLabel' && !hero.shareEnabled) ? [] : suffixed(hero, field, label))),
    ...(layout?.sections ?? []).flatMap((s) => (s?.enabled ? suffixed(s, 'title', 'Título de «{a}»', { a: names.sections[s.key] ?? s.key }) : [])),
  ];
}
