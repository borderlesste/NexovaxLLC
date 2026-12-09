/**
 * Recruitment prospects and tasks (Admin → Captación). Pure helpers: input cleaning and stage rules.
 *
 * Stages: the team sets the first ones by hand (CONTACTED, REPLIED, INTERESTED, NOT_INTERESTED); once the
 * prospect is linked to a store, the stage comes from the store's real data and only moves forward:
 * STORE_OPENED → PRODUCTS (kit.activeMinProducts published) → PAYOUT (payout method) → FIRST_SALE.
 */
import { badRequest } from '../common/errors';

export const MANUAL_STAGES = ['CONTACTED', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED'] as const;
export const AUTO_STAGES = ['STORE_OPENED', 'PRODUCTS', 'PAYOUT', 'FIRST_SALE'] as const;
export const STAGES = [...MANUAL_STAGES, ...AUTO_STAGES] as const;
export type ManualStage = (typeof MANUAL_STAGES)[number];
export type Stage = (typeof STAGES)[number];

/** Stage of a prospect from its manual status and its linked store's facts. */
export function prospectStage(p: { status: ManualStage; linked: boolean; products: number; payout: boolean; sold: boolean }, activeMinProducts: number): Stage {
  if (!p.linked) return p.status;
  if (p.sold) return 'FIRST_SALE';
  if (p.payout) return 'PAYOUT';
  if (p.products >= activeMinProducts) return 'PRODUCTS';
  return 'STORE_OPENED';
}

/** SQL twin of prospectStage over the columns of the prospects query (linked, products, payout, sold, status). */
export const STAGE_SQL = (minProductsParam: string) => `case when not linked then status when sold then 'FIRST_SALE' when payout then 'PAYOUT'
  when products >= ${minProductsParam} then 'PRODUCTS' else 'STORE_OPENED' end`;

export type ProspectInput = {
  name?: string; email?: string | null; phone?: string | null; handle?: string | null; locale?: string | null; channelId?: string | null;
  sells?: string | null; notes?: string | null; status?: string; nextStep?: string | null; nextStepAt?: string | null;
};

const clip = (v: unknown, max: number) => {
  const s = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};

/** International phone (+ country code) as E.164, or null. */
export function normalizeProspectPhone(v: unknown) {
  const raw = String(v ?? '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[\s().-]/g, '').replace(/^00/, '+');
  if (!/^\+[1-9]\d{6,14}$/.test(digits)) throw badRequest('PROSPECT_PHONE_INVALID', 'Escribe el teléfono con el código del país, por ejemplo +1 809 555 1234.');
  return digits;
}

export function normalizeProspect(i: ProspectInput, partial = false) {
  const name = clip(i.name, 120);
  if (!partial && !name) throw badRequest('PROSPECT_NAME_REQUIRED', 'Escribe el nombre del prospecto.');
  const email = i.email === undefined ? undefined : clip(i.email, 254)?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('PROSPECT_EMAIL_INVALID', 'El correo del prospecto no es válido.');
  const status = i.status === undefined ? undefined : i.status;
  if (status !== undefined && !(MANUAL_STAGES as readonly string[]).includes(status)) throw badRequest('PROSPECT_STATUS_INVALID', 'Estado no válido.');
  const locale = i.locale === undefined ? undefined : i.locale && ['es', 'en', 'fr', 'ht', 'pt'].includes(i.locale) ? i.locale : null;
  let nextStepAt: string | null | undefined = undefined;
  if (i.nextStepAt !== undefined) {
    nextStepAt = i.nextStepAt ? String(i.nextStepAt).slice(0, 10) : null;
    if (nextStepAt && (!/^\d{4}-\d{2}-\d{2}$/.test(nextStepAt) || Number.isNaN(Date.parse(nextStepAt)))) throw badRequest('PROSPECT_DATE_INVALID', 'Fecha no válida.');
  }
  const channel = i.channelId === undefined ? undefined : String(i.channelId ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || null;
  return {
    name: name ?? undefined,
    email,
    phone: i.phone === undefined ? undefined : normalizeProspectPhone(i.phone),
    handle: i.handle === undefined ? undefined : clip(i.handle, 120),
    locale,
    channelId: channel,
    sells: i.sells === undefined ? undefined : clip(i.sells, 200),
    notes: i.notes === undefined ? undefined : clip(i.notes, 2000),
    status: status as ManualStage | undefined,
    nextStep: i.nextStep === undefined ? undefined : clip(i.nextStep, 200),
    nextStepAt,
  };
}

/** Date (YYYY-MM-DD) `days` after `from`. */
export const addDays = (from: string | Date, days: number) => {
  const d = new Date(typeof from === 'string' ? `${from}T12:00:00Z` : from);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
