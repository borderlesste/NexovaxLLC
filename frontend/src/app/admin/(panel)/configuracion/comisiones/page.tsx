'use client';
import { Coins } from 'lucide-react';
import { fmtDate, money } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { AffiliatePayoutSettingsCard } from '@/components/admin/affiliate-payout-settings';
import { SellerBalanceSettingsCard } from '@/components/admin/seller-balance-settings';
import { PayoutRejectionSettingsCard } from '@/components/admin/payout-rejection-settings';
import { TaxFormsSettingsCard } from '@/components/admin/tax-forms-settings';
import { RollingReserveSettingsCard } from '@/components/admin/rolling-reserve-settings';
import { PeriodCloseSettingsCard } from '@/components/admin/period-close-settings';
import { CommissionInvoiceSettingsCard } from '@/components/admin/commission-invoice-settings';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Commissions() {
  const { s, d, set, rate, setRate } = useSettingsForm();
  return (
    <>
    <Card>
      <CardHeader icon={<Coins />} title={t('Comisiones y política de pagos')} subtitle={t('Reglas comerciales versionadas aplicadas en el checkout.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        <Field label={t('Comisión global por venta')}><Input rule="percent" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} suffix="%" /></Field>
        <div className="rounded-xl bg-surface p-4 text-sm"><p className="text-muted">{t('Versión vigente desde')}</p><b>{d.commission ? fmtDate(d.commission.effectiveFrom) : '—'}</b><p className="mt-1 text-xs text-muted">{t('Base: precio del producto después de descuentos (sin envío ni impuestos).')}</p></div>
        {d.payoutPolicy && (
          <div className="rounded-xl border border-line p-4 text-sm sm:col-span-2">
            <p className="font-bold">{t('Política de retiros ({c})', { c: d.payoutPolicy.currency })}</p>
            <ul className="mt-2 space-y-1 text-muted">
              <li>{t('Liberación de fondos: al entregarse el pedido')}{d.payoutPolicy.hold ? ` + ${Math.round(d.payoutPolicy.hold / 86400)} ${t('días')}` : ''}.</li>
              <li>{t('Monto mínimo de retiro')}: <b className="text-ink">{money(d.payoutPolicy.minimum, d.payoutPolicy.currency)}</b>.</li>
              <li>{t('Aprobación')}: {d.payoutPolicy.approval_mode === 'MANUAL' ? t('manual por el equipo de finanzas') : t('automática')}.</li>
            </ul>
          </div>
        )}
        <div className="flex items-start justify-between gap-3 rounded-xl border border-line p-4 text-sm sm:col-span-2" data-commission-breakdown-setting>
          <span><b className="block">{t('Mostrar el desglose de comisión al vendedor')}</b><span className="text-xs text-muted">{t('Apagado: en Finanzas, en su estado de cuenta, en sus pedidos y en el correo de nueva venta el vendedor ve sus ventas y su ganancia neta, sin el monto ni el porcentaje de la comisión. Solo las facturas muestran el detalle: la mensual de comisiones y las de pedido que le envíes. Los cálculos no cambian.')}</span></span>
          <Switch checked={!!s['features.seller_commission_breakdown']} onCheckedChange={(v) => set('features.seller_commission_breakdown', v)} />
        </div>
      </div>
    </Card>
    {s['finance.affiliate_payouts'] && <AffiliatePayoutSettingsCard value={s['finance.affiliate_payouts']} onChange={(v) => set('finance.affiliate_payouts', v)} />}
    <SellerBalanceSettingsCard value={s['finance.seller_balance']} onChange={(v) => set('finance.seller_balance', v)} />
    <RollingReserveSettingsCard value={s['finance.rolling_reserve']} onChange={(v) => set('finance.rolling_reserve', v)} />
    <TaxFormsSettingsCard value={s['finance.tax_forms']} onChange={(v) => set('finance.tax_forms', v)} />
    <PeriodCloseSettingsCard value={s['finance.period_close']} onChange={(v) => set('finance.period_close', v)} />
    <CommissionInvoiceSettingsCard value={s['finance.commission_invoices']} onChange={(v) => set('finance.commission_invoices', v)} />
    {s['finance.payout_rejection_reasons'] && <PayoutRejectionSettingsCard value={s['finance.payout_rejection_reasons']} onChange={(v) => set('finance.payout_rejection_reasons', v)} />}
    </>
  );
}

export default function CommissionsPage() {
  return <SettingsPage title={t('Comisiones')}><Commissions /></SettingsPage>;
}
