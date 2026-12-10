'use client';
import { Receipt } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

/**
 * Setting finance.commission_invoices (Admin → Configuración → Comisiones): automatic monthly commission
 * invoices to the stores. Limits are enforced by the API (backend/src/admin/commission-invoice-settings.ts).
 */
export function CommissionInvoiceSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { enabled: true, autoIssueDay: 5, numberPrefix: 'NXC', includeAdjustmentCharges: true, taxRate: 0, taxLabel: '', notifySellers: true, footerNote: '' };
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  return (
    <Card className="mt-5" data-commission-invoice-settings>
      <CardHeader icon={<Receipt />} title={t('Facturas de comisión')} subtitle={t('Cada mes, una factura por tienda con las comisiones cobradas en el mes anterior.')} />
      <div className="grid gap-4 p-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Emitir automáticamente')}</b><span className="block text-muted">{t('Si lo desactivas, emítelas a mano en Finanzas → Facturas de comisión.')}</span></span>
          <Switch checked={v.enabled !== false} onCheckedChange={(x) => set('enabled', x)} />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('Día de emisión')} hint={t('Entre 1 y 28, en la zona horaria del cierre contable.')}>
            <Input inputMode="numeric" value={String(v.autoIssueDay ?? '')} onChange={(e) => set('autoIssueDay', e.target.value === '' ? '' : Number(e.target.value.replace(/\D/g, '')))} />
          </Field>
          <Field label={t('Prefijo de numeración')} hint={t('2 a 10 letras o números. Ej.: NXC-2026-000001.')}>
            <Input value={v.numberPrefix ?? ''} maxLength={10} onChange={(e) => set('numberPrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </Field>
          <Field label={t('Impuesto sobre la comisión (%)')} hint={t('0 = sin impuesto. Consúltalo con tu contador.')}>
            <Input inputMode="decimal" value={String(v.taxRate ?? '')} onChange={(e) => set('taxRate', e.target.value === '' ? '' : Number(e.target.value.replace(/[^\d.]/g, '')))} />
          </Field>
        </div>
        {Number(v.taxRate) > 0 && (
          <Field label={t('Nombre del impuesto')} className="max-w-xs"><Input value={v.taxLabel ?? ''} maxLength={40} onChange={(e) => set('taxLabel', e.target.value)} /></Field>
        )}
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Incluir los cargos al saldo')}</b><span className="block text-muted">{t('Añade a la factura los cargos que el equipo hizo al saldo de la tienda en el mes.')}</span></span>
          <Switch checked={v.includeAdjustmentCharges !== false} onCheckedChange={(x) => set('includeAdjustmentCharges', x)} />
        </label>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Enviar la factura por correo a la tienda')}</b><span className="block text-muted">{t('También aparece en su campana de avisos y en Vendedor → Finanzas.')}</span></span>
          <Switch checked={v.notifySellers !== false} onCheckedChange={(x) => set('notifySellers', x)} />
        </label>
        <Field label={t('Nota al pie de la factura')} hint={t('Opcional, hasta 500 caracteres.')}>
          <Textarea rows={2} maxLength={500} value={v.footerNote ?? ''} onChange={(e) => set('footerNote', e.target.value)} />
        </Field>
      </div>
    </Card>
  );
}
