'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PackageCheck, Save } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { sameValues } from '@/lib/form-merge';
import { countryName, t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { HUB_SIZES, hubSizeHint, hubSizeLabel } from '@/lib/hubs';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/misc';

/** Amounts are typed like in a cash register, always with two decimals. */
const forForm = (s: any) => ({ ...s, sizes: Object.fromEntries(HUB_SIZES.map((z) => [z, { ...s.sizes[z], min: Number(s.sizes[z].min).toFixed(2), max: Number(s.sizes[z].max).toFixed(2) }])) });

/** Admin → Hubs → Ajustes (setting hubs.delivery): where a Hub can be chosen at checkout, its fee and its deadlines. Ranges are enforced by the API (backend/src/hubs/hub-delivery.ts). */
export function HubDeliverySettings({ overview }: { overview: any }) {
  const qc = useQueryClient();
  const d = overview.delivery;
  const [v, setV] = useState<any>(() => forForm(d.settings));
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(forForm(d.settings)), [d.settings]);
  const numbers = (o: any) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, Number(x)]));
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      // The countries and the Hubs that take part are chosen in the Piloto page: they go back as they came.
      const { sizes, countries, prepareCountries, pilotHubs, cardOnly, ...rest } = v;
      await put('/admin/settings', { settings: { 'hubs.delivery': { countries, prepareCountries, pilotHubs, cardOnly, sizes: Object.fromEntries(HUB_SIZES.map((s) => [s, numbers(sizes[s])])), ...numbers(rest) } } });
      await Promise.all([qc.invalidateQueries({ queryKey: ['admin-hubs-overview'] }), qc.invalidateQueries({ queryKey: ['admin-settings'] })]);
      toast.success(t('Configuración guardada.'));
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty: !sameValues(v, forForm(d.settings)), where: [t('Entrega en Hubs')], save });
  const fee = (s: string, k: string) => ({ value: String(v.sizes[s][k] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, sizes: { ...v.sizes, [s]: { ...v.sizes[s], [k]: e.target.value } } }) });
  const whole = (k: string, label: string, hint: string) => (
    <Field key={k} label={label} hint={`(${d.limits[k][0]}–${d.limits[k][1]})`}>
      <Input rule="integer" value={String(v[k] ?? '')} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </Field>
  );
  return (
    <Card data-hub-delivery-settings>
      <CardHeader icon={<PackageCheck />} title={t('Entrega en Hubs')} subtitle={t('Dónde se puede elegir un Hub al comprar, cuánto cuesta y cuánto espera cada paquete.')} />
      <div className="space-y-6 p-5">
        <p className="rounded-lg bg-surface p-3 text-sm text-muted" data-hub-countries>{v.countries.length ? t('Los compradores ya pueden elegir un Hub en: {list}.', { list: v.countries.map(countryName).join(', ') }) : t('Ningún comprador ve los Hubs todavía.')} {t('Los países se abren y se cierran en la pestaña Piloto.')}</p>
        <div>
          <p className="font-semibold">{t('Tarifa que paga el comprador por paquete')}</p>
          <p className="text-sm text-muted">{t('Porcentaje de los productos de la tienda después del cupón, con un mínimo y un máximo. Es aparte de la comisión de la tienda.')}</p>
          <div className="mt-3 grid gap-3 lg:grid-cols-3">
            {HUB_SIZES.map((s) => (
              <fieldset key={s} className="rounded-xl border border-line p-4" data-hub-fee={s}>
                <legend className="px-1 text-sm font-bold">{hubSizeLabel(s)}</legend>
                <p className="mb-3 text-xs text-muted">{hubSizeHint(s)}</p>
                <div className="grid grid-cols-3 gap-2">
                  <Field label="%"><Input rule="percent" {...fee(s, 'percent')} /></Field>
                  <Field label={t('Mínimo')}><Input rule="money" {...fee(s, 'min')} /></Field>
                  <Field label={t('Máximo')}><Input rule="money" {...fee(s, 'max')} /></Field>
                </div>
              </fieldset>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">{t('Importes en {currency}.', { currency: overview.currency })}</p>
        </div>
        {typeof v.cardOnly === 'boolean' && (
          <Checkbox className="flex items-start" checked={v.cardOnly} onChange={(on) => setV({ ...v, cardOnly: on })}
            label={<span data-hub-card-only><b className="block">{t('Pagar solo con tarjeta o, en Haití, con MonCash')}</b><span className="text-muted">{t('Con tarjeta, si algo sale mal, el dinero vuelve solo. Con MonCash lo devuelve el equipo. Sin marcar, vale cualquier método de pago activo.')}</span></span>} />
        )}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {whole('unitsPerSize', t('Unidades por caja'), t('Con más unidades, la caja cuenta como el tamaño siguiente.'))}
          {whole('codeAttempts', t('Intentos del código'), t('Al llegar a ese número el paquete se bloquea y te avisamos.'))}
          {whole('storageDays', t('Días de espera en el Hub'), t('Después el paquete vuelve a la tienda.'))}
          {whole('reminderDays', t('Días de antelación del recordatorio'), t('0 = sin recordatorio al comprador.'))}
          {whole('transitDays', t('Días para llegar al Hub'), t('Si tarda más, aparece en Paquetes → Por revisar.'))}
          {whole('photoDays', t('Días que se guardan las fotos'), t('Se cuentan desde que termina el paquete.'))}
        </div>
      </div>
      <div className="border-t border-line px-5 py-4"><Button onClick={() => save()} loading={busy} disabled={!d.ready} data-hub-delivery-save><Save /> {t('Guardar')}</Button></div>
    </Card>
  );
}
