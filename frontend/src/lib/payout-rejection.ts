import { getLocale } from '@/lib/i18n';

/** Text of a cause in each language (backend/src/admin/payout-rejection-reasons.ts). */
export type RejectionText = { es: string; en?: string; fr?: string; ht?: string; pt?: string };
export interface RejectionReason extends RejectionText { id: string; kind: 'ALL' | 'BANK' | 'WALLET' }

/** In the language of the page; one left empty reads in English, or else in Spanish. */
export const rejectionText = (r: RejectionText) => {
  const l = getLocale();
  return r[l] || (l !== 'es' && r.en) || r.es;
};
/** What a store has to correct: the causes chosen, or the text typed before there was a list. */
export const rejectionCauses = (m: { reasons?: RejectionText[] | null; reason?: string | null }): string[] =>
  m.reasons?.length ? m.reasons.map(rejectionText) : m.reason ? [m.reason] : [];

export const reasonsFor = (list: RejectionReason[], methodCode: string) =>
  list.filter((r) => r.kind === 'ALL' || (r.kind === 'BANK') === (methodCode === 'BANK_ACCOUNT'));
