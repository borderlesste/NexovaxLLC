'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Coins, Save } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { sameValues } from '@/lib/form-merge';
import { t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/misc';

/** Amounts are typed like in a cash register, always with two decimals. */
const forForm = (s: any) => ({ ...s, minimumPayout: Number(s.minimumPayout).toFixed(2), guaranteeAmount: Number(s.guaranteeAmount).toFixed(2) });

/** Admin → Hubs → Ajustes (setting hubs.money): what a Hub earns and when it is paid. Ranges and the launch checks are enforced by the API (backend/src/hubs/hub-money.ts). */
export function HubMoneySettings({ overview }: { overview: any }) {
  const qc = useQueryClient();
  const d = overview.delivery.money;
  const [v, setV] = useState<any>(() => forForm(d.settings));
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(forForm(d.settings)), [d.settings]);
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      const { checks, keepFeeNotCollected, ...numbers } = v;
      await put('/admin/settings', { settings: { 'hubs.money': { ...Object.fromEntries(Object.entries(numbers).map(([k, x]) => [k, x === '' ? null : Number(x)])), checks, keepFeeNotCollected } } });
      await Promise.all(['admin-hubs-overview', 'admin-settings', 'admin-hub-money'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      toast.success(t('Configuración guardada.'));
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty: !sameValues(v, forForm(d.settings)), where: [t('Dinero de los Hubs')], save });
  const field = (k: string, rule: 'integer' | 'percent' | 'money', label: string, hint: string) => (
    <Field key={k} label={label} hint={`(${d.limits[k][0]}–${d.limits[k][1]}${rule === 'percent' ? ' %' : rule === 'money' ? ` ${overview.currency}` : ''})`}>
      <Input rule={rule} value={String(v[k] ?? '')} onChange={(e) => setV({ ...v, [k]: e.target.value })} data-hub-money-field={k} />
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </Field>
  );
  const check = (k: string, title: string, hint: string) => (
    <Checkbox key={k} className="flex items-start" checked={v.checks[k]} onChange={(on) => setV({ ...v, checks: { ...v.checks, [k]: on } })} label={<span><b className="block">{title}</b><span className="text-muted">{hint}</span></span>} />
  );
  return (
    <Card data-hub-money-settings>
      <CardHeader icon={<Coins />} title={t('Dinero de los Hubs')} subtitle={t('Qué parte de la tarifa gana cada Hub, cuándo se le paga y qué guardamos como garantía.')} />
      <div className="space-y-6 p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {field('hubSharePercent', 'percent', t('Parte del Hub'), t('El resto de la tarifa es de NexovaX. Vale para las compras nuevas.'))}
          {field('holdDays', 'integer', t('Días sin reclamos'), t('Lo que gana con un paquete se puede pagar después de esos días.'))}
          {field('minimumPayout', 'money', t('Pago mínimo'), t('Lo que tenga por debajo se sigue acumulando. 0 = sin mínimo.'))}
          {field('guaranteePercent', 'percent', t('Garantía: parte que se guarda'), t('Se retiene poco a poco, en vez de pedir un depósito.'))}
          {field('guaranteeAmount', 'money', t('Garantía: hasta llegar a'), t('Se devuelve al cerrar el Hub. 0 = sin garantía.'))}
        </div>
        <Checkbox className="flex items-start" checked={v.keepFeeNotCollected} onChange={(on) => setV({ ...v, keepFeeNotCollected: on })}
          label={<span><b className="block">{t('No devolver la tarifa si el comprador no retira el paquete')}</b><span className="text-muted">{t('Recupera el valor de los productos. El aviso aparece al elegir el Hub y vale para las compras nuevas.')}</span></span>} />
        <div className="rounded-xl border border-line p-4" data-hub-launch-checks>
          <p className="font-semibold">{t('Antes de abrir el primer país')}</p>
          <p className="mb-3 text-sm text-muted">{t('Marca cada una solo cuando la tengas. Hasta entonces ningún comprador puede elegir un Hub, y si desmarcas una se cierran todos los países.')}</p>
          <div className="space-y-3 text-sm">
            {check('processor', t('Confirmación escrita del procesador de pagos'), t('Acepta que cobremos la tarifa de los Hubs y guardemos su parte hasta pagarles.'))}
            {check('legal', t('Revisión de un abogado'), t('La declaración que acepta el Hub, su responsabilidad por pérdidas y el dinero que retenemos.'))}
            {check('rehearsal', t('Ensayo en una copia de la base de datos'), t('Una entrega, un paquete perdido y un pago a un Hub, de principio a fin.'))}
          </div>
        </div>
      </div>
      <div className="border-t border-line px-5 py-4"><Button onClick={() => save()} loading={busy} data-hub-money-save><Save /> {t('Guardar')}</Button></div>
    </Card>
  );
}
