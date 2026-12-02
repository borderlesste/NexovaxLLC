/**
 * Public seller trust levels. Each one states only what the platform actually checked:
 *  - registered: the store signed up (always true for a listed store; no check implied).
 *  - payoutVerified: Finance verified an active payout account of the store.
 *  - identityVerified: staff verified the store's identity with an official document or registry
 *    (Admin → Vendedores → «Verificar identidad»). Reviewing the declared tax details is NOT this.
 */
export const SELLER_TRUST_SQL = (s: string, prefix = '') => `
  (${s}.identity_verified_at is not null) as ${prefix}identity_verified,
  exists (select 1 from public.seller_payout_accounts tpa
           where tpa.seller_id = ${s}.id and tpa.status = 'ACTIVE' and tpa.verification_status = 'VERIFIED') as ${prefix}payout_verified`;

export type SellerTrust = { registered: true; payoutVerified: boolean; identityVerified: boolean };

export function sellerTrust(r: any, prefix = ''): SellerTrust {
  return { registered: true, payoutVerified: !!r[`${prefix}payout_verified`], identityVerified: !!r[`${prefix}identity_verified`] };
}

/** What a buyer sees about who sells (EU DSA arts. 30-31, Omnibus directive: trader or private seller). */
export type PublicSellerIdentity = { trader: boolean; legalName: string | null; entityType: string; countryCode: string | null };

/** Natural persons not acting as a business (PERSONA_FISICA: legacy DR code). Their name is never shown. */
const PRIVATE_SELLER_TYPES = new Set(['INDIVIDUAL', 'PERSONA_FISICA']);

/**
 * Businesses (sole proprietors included) show their legal name and registration country: buyers are
 * entitled to know which trader they buy from. A private individual shows only that it is a private
 * seller and its country, never its name. No declared entity type yet: nothing to show.
 */
export function publicSellerIdentity(r: { legal_name?: string | null; entity_type_code?: string | null; registration_country_code?: string | null }): PublicSellerIdentity | null {
  if (!r.entity_type_code) return null;
  const trader = !PRIVATE_SELLER_TYPES.has(r.entity_type_code);
  return { trader, legalName: trader ? r.legal_name?.trim() || null : null, entityType: r.entity_type_code, countryCode: r.registration_country_code ?? null };
}
