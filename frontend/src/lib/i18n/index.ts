'use client';
import { HT_COUNTRIES, htDate } from './ht-intl';
import { hasTranslation, intlLocale, isLocale, Locale, LOCALE_COOKIE, paypalLocale, stripeLocale, translate, type Dict } from './core';

export type { Locale } from './core';
export { LOCALES, isLocale } from './core';

/**
 * Current UI language and marketplace currency for client rendering.
 * Set once by <Providers> from the server-resolved values; changing the
 * language stores a cookie (and the user's preference) and reloads.
 */
let current: Locale = 'es';
let currency = 'USD';

export function configureI18n(locale: Locale, defaultCurrency: string) {
  current = locale;
  currency = defaultCurrency || 'USD';
}

/**
 * The current language's strings: in the browser, loaded before hydration by /i18n/<locale>.<version>.js
 * (root layout); during server rendering, the dictionaries the server registered (dicts.ts).
 */
function dict(): Dict | undefined {
  if (current === 'es') return undefined;
  if (typeof window === 'undefined') return (globalThis as { __NX_I18N_ALL?: Record<Locale, Dict> }).__NX_I18N_ALL?.[current];
  return (window as unknown as { __NX_I18N?: Dict }).__NX_I18N;
}

/** In the browser, without the strings of a language that needs them (see `loadDictionary`). */
export const dictionaryMissing = (locale: Locale) => locale !== 'es' && typeof window !== 'undefined' && !(window as unknown as { __NX_I18N?: Dict }).__NX_I18N;

/**
 * Loads the strings by hand. When the server fails to build a page, Next answers with an empty document and
 * the browser draws everything, so the script of the root layout never ran. Resolves on failure too (Spanish).
 */
export const loadDictionary = (src: string) =>
  new Promise<void>((done) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = s.onerror = () => done();
    document.head.appendChild(s);
  });

export const getLocale = () => current;
export const getCurrency = () => currency;
export const getIntlLocale = () => intlLocale(current);
export const getStripeLocale = () => stripeLocale(current);
export const getPaypalLocale = () => paypalLocale(current);
/** True when the current language has its own translation of this Spanish text. */
export const isTranslated = (es: string) => hasTranslation(current, es, dict());

/** Translates a Spanish UI string to the current language. */
export function t(es: string, vars?: Record<string, string | number | null | undefined>) {
  return translate(current, es, vars, dict());
}

export async function switchLocale(next: Locale, persist?: (l: Locale) => Promise<unknown>) {
  if (!isLocale(next)) return;
  document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  try {
    await persist?.(next);
  } catch {
    /* preference is also kept in the cookie */
  }
  window.location.reload();
}

/** Date in the current language. Use it for any date that shows the month's name (Intl has no Haitian Creole). */
export function formatDate(d: Date, o: Intl.DateTimeFormatOptions) {
  const s = new Intl.DateTimeFormat(intlLocale(current), o).format(d);
  return current === 'ht' ? htDate(s) : s;
}

/** Localized country name for an ISO 3166-1 alpha-2 code. */
export function countryName(code?: string | null) {
  if (!code) return '';
  if (current === 'ht' && HT_COUNTRIES[code]) return HT_COUNTRIES[code];
  try {
    return new Intl.DisplayNames([intlLocale(current)], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}
