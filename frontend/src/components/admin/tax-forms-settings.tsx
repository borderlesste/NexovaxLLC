'use client';
import { FileSignature, Plus, Trash2 } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

const numOr = (s: string) => (s.trim() === '' ? '' : Number(s.replace(/[^\d.]/g, '')));

/**
 * Setting finance.tax_forms (Admin → Configuración → Comisiones): what a store needs before withdrawing
 * (W-9 / W-8BEN), the Form 1099-K thresholds (federal and per state), the warning level and reminders.
 * Limits are enforced by the API (backend/src/seller/tax-forms-settings.ts).
 */
export function TaxFormsSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? { enabled: true, payoutGate: 'SUBMITTED', thresholdAmount: 20000, thresholdTransactions: 200, stateThresholds: [], warnAtPercent: 80, renewalReminderDays: 60, notifySellers: true };
  const states: { state: string; amount: number; transactions: number }[] = v.stateThresholds ?? [];
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  const setState = (i: number, patch: any) => set('stateThresholds', states.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <Card className="mt-5" data-tax-forms-settings>
      <CardHeader icon={<FileSignature />} title={t('Formularios fiscales')} subtitle={t('W-9 / W-8BEN de las tiendas y límites del formulario 1099-K.')} />
      <div className="grid gap-4 p-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Pedir formulario fiscal a las tiendas')}</b><span className="block text-muted">{t('Las tiendas firman su W-9 (EE. UU.) o W-8BEN (otros países) en Finanzas → Datos fiscales.')}</span></span>
          <Switch checked={v.enabled !== false} onCheckedChange={(x) => set('enabled', x)} />
        </label>
        <Field label={t('Para poder retirar, la tienda necesita')} className="max-w-md">
          <Select value={v.payoutGate} onChange={(e) => set('payoutGate', e.target.value)} disabled={v.enabled === false}>
            <option value="SUBMITTED">{t('Un formulario firmado (aunque esté en revisión)')}</option>
            <option value="APPROVED">{t('Un formulario aprobado por el equipo')}</option>
            <option value="NONE">{t('Nada (no bloquear retiros)')}</option>
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Umbral federal del 1099-K: monto bruto anual')} hint={t('Se informa cuando la tienda supera este monto y también el número de transacciones.')}>
            <Input rule="money" value={String(v.thresholdAmount ?? '')} onChange={(e) => set('thresholdAmount', numOr(e.target.value))} />
          </Field>
          <Field label={t('Umbral federal del 1099-K: transacciones al año')}>
            <Input inputMode="numeric" value={String(v.thresholdTransactions ?? '')} onChange={(e) => set('thresholdTransactions', numOr(e.target.value))} />
          </Field>
          <Field label={t('Avisar desde este % de ambos límites')} hint={t('La tienda sin formulario recibe un recordatorio y aparece como «Cerca del límite».')}>
            <Input inputMode="numeric" value={String(v.warnAtPercent ?? '')} onChange={(e) => set('warnAtPercent', numOr(e.target.value))} suffix="%" />
          </Field>
          <Field label={t('Recordar la renovación del W-8 con estos días de anticipación')}>
            <Input inputMode="numeric" value={String(v.renewalReminderDays ?? '')} onChange={(e) => set('renewalReminderDays', numOr(e.target.value))} />
          </Field>
        </div>
        <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
          <span><b>{t('Enviar recordatorios y resultados de la revisión a las tiendas')}</b></span>
          <Switch checked={v.notifySellers !== false} onCheckedChange={(x) => set('notifySellers', x)} />
        </label>
        <div>
          <p className="text-sm font-semibold">{t('Umbrales por estado')}</p>
          <p className="text-xs text-muted">{t('Algunos estados piden informar desde montos menores. Se aplican a tiendas con W-9 y dirección en ese estado. 0 transacciones = basta con superar el monto.')}</p>
          <div className="mt-2 grid gap-2">
            {states.map((s, i) => (
              <div key={i} className="grid grid-cols-[5rem_1fr_1fr_auto] gap-2">
                <Input value={s.state} maxLength={2} placeholder="MA" aria-label={t('Estado')} onChange={(e) => setState(i, { state: e.target.value.toUpperCase() })} />
                <Input rule="money" value={String(s.amount ?? '')} aria-label={t('Monto')} onChange={(e) => setState(i, { amount: numOr(e.target.value) })} />
                <Input inputMode="numeric" value={String(s.transactions ?? '')} aria-label={t('Transacciones')} onChange={(e) => setState(i, { transactions: numOr(e.target.value) })} />
                <Button size="sm" variant="ghost" onClick={() => set('stateThresholds', states.filter((_, j) => j !== i))} aria-label={t('Quitar')}><Trash2 /></Button>
              </div>
            ))}
          </div>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => set('stateThresholds', [...states, { state: '', amount: 600, transactions: 0 }])} disabled={states.length >= 60}><Plus /> {t('Agregar estado')}</Button>
        </div>
      </div>
    </Card>
  );
}
