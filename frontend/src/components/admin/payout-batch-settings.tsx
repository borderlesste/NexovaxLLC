'use client';
import { Layers } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { PayoutFileSettings } from '@/components/admin/payout-file-settings';

/**
 * Setting finance.payout_batches (Admin → Pagos por lote, /admin/pagos-lote): how due payouts are cut into batches
 * for the bank or PayPal. Limits are enforced by the API (backend/src/admin/payout-batch-settings.ts).
 */
export function PayoutBatchSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { enabled: true, maxPayoutsPerBatch: 10, maxAmountPerBatch: 0, approvePendingOnBuild: false, requireVerifiedAccount: true, numberPrefix: 'NXP', unpaidAlertDays: 2 };
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  return (
    <Card className="mt-5" data-payout-batch-settings>
      <CardHeader icon={<Layers />} title={t('Pagos por lote')} subtitle={t('Paga a varias tiendas a la vez con un solo archivo para el banco o PayPal.')} />
      <div className="grid gap-4 p-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Activar pagos por lote')}</b><span className="block text-muted">{t('Se usan en Finanzas → Pagos por lote. Los retiros también se pueden pagar uno por uno.')}</span></span>
          <Switch checked={v.enabled !== false} onCheckedChange={(x) => set('enabled', x)} />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('Máximo de pagos por lote')} hint={t('Entre 1 y 500. Con 23 retiros y 10 por lote salen 3 lotes: 10 + 10 + 3.')}>
            <Input inputMode="numeric" value={String(v.maxPayoutsPerBatch ?? '')} onChange={(e) => set('maxPayoutsPerBatch', e.target.value === '' ? '' : Number(e.target.value.replace(/\D/g, '')))} />
          </Field>
          <Field label={t('Monto máximo por lote')} hint={t('0 = sin límite. Úsalo si tu banco limita el monto por archivo o por día.')}>
            <Input inputMode="decimal" value={String(v.maxAmountPerBatch ?? '')} onChange={(e) => set('maxAmountPerBatch', e.target.value === '' ? '' : Number(e.target.value.replace(/[^\d.]/g, '')))} />
          </Field>
          <Field label={t('Prefijo de numeración')} hint={t('2 a 10 letras o números. Ej.: NXP-2026-0001.')}>
            <Input value={v.numberPrefix ?? ''} maxLength={10} onChange={(e) => set('numberPrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </Field>
        </div>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Aprobar los retiros pendientes al crear los lotes')}</b><span className="block text-muted">{t('Si está desactivado, solo entran los retiros que ya aprobaste.')}</span></span>
          <Switch checked={v.approvePendingOnBuild === true} onCheckedChange={(x) => set('approvePendingOnBuild', x)} />
        </label>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Solo métodos de cobro verificados')}</b><span className="block text-muted">{t('Los retiros a un método sin verificar quedan fuera del lote hasta que lo verifiques.')}</span></span>
          <Switch checked={v.requireVerifiedAccount !== false} onCheckedChange={(x) => set('requireVerifiedAccount', x)} />
        </label>
        <Field label={t('Avisar si un retiro aprobado sigue sin pagar')} hint={t('Días desde la aprobación, de 0 a 60. Los administradores reciben un aviso y se repite cada vez que pasan esos días. 0 = sin aviso.')}>
          <Input inputMode="numeric" className="max-w-40" value={String(v.unpaidAlertDays ?? 2)} onChange={(e) => set('unpaidAlertDays', e.target.value === '' ? '' : Number(e.target.value.replace(/\D/g, '')))} />
        </Field>
        <PayoutFileSettings value={v.files} onChange={(x) => set('files', x)} />
      </div>
    </Card>
  );
}
