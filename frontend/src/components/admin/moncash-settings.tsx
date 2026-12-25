'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, Copy, PlugZap, Smartphone, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiOrigin, errorMessage, post } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { useMoncashStatus } from '@/lib/moncash';
import { fmtDate, num } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { useCountries } from '@/components/shop/geo-fields';

/** What is typed is text; the API wants numbers and an empty commission means «not known yet». */
export const moncashToSave = (v: any) => ({ ...v, maxAmountHtg: Number(v.maxAmountHtg), feePercent: v.feePercent === '' || v.feePercent == null ? null : Number(v.feePercent) });

/**
 * Setting payments.moncash (Admin → Configuración → Pagos): MonCash as a payment method and as a payout method.
 * Rules are enforced by the API (backend/src/payments/moncash-settings.ts); the keys live in the server.
 */
export function MoncashSettingsCard({ value: v, base, onChange }: { value: any; base: string; onChange: (v: any) => void }) {
  const q = useMoncashStatus();
  const all = useCountries();
  const [testing, setTesting] = useState(false);
  const st = q.data;
  const countries: string[] = v?.countries ?? [];
  const set = (patch: Record<string, unknown>) => onChange({ ...v, ...patch });
  const copy = (x: string) => navigator.clipboard.writeText(x).then(() => toast.success(t('Copiado.')));
  const test = async () => {
    setTesting(true);
    try {
      const r = await post<{ ok: boolean }>('/admin/moncash/test');
      if (r.ok) toast.success(t('MonCash respondió: las claves funcionan.'));
      else toast.error(t('MonCash no aceptó las claves o no respondió.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setTesting(false);
    }
  };
  if (!v) return null;
  const steps: [boolean, string, string][] = st ? [
    [st.ready, t('Base de datos preparada'), t('Ejecuta en Supabase la migración 20261225070000.')],
    [st.configured, !st.configured ? t('Claves de MonCash en el servidor') : st.environment === 'LIVE' ? t('Claves reales en el servidor') : t('Claves de prueba en el servidor'), t('Agrega las claves de tu cuenta de comercio MonCash en las variables del servidor.')],
    [!!st.rate, st.rate ? t('Tasa del gourde: 1 {b} = {r} HTG ({d})', { b: base, r: num(st.rate.rate), d: fmtDate(st.rate.at) }) : t('Tasa del gourde'), t('Actualiza las tasas en Configuración → Monedas y revisa que HTG esté en la lista.')],
  ] : [];
  const toggles: [boolean, string, string, (on: boolean) => void, string][] = [
    [!!v.enabled, t('Aceptar pagos con MonCash'), t('El comprador paga en gourdes con la tasa del día. Las cuentas del marketplace siguen en {b}.', { b: base }), (on) => set({ enabled: on }), 'pay'],
    [!!v.payouts?.moncash, t('Cobrar por MonCash'), t('Tiendas, afiliados y Hubs pueden elegirlo para recibir su dinero. El equipo lo envía y registra la referencia.'), (on) => set({ payouts: { ...v.payouts, moncash: on } }), 'payout-moncash'],
    [!!v.payouts?.natcash, t('Cobrar por NatCash'), t('Igual que MonCash. NatCash todavía no se ofrece para pagar compras.'), (on) => set({ payouts: { ...v.payouts, natcash: on } }), 'payout-natcash'],
  ];
  return (
    <Card data-moncash-settings>
      <CardHeader icon={<Smartphone />} title={t('MonCash (Haití)')} subtitle={t('Pagos y cobros con el teléfono en Haití.')}
        action={st?.configured ? <Button size="sm" variant="outline" onClick={test} loading={testing} data-moncash-test><PlugZap /> {t('Probar la conexión')}</Button> : undefined} />
      <div className="space-y-5 p-5 text-sm">
        {queryFailed(q) ? <QueryError q={q} /> : st && (
          <>
            <ul className="grid gap-3 lg:grid-cols-3">
              {steps.map(([ok, title, hint]) => (
                <li key={title} className="flex gap-2" data-moncash-step data-ok={ok}>
                  {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-amber-600" />}
                  <span><b className="font-semibold">{title}</b>{!ok && <span className="block text-muted">{hint}</span>}</span>
                </li>
              ))}
            </ul>
            {st.configured && !st.usable && <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-amber-900"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {t('Las claves son de prueba y el sitio cobra dinero real, así que MonCash no se ofrece. Pon las claves reales.')}</p>}
            {st.toReturn > 0 && <p className="rounded-xl bg-amber-50 p-3 text-amber-900"><Link href="/admin/pagos-moncash" className="font-semibold underline">{t('Pagos de MonCash por devolver: {n}', { n: st.toReturn })}</Link></p>}
          </>
        )}
        <div className="space-y-3">
          {toggles.map(([on, title, desc, change, key]) => (
            <div key={key} className="flex items-center justify-between gap-4 rounded-xl border border-line p-4" data-moncash-toggle={key}>
              <span><b className="block">{title}</b><span className="text-xs text-muted">{desc}</span></span>
              <Switch checked={on} onCheckedChange={change} />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t('Comisión de MonCash (%)')} hint={t('La de tu contrato. Se registra como gasto en cada pago.')}><Input rule="percent" value={String(v.feePercent ?? '')} onChange={(e) => set({ feePercent: e.target.value })} data-moncash-fee /></Field>
          <Field label={t('Máximo por compra (HTG)')} hint={t('Las cuentas de MonCash tienen su propio límite.')} required><Input rule="integer" inputMode="numeric" value={String(v.maxAmountHtg ?? '')} onChange={(e) => set({ maxAmountHtg: e.target.value.replace(/\D/g, '') })} /></Field>
          <div className="space-y-2 sm:col-span-2">
            <Field label={t('Países de entrega donde se ofrece')} required>
              <Select value="" onChange={(e) => e.target.value && !countries.includes(e.target.value) && set({ countries: [...countries, e.target.value] })}>
                <option value="">{t('Agregar país…')}</option>
                {all.filter((c) => !countries.includes(c.code)).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </Select>
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {countries.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700">
                  {countryName(c)}
                  <button type="button" onClick={() => set({ countries: countries.filter((x) => x !== c) })} aria-label={t('Quitar {n}', { n: countryName(c) })}><X className="size-3" /></button>
                </span>
              ))}
            </div>
          </div>
        </div>
        {st && (
          <div className="rounded-xl bg-surface p-4">
            <p className="font-semibold">{t('Direcciones que pide MonCash')}</p>
            <dl className="mt-2 space-y-2">
              {([['Return URL', st.returnUrl], ['Alert URL', `${apiOrigin()}${st.alertPath}`]] as const).map(([k, u]) => (
                <div key={k} className="flex flex-wrap items-center gap-x-3 gap-y-1"><dt className="w-24 text-muted">{k}</dt><dd className="flex min-w-0 items-center gap-2"><code className="min-w-0 break-all text-xs">{u}</code><button type="button" onClick={() => copy(u)} aria-label={t('Copiar')}><Copy className="size-4 text-brand-600" /></button></dd></div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </Card>
  );
}
