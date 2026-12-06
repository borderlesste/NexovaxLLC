'use client';
import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import { useDelivery } from './delivery';

/**
 * Prices in the buyer's local currency (Admin → Configuración → Monedas). Prices, carts, orders and
 * payments stay in the marketplace currency (`base`); a rate only shows an approximate equivalent.
 * Local currency = the currency tied to the buyer's delivery country, unless the buyer chose to see
 * the marketplace currency (switch in the header, remembered in this browser).
 */
export interface FxDisplay {
  enabled: boolean;
  base: string;
  showSelector: boolean;
  currencies: { code: string; rate: number; countries: string[]; rateAt: string }[];
  attribution: { text: string; url: string } | null;
}

export interface LocalCurrency {
  /** Local currency code (e.g. DOP) */
  code: string;
  /** 1 base = rate local (margin included) */
  rate: number;
  rateAt: string;
  base: string;
}

const CHOICE_KEY = 'nx_currency_choice';
const listeners = new Set<() => void>();
const readChoice = () => {
  try {
    return localStorage.getItem(CHOICE_KEY) === 'BASE' ? 'BASE' : 'LOCAL';
  } catch {
    return 'LOCAL';
  }
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
/** Local currency (default) or the marketplace currency. */
export function setCurrencyChoice(choice: 'LOCAL' | 'BASE') {
  try {
    if (choice === 'BASE') localStorage.setItem(CHOICE_KEY, 'BASE');
    else localStorage.removeItem(CHOICE_KEY);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
  listeners.forEach((fn) => fn());
}
export const useCurrencyChoice = () => useSyncExternalStore(subscribe, readChoice, () => 'LOCAL' as const);

export function useFxDisplay() {
  return useQuery<FxDisplay>({ queryKey: ['fx-display'], queryFn: () => get('/fx/display'), staleTime: 10 * 60_000, retry: 1 }).data;
}

/** The buyer's local currency for their delivery country, ignoring their choice (null when none applies). */
export function useAvailableLocalCurrency(): LocalCurrency | null {
  const fx = useFxDisplay();
  const { context } = useDelivery();
  const country = context?.deliveryCountry;
  if (!fx?.enabled || !country) return null;
  const c = fx.currencies.find((x) => x.countries.includes(country) && x.code !== fx.base);
  return c ? { code: c.code, rate: c.rate, rateAt: c.rateAt, base: fx.base } : null;
}

/** The currency prices are shown in right now (null = the marketplace currency). */
export function useLocalCurrency(): LocalCurrency | null {
  const local = useAvailableLocalCurrency();
  const choice = useCurrencyChoice();
  return local && choice === 'LOCAL' ? local : null;
}

/** Converts an amount in the marketplace currency; rounded to the local currency's cents. */
export function toLocal(amount: string | number | null | undefined, local: LocalCurrency, digits = 2) {
  const n = Number(amount ?? 0) * local.rate;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
