'use client';
import { ShieldCheck } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

/**
 * Setting finance.rolling_reserve (Admin → Configuración → Comisiones): share of each released sale held
 * for some days in new stores, to cover late refunds, returns and disputes. Limits are enforced by the API
 * (backend/src/seller/rolling-reserve-settings.ts). Per-store exceptions: Admin → Vendedores → tienda.
 */
export function RollingReserveSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { enabled: true, scope: 'NEW', percent: 10, holdDays: 30, newStoreDays: 90, newStoreOrders: 20 };
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  const num = (s: string) => (s.trim() === '' ? '' : Number(s.replace(/[^\d.]/g, '')));
  return (
    <Card className="mt-5" data-rolling-reserve-settings>
      <CardHeader icon={<ShieldCheck />} title={t('Reserva de seguridad')} subtitle={t('Retiene una parte de cada venta liberada durante unos días para cubrir reembolsos, devoluciones y disputas tardías.')} />
      <div className="grid gap-4 p-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Activar la reserva de seguridad')}</b><span className="block text-muted">{t('El dinero retenido sigue en el saldo disponible de la tienda, pero no puede retirarlo hasta su fecha. Las deudas con el marketplace sí pueden cubrirse con él.')}</span></span>
          <Switch checked={v.enabled !== false} onCheckedChange={(x) => set('enabled', x)} />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('Se aplica a')}>
            <Select value={v.scope ?? 'NEW'} onChange={(e) => set('scope', e.target.value)}>
              <option value="NEW">{t('Solo tiendas nuevas')}</option>
              <option value="ALL">{t('Todas las tiendas')}</option>
            </Select>
          </Field>
          <Field label={t('Porcentaje retenido (%)')} hint={t('Entre 0 y 50.')}>
            <Input inputMode="decimal" value={String(v.percent ?? '')} onChange={(e) => set('percent', num(e.target.value))} />
          </Field>
          <Field label={t('Días de retención')} hint={t('Entre 1 y 180.')}>
            <Input inputMode="numeric" value={String(v.holdDays ?? '')} onChange={(e) => set('holdDays', num(e.target.value))} />
          </Field>
        </div>
        {v.scope !== 'ALL' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Es nueva durante (días desde su activación)')} hint={t('Entre 0 y 730.')}>
              <Input inputMode="numeric" value={String(v.newStoreDays ?? '')} onChange={(e) => set('newStoreDays', num(e.target.value))} />
            </Field>
            <Field label={t('…o hasta completar (ventas liberadas)')} hint={t('Entre 0 y 1000. Deja de ser nueva cuando cumple las dos condiciones.')}>
              <Input inputMode="numeric" value={String(v.newStoreOrders ?? '')} onChange={(e) => set('newStoreOrders', num(e.target.value))} />
            </Field>
          </div>
        )}
        <p className="text-xs text-muted">{t('Los cambios valen para las ventas que se liberen desde ahora. Para eximir a una tienda o darle su propia reserva, o para liberar antes su dinero retenido, ve a Admin → Vendedores → la tienda → Saldo y ajustes.')}</p>
      </div>
    </Card>
  );
}
