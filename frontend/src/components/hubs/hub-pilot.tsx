'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDashed, Rocket, Store, TrendingUp, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { cn, money, num } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Dialog, Empty, PageLoader, Pills, Switch } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

type State = 'CLOSED' | 'PREPARING' | 'OPEN';
type PilotHub = { id: string; applicationId: string; number: string; name: string; city: string; currency: string; maxPackageValue: number; maxHeldValue: number; capacity: number; open: number; takesPart: boolean; payout: boolean };

/** What each check of the API (backend/src/hubs/hub-pilot.service.ts) means and how to complete it. */
const check = (code: string, country: string): [string, string, string?] =>
  (({
    DATABASE: [t('Base de datos preparada'), t('Ejecuta en Supabase las migraciones de los Hubs.')],
    REFUNDS: [t('Reembolsos con impuesto en el envío'), t('Ejecuta en Supabase la migración 20261224210000: sin ella no se puede devolver una compra cuyo envío llevó impuesto.')],
    PROCESSOR: [t('Confirmación escrita del procesador de pagos'), t('Márcala en Ajustes cuando la tengas.')],
    LEGAL: [t('Revisión de un abogado'), t('Márcala en Ajustes cuando la tengas.')],
    REHEARSAL: [t('Ensayo en una copia de la base de datos'), t('Márcala en Ajustes cuando la tengas.')],
    CARD: [t('Cobros reales con tarjeta'), t('Activa los pagos reales del procesador antes de abrir.')],
    MONCASH: [t('Cobros reales con MonCash'), t('Pon las claves reales en el servidor y actívalo en Configuración → Pagos.'), '/admin/configuracion/pagos'],
    DESTINATION: [t('Compras con destino a {c}', { c: country }), t('Añade el país en Configuración → País de entrega.'), '/admin/configuracion/general'],
    HUBS: [t('Un Hub que participa y ya dijo cómo quiere cobrar'), t('Aprueba un Hub y pídele que complete Mi cuenta → Punto Hub → Cobros.')],
    STORES: [t('Una tienda con productos listos para un Hub'), t('Pon el país en preparación y pide a las tiendas que elijan el tamaño de la caja en cada producto.')],
  }) as Record<string, [string, string, string?]>)[code] ?? [code, ''];

const STATES = (): [State, string, string][] => [
  ['CLOSED', t('Cerrado'), t('Nadie ve los Hubs de este país.')],
  ['PREPARING', t('En preparación'), t('Las tiendas ya pueden elegir el tamaño de sus productos. Los compradores no ven nada.')],
  ['OPEN', t('Abierto'), t('Los compradores pueden elegir un Hub al pagar.')],
];

/** Admin → Hubs → Piloto: opens a country little by little, with the Hubs the team chooses, and shows how it goes. */
export function HubPilot({ overview }: { overview: any }) {
  const qc = useQueryClient();
  const settings = overview.delivery.settings;
  const [country, setCountry] = useState<string>(overview.countries[0]);
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({ queryKey: ['admin-hub-pilot', country], queryFn: () => get<any>(`/admin/hubs/pilot?country=${country}`) });
  const save = useMutation({
    mutationFn: (change: Record<string, unknown>) => put('/admin/settings', { settings: { 'hubs.delivery': { ...settings, ...change } } }),
    onSuccess: async () => {
      await Promise.all(['admin-hub-pilot', 'admin-hubs-overview', 'admin-settings'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setConfirm(false);
      toast.success(t('Configuración guardada.'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = q.data;
  const name = countryName(country);
  const without = (list: string[]) => list.filter((c) => c !== country);
  const setState = (s: State) => save.mutate({
    countries: s === 'OPEN' ? [...without(settings.countries), country] : without(settings.countries),
    prepareCountries: s === 'PREPARING' ? [...without(settings.prepareCountries), country] : without(settings.prepareCountries),
  });
  const setHubs = (ids: string[]) => save.mutate({ pilotHubs: [...p.pilotElsewhere, ...p.pilotPaused, ...ids] });
  const taking: string[] = p?.hubs.filter((h: PilotHub) => h.takesPart).map((h: PilotHub) => h.id) ?? [];
  const pending = p?.checks.filter((c: any) => !c.ok).length ?? 0;
  return (
    <div className="space-y-5" data-hub-pilot>
      <Pills value={country} onChange={setCountry} options={overview.countries.map((c: string) => ({ value: c, label: countryName(c) }))} />
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : (
        <>
          <Card>
            <CardHeader icon={<Rocket />} title={t('Apertura en {c}', { c: name })} subtitle={t('Se puede volver a cerrar cuando quieras: los paquetes en curso se siguen entregando.')} />
            <div className="grid gap-3 p-5 sm:grid-cols-3" role="radiogroup" aria-label={t('Apertura en {c}', { c: name })}>
              {STATES().map(([s, title, hint]) => {
                const on = p.state === s;
                return (
                  <button key={s} role="radio" aria-checked={on} disabled={save.isPending || (s === 'OPEN' && !on && !p.canOpen)} onClick={() => !on && (s === 'OPEN' ? setConfirm(true) : setState(s))} data-hub-pilot-state={s}
                    className={cn('flex flex-col items-start rounded-xl border p-4 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60', on ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line hover:bg-surface')}>
                    <b className="block">{title}</b><span className="text-muted">{hint}</span>
                  </button>
                );
              })}
            </div>
            <div className="border-t border-line p-5">
              <p className="font-semibold">{pending ? t('Comprobaciones que faltan para abrir: {n}', { n: pending }) : t('Todo listo para los compradores')}</p>
              <ul className="mt-3 grid gap-3 text-sm lg:grid-cols-2">
                {p.checks.map((c: any) => {
                  const [title, hint, href] = check(c.code, name);
                  return (
                    <li key={c.code} className="flex gap-2" data-hub-pilot-check={c.code} data-ok={c.ok}>
                      {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-amber-600" />}
                      <span><b className="font-semibold">{title}</b>{!c.ok && <span className="block text-muted">{href ? <Link href={href} className="text-brand-700 underline">{hint}</Link> : hint}</span>}</span>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 space-y-1 border-t border-line pt-4 text-sm text-muted">
                <p>{p.cardOnly ? country === 'HT' ? t('Las compras que se retiran en un Hub se pagan con tarjeta o con MonCash.') : t('Las compras que se retiran en un Hub se pagan solo con tarjeta.') : t('Las compras que se retiran en un Hub se pueden pagar con cualquier método activo.')}</p>
                <p data-hub-pilot-tax>{!p.tax ? t('{c} no tiene impuesto configurado. Confírmalo con tu contador antes de abrir.', { c: name })
                  : p.tax.onFee ? t('{tax}: se cobra también sobre la tarifa del Hub.', { tax: p.tax.provider === 'STRIPE_TAX' ? 'Stripe Tax' : `${p.tax.name} ${num(p.tax.percent)} %` })
                    : t('{tax}: no se cobra sobre la tarifa del Hub.', { tax: `${p.tax.name} ${num(p.tax.percent)} %` })}</p>
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader icon={<Warehouse />} title={t('Hubs que participan')} subtitle={t('Empieza con uno o dos. Los demás esperan, aunque estén aprobados.')}
              action={taking.length < p.hubs.length ? <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ pilotHubs: p.pilotElsewhere })} data-hub-pilot-all>{t('Que participen todos')}</Button> : undefined} />
            {p.hubs.length ? (
              <ul className="divide-y divide-line">
                {p.hubs.map((h: PilotHub) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-3 px-5 py-4" data-hub-pilot-hub={h.id}>
                    <div className="min-w-0 flex-1 text-sm">
                      <Link href={`/admin/hubs/${h.applicationId}`} className="font-bold hover:underline">{h.name} <span className="font-normal text-muted">· {h.number} · {h.city}</span></Link>
                      <p className="text-muted">{t('Hasta {a} por paquete y {b} guardados a la vez', { a: money(h.maxPackageValue, h.currency), b: money(h.maxHeldValue, h.currency) })} · {t('{a} de {b} paquetes', { a: num(h.open), b: num(h.capacity) })}</p>
                      {!h.payout && <p className="flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3.5 shrink-0" /> {t('Todavía no dijo cómo quiere cobrar.')}</p>}
                      {(h.maxPackageValue > p.limits.maxPackageValue || h.maxHeldValue > p.limits.maxHeldValue) && (
                        <p className="flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3.5 shrink-0" /> {t('Sus límites superan los iniciales ({a} y {b}).', { a: money(p.limits.maxPackageValue, p.currency), b: money(p.limits.maxHeldValue, p.currency) })}</p>
                      )}
                    </div>
                    {/* The last one is not taken out here: with an empty list every Hub would take part. */}
                    <label className="flex items-center gap-2 text-sm">{t('Participa')}
                      <Switch checked={h.takesPart} disabled={save.isPending || (h.takesPart && taking.length === 1)} onCheckedChange={(on) => setHubs(on ? [...taking, h.id] : taking.filter((x) => x !== h.id))} />
                    </label>
                  </li>
                ))}
              </ul>
            ) : <Empty icon={<Warehouse />} title={t('Todavía no hay Hubs activos en {c}', { c: name })} />}
          </Card>

          <Card>
            <CardHeader icon={<Store />} title={t('Tiendas')} subtitle={t('Las que envían desde {c}.', { c: name })} />
            <p className="p-5 text-sm" data-hub-pilot-stores>
              {t('Con productos listos para un Hub: {a}. Productos listos: {b}.', { a: num(p.stores.ready), b: num(p.stores.products) })} {p.stores.missing > 0 && <span className="text-muted">{t('Sin ningún tamaño elegido: {n}.', { n: num(p.stores.missing) })}</span>}
            </p>
          </Card>

          <Card>
            <CardHeader icon={<TrendingUp />} title={t('Cómo va')} subtitle={t('Desde el primer paquete. Las compras de prueba no cuentan.')} />
            {p.results ? <Results r={p.results} currency={p.currency} /> : <Empty icon={<TrendingUp />} title={t('Los resultados aparecerán con el primer paquete')} />}
          </Card>
        </>
      )}
      <Dialog open={confirm} onOpenChange={setConfirm} title={t('¿Abrir los Hubs en {c}?', { c: name })} footer={<>
        <Button variant="outline" onClick={() => setConfirm(false)}>{t('Cancelar')}</Button>
        <Button loading={save.isPending} onClick={() => setState('OPEN')} data-hub-pilot-open>{t('Abrir a compradores')}</Button>
      </>}>
        <p className="text-sm">{t('Desde ese momento los compradores con dirección en {c} podrán elegir un Hub y pagar de verdad. Hubs que participan: {n}. Les avisaremos.', { c: name, n: num(taking.length) })}</p>
      </Dialog>
    </div>
  );
}

const hours = (h: number | null) => (h == null ? '—' : h < 48 ? t('{n} h', { n: num(Math.round(h)) }) : t('{n} días', { n: num(Math.round(h / 24)) }));

function Results({ r, currency }: { r: any; currency: string }) {
  const item = (label: string, value: string, warn = false) => (
    <div key={label} className="rounded-xl bg-surface p-3"><dt className="text-xs text-muted">{label}</dt><dd className={cn('text-lg font-bold', warn && 'text-red-600')}>{value}</dd></div>
  );
  return (
    <dl className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-3 lg:grid-cols-4" data-hub-pilot-results>
      {item(t('Paquetes entregados'), t('{a} de {b}', { a: num(r.delivered), b: num(r.total) }))}
      {item(t('En camino'), num(r.coming))}
      {item(t('En los Hubs'), num(r.stored))}
      {item(t('Devueltos a la tienda'), num(r.returned), r.returned > 0)}
      {item(t('Perdidos'), num(r.lost), r.lost > 0)}
      {item(t('Dañados'), num(r.damaged), r.damaged > 0)}
      {item(t('Bloqueados por el código'), num(r.locked), r.locked > 0)}
      {item(t('De la tienda al Hub'), hours(r.hoursToHub))}
      {item(t('Del Hub al comprador'), hours(r.hoursToBuyer))}
      {item(t('Tarifas repartidas'), money(r.fees, currency))}
      {item(t('Para los Hubs'), money(r.hubPart, currency))}
      {item(t('Para NexovaX'), money(r.platformPart, currency))}
    </dl>
  );
}
