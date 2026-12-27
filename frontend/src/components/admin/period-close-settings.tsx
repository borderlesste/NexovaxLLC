'use client';
import { CalendarCheck } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

/**
 * Setting finance.period_close (Admin → Configuración → Comisiones): how months are cut and when they can be
 * closed in Admin → Finanzas → Cierre contable. Limits are enforced by the API (backend/src/admin/period-close-settings.ts).
 */
export function PeriodCloseSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { timeZone: 'America/New_York', closeAfterDays: 5, requireSequential: true, excludeTestOrders: true };
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  return (
    <Card className="mt-5" data-period-close-settings>
      <CardHeader icon={<CalendarCheck />} title={t('Cierre contable')} subtitle={t('Cómo se cortan los meses del balance de comprobación y cuándo se pueden cerrar.')} />
      <div className="grid gap-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Zona horaria de los meses')} hint={t('Nombre IANA, por ejemplo America/New_York. No se puede cambiar mientras haya meses cerrados.')}>
            <Input value={v.timeZone ?? ''} maxLength={64} onChange={(e) => set('timeZone', e.target.value.trim())} />
          </Field>
          <Field label={t('Días de espera tras fin de mes')} hint={t('Entre 0 y 60. Da tiempo a revisar el mes antes de cerrarlo. Lo que se registra después de fin de mes cuenta en el mes en que se registra.')}>
            <Input inputMode="numeric" value={String(v.closeAfterDays ?? '')} onChange={(e) => set('closeAfterDays', e.target.value === '' ? '' : Number(e.target.value.replace(/\D/g, '')))} />
          </Field>
        </div>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Cerrar los meses en orden')}</b><span className="block text-muted">{t('Un mes solo se cierra si los anteriores con movimientos ya están cerrados, y solo se puede reabrir el último cerrado.')}</span></span>
          <Switch checked={v.requireSequential !== false} onCheckedChange={(x) => set('requireSequential', x)} />
        </label>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Excluir pedidos de prueba')}</b><span className="block text-muted">{t('Con los pagos en modo real, los movimientos de pedidos pagados en modo de prueba no entran en el balance.')}</span></span>
          <Switch checked={v.excludeTestOrders !== false} onCheckedChange={(x) => set('excludeTestOrders', x)} />
        </label>
      </div>
    </Card>
  );
}
