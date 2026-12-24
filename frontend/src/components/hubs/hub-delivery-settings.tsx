'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, PackageCheck, Save } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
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
  const save = async () => {
    setBusy(true);
    try {
      const { countries, sizes, ...rest } = v;
      await put('/admin/settings', { settings: { 'hubs.delivery': { countries, sizes: Object.fromEntries(HUB_SIZES.map((s) => [s, numbers(sizes[s])])), ...numbers(rest) } } });
      await Promise.all([qc.invalidateQueries({ queryKey: ['admin-hubs-overview'] }), qc.invalidateQueries({ queryKey: ['admin-settings'] })]);
      toast.success(t('Configuración guardada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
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
        <div>
          <p className="font-semibold">{t('Países donde se puede elegir un Hub al comprar')}</p>
          <p className="text-sm text-muted">{t('La tienda, el Hub y la dirección del comprador deben estar en el mismo país. Sin ninguno marcado, los compradores no ven los Hubs.')}</p>
          <div className="mt-3 flex flex-wrap gap-6">
            {overview.countries.map((c: string) => (
              <Checkbox key={c} disabled={!d.payoutsReady && !v.countries.includes(c)} checked={v.countries.includes(c)} label={countryName(c)} onChange={(on) => setV({ ...v, countries: overview.countries.filter((x: string) => (x === c ? on : v.countries.includes(x))) })} />
            ))}
          </div>
          {!d.payoutsReady && <p className="mt-3 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" data-hub-payouts-pending><AlertTriangle className="size-4 shrink-0" /> {d.money?.ready ? t('Todavía no se puede encender: faltan las tres confirmaciones de «Dinero de los Hubs». Los demás valores ya puedes dejarlos listos.') : t('Todavía no se puede encender: falta la etapa que registra y paga la parte de cada Hub. Los demás valores ya puedes dejarlos listos.')}</p>}
        </div>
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
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {whole('unitsPerSize', t('Unidades por caja'), t('Con más unidades, la caja cuenta como el tamaño siguiente.'))}
          {whole('codeAttempts', t('Intentos del código'), t('Al llegar a ese número el paquete se bloquea y te avisamos.'))}
          {whole('storageDays', t('Días de espera en el Hub'), t('Después el paquete vuelve a la tienda.'))}
          {whole('reminderDays', t('Días de antelación del recordatorio'), t('0 = sin recordatorio al comprador.'))}
          {whole('transitDays', t('Días para llegar al Hub'), t('Si tarda más, aparece en Paquetes → Por revisar.'))}
          {whole('photoDays', t('Días que se guardan las fotos'), t('Se cuentan desde que termina el paquete.'))}
        </div>
      </div>
      <div className="border-t border-line px-5 py-4"><Button onClick={save} loading={busy} disabled={!d.ready} data-hub-delivery-save><Save /> {t('Guardar')}</Button></div>
    </Card>
  );
}
