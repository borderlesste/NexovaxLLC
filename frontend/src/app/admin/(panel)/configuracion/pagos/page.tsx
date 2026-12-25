'use client';
import { Landmark } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { MoncashSettingsCard } from '@/components/admin/moncash-settings';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Payments() {
  const { s, set } = useSettingsForm();
  const bt = s['payments.bank_transfer'] ?? {};
  const setBt = (k: string, v: any) => set('payments.bank_transfer', { ...bt, [k]: v });
  return (
    <>
    <Card>
      <CardHeader icon={<Landmark />} title={t('Transferencia bancaria')} subtitle={t('Datos que reciben los compradores que pagan por transferencia.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        <div className="flex items-center justify-between rounded-xl border border-line p-4 sm:col-span-2">
          <span><b className="block text-sm">{t('Aceptar pagos por transferencia')}</b><span className="text-xs text-muted">{t('El inventario se reserva hasta que finanzas confirme el pago (plazo en Seguridad).')}</span></span>
          <Switch checked={!!bt.enabled} onCheckedChange={(v) => setBt('enabled', v)} />
        </div>
        <Field label={t('Banco')} required><Input rule="businessName" value={bt.bank_name ?? ''} onChange={(e) => setBt('bank_name', e.target.value)} /></Field>
        <Field label={t('Titular de la cuenta')} required><Input rule="businessName" value={bt.account_holder ?? ''} onChange={(e) => setBt('account_holder', e.target.value)} /></Field>
        <Field label={t('Número de cuenta')} required><Input rule="bankAccount" value={bt.account_number ?? ''} onChange={(e) => setBt('account_number', e.target.value)} /></Field>
        <Field label={t('Routing / SWIFT / BIC')}><Input rule="swift" value={bt.routing_or_swift ?? ''} onChange={(e) => setBt('routing_or_swift', e.target.value || null)} /></Field>
        <Field label={t('IBAN')} className="sm:col-span-2"><Input rule="bankAccount" value={bt.iban ?? ''} onChange={(e) => setBt('iban', e.target.value || null)} /></Field>
        <Field label={t('Instrucciones para el comprador')} className="sm:col-span-2"><Textarea rows={3} value={bt.instructions ?? ''} onChange={(e) => setBt('instructions', e.target.value)} /></Field>
        {([['instructionsEn', 'English'], ['instructionsFr', 'Français'], ['instructionsHt', 'Kreyòl ayisyen'], ['instructionsPt', 'Português (Brasil)']] as const).map(([k, name]) => (
          <Field key={k} label={`${t('Instrucciones para el comprador')} (${name})`} hint={t('Si lo dejas vacío, se muestra el texto en español.')}><Textarea rows={3} maxLength={1000} value={bt[k] ?? ''} onChange={(e) => setBt(k, e.target.value)} data-bank-instructions={k} /></Field>
        ))}
      </div>
    </Card>
    <MoncashSettingsCard value={s['payments.moncash']} base={s['marketplace.currency']} onChange={(v) => set('payments.moncash', v)} />
    </>
  );
}

export default function PaymentsPage() {
  return <SettingsPage title={t('Pagos')}><Payments /></SettingsPage>;
}
