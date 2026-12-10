'use client';
import { Plus, Trash2, Wallet } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

/**
 * Setting finance.seller_balance (Admin → Configuración → Comisiones): automatic recovery of what a
 * store owes, largest manual adjustment, reasons offered in the adjustment form and the notice to the store.
 * Limits are enforced by the API (backend/src/seller/seller-balance-settings.ts).
 */
export function SellerBalanceSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { autoRecoverDebt: true, maxAdjustmentAmount: 5000, adjustmentReasons: [], notifySellerOnAdjustment: true };
  const reasons: string[] = v.adjustmentReasons ?? [];
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  const setReason = (i: number, x: string) => set('adjustmentReasons', reasons.map((r, j) => (j === i ? x : r)));
  return (
    <Card className="mt-5" data-seller-balance-settings>
      <CardHeader icon={<Wallet />} title={t('Saldo de las tiendas')} subtitle={t('Deudas de las tiendas con el marketplace y ajustes manuales de su saldo.')} />
      <div className="grid gap-4 p-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Descontar automáticamente el saldo a deber')}</b><span className="block text-muted">{t('Si una tienda debe dinero (por un reembolso o cargo posterior a su retiro), se descuenta de su saldo disponible en cuanto se liberan nuevas ventas y antes de cada retiro.')}</span></span>
          <Switch checked={v.autoRecoverDebt !== false} onCheckedChange={(x) => set('autoRecoverDebt', x)} />
        </label>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Avisar a la tienda de cada ajuste')}</b><span className="block text-muted">{t('Correo y notificación con el motivo y la explicación.')}</span></span>
          <Switch checked={v.notifySellerOnAdjustment !== false} onCheckedChange={(x) => set('notifySellerOnAdjustment', x)} />
        </label>
        <Field label={t('Monto máximo por ajuste')} hint={t('Entre 1 y 1.000.000, en la moneda del marketplace.')} className="max-w-xs">
          <Input rule="money" value={String(v.maxAdjustmentAmount ?? '')} onChange={(e) => set('maxAdjustmentAmount', Number(e.target.value.replace(/[^\d.]/g, '')) || '')} />
        </Field>
        <div>
          <p className="text-sm font-semibold">{t('Motivos de ajuste')}</p>
          <p className="text-xs text-muted">{t('Aparecen en el formulario de ajuste y la tienda ve el elegido. Máximo 20.')}</p>
          <div className="mt-2 grid gap-2">
            {reasons.map((r, i) => (
              <div key={i} className="flex gap-2">
                <Input value={r} maxLength={80} onChange={(e) => setReason(i, e.target.value)} />
                <Button size="sm" variant="ghost" onClick={() => set('adjustmentReasons', reasons.filter((_, j) => j !== i))} disabled={reasons.length <= 1} aria-label={t('Quitar')}><Trash2 /></Button>
              </div>
            ))}
          </div>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => set('adjustmentReasons', [...reasons, ''])} disabled={reasons.length >= 20}><Plus /> {t('Agregar motivo')}</Button>
        </div>
      </div>
    </Card>
  );
}
