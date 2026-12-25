'use client';
import { useEffect, useState } from 'react';
import { Landmark } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useHaitiWallets } from '@/lib/moncash';
import { WALLETS, type PayoutProfile } from '@/lib/payout-profile';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { CountrySelect } from '@/components/shop/geo-fields';

const EMPTY = { method: 'PAYPAL', paypalEmail: '', walletAccount: '', holderName: '', bankName: '', accountNumber: '', accountType: 'CHECKING', routingCode: '', country: '' };

/** How a person wants to be paid: the same data for their affiliate commissions and for their Hub. */
export function PayoutProfileForm({ profile, description, onSaved }: { profile: PayoutProfile | null | undefined; description: string; onSaved: () => void }) {
  const [p, setP] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const haiti = useHaitiWallets(profile?.method);
  const wallets = { ...WALLETS, ...haiti };
  const wallet = wallets[p.method];
  useEffect(() => {
    if (profile) setP({ method: profile.method, paypalEmail: profile.paypalEmail ?? '', walletAccount: profile.bank?.account ?? '', holderName: profile.bank?.holderName ?? '', bankName: profile.bank?.bankName ?? '', accountNumber: profile.bank?.accountNumber ?? '', accountType: profile.bank?.accountType || 'CHECKING', routingCode: profile.bank?.routingCode ?? '', country: profile.bank?.country ?? '' });
  }, [profile]);
  const save = async () => {
    setBusy(true);
    try {
      await put('/me/affiliates/payout-profile', p.method === 'PAYPAL'
        ? { method: 'PAYPAL', paypalEmail: p.paypalEmail }
        : wallet
        ? { method: p.method, wallet: { holderName: p.holderName, account: p.walletAccount } }
        : { method: 'BANK', bank: { holderName: p.holderName, bankName: p.bankName, accountNumber: p.accountNumber, accountType: p.accountType, routingCode: p.routingCode, country: p.country } });
      toast.success(t('Método de cobro guardado.'));
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card p-5" data-aff-payout>
      <p className="flex items-center gap-2 font-bold"><Landmark className="size-5 text-brand-600" /> {t('Método de cobro')}</p>
      <p className="text-sm text-muted">{description}</p>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('Cobrar por')} required>
          <Select value={p.method} onChange={(e) => setP({ ...p, method: e.target.value })} data-aff-method>
            <option value="PAYPAL">PayPal</option>
            <option value="BANK">{t('Transferencia bancaria')}</option>
            {Object.entries(wallets).map(([k, w]) => <option key={k} value={k}>{w.label}</option>)}
          </Select>
        </Field>
        {p.method === 'PAYPAL' ? (
          <Field label={t('Correo de tu cuenta PayPal')} required><Input type="email" value={p.paypalEmail} onChange={(e) => setP({ ...p, paypalEmail: e.target.value })} data-aff-paypal /></Field>
        ) : wallet ? (
          <>
            <Field label={t(wallet.account)} required hint={t(wallet.hint)}>
              <Input type={haiti[p.method] ? 'tel' : p.method === 'ZELLE' ? 'text' : 'email'} placeholder={haiti[p.method] ? '+509 3712 3456' : undefined} value={p.walletAccount} maxLength={254} onChange={(e) => setP({ ...p, walletAccount: e.target.value })} data-aff-wallet />
            </Field>
            <Field label={t('Titular')} required><Input value={p.holderName} maxLength={80} onChange={(e) => setP({ ...p, holderName: e.target.value })} /></Field>
          </>
        ) : (
          <>
            <Field label={t('Titular')} required><Input value={p.holderName} maxLength={80} onChange={(e) => setP({ ...p, holderName: e.target.value })} /></Field>
            <Field label={t('Banco')} required><Input value={p.bankName} maxLength={80} onChange={(e) => setP({ ...p, bankName: e.target.value })} /></Field>
            <Field label={t('Número de cuenta / IBAN')} required><Input value={p.accountNumber} maxLength={40} onChange={(e) => setP({ ...p, accountNumber: e.target.value.replace(/\s/g, '') })} /></Field>
            <Field label={t('Tipo de cuenta')}>
              <Select value={p.accountType} onChange={(e) => setP({ ...p, accountType: e.target.value })}>
                <option value="CHECKING">{t('Corriente')}</option><option value="SAVINGS">{t('Ahorros')}</option>
              </Select>
            </Field>
            <Field label={t('Código SWIFT / ruta (opcional)')}><Input value={p.routingCode} maxLength={20} onChange={(e) => setP({ ...p, routingCode: e.target.value })} /></Field>
            <CountrySelect value={p.country} onChange={(v) => setP({ ...p, country: v })} required />
          </>
        )}
      </div>
      <div className="mt-4 flex justify-end"><Button loading={busy} onClick={save} data-aff-payout-save>{t('Guardar método de cobro')}</Button></div>
    </div>
  );
}
