import { countryName, t } from './i18n';
import { HAITI_WALLETS } from './moncash';

export type PayoutProfile = { method: string; paypalEmail: string | null; bank: Record<string, any> | null };

/** Wallets paid to an email (Zelle: email or US phone). Keep in sync with WALLET_METHODS in the API. */
export const WALLETS: Record<string, { label: string; account: string; hint: string }> = {
  WISE: { label: 'Wise', account: 'Correo de tu cuenta Wise', hint: 'Recibes en tu cuenta Wise y la retiras en tu moneda local.' },
  PAYONEER: { label: 'Payoneer', account: 'Correo de tu cuenta Payoneer', hint: 'Recibes en tu saldo de Payoneer.' },
  ZELLE: { label: 'Zelle', account: 'Correo o teléfono registrado en Zelle', hint: 'Solo para cuentas bancarias de EE. UU.' },
  SKRILL: { label: 'Skrill', account: 'Correo de tu cuenta Skrill', hint: 'Recibes en tu monedero Skrill.' },
};

export const payoutMethodLabel = (m?: string | null) => (m === 'PAYPAL' ? 'PayPal' : m === 'BANK' ? t('Transferencia bancaria') : (WALLETS[m ?? ''] ?? HAITI_WALLETS[m ?? ''])?.label ?? m ?? '—');

/** Where the money of an affiliate or of a Hub goes, in one line. Accounts show their last digits only. */
export const payoutDestination = (p: PayoutProfile) =>
  p.method === 'PAYPAL' ? `PayPal · ${p.paypalEmail}`
  : p.method !== 'BANK' ? `${payoutMethodLabel(p.method)} · ${p.bank?.account} · ${p.bank?.holderName}`
  : `${p.bank?.bankName} · ${p.bank?.holderName} · ****${String(p.bank?.accountNumber ?? '').slice(-4)} · ${countryName(p.bank?.country)}`;
