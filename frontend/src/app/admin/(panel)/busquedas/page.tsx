'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, MousePointerClick, Search, SearchX, Settings, ShoppingBag, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { fmtDate, fmtDateTime } from '@/lib/utils';
import { countryName, getIntlLocale, t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Empty, ErrorBox, PageLoader, Pills, Switch } from '@/components/ui/misc';
import { AreaTrend } from '@/components/charts/charts';

type Period = '24h' | '7d' | '30d' | '90d';
type Row = { term: string; searches: number; avg_results?: number; last_results?: number; clicked?: number; purchased?: number; last_at?: string; zero_searches?: number; countries?: string[]; locales?: string[]; previous?: number };

const n = (v: number) => Number(v ?? 0).toLocaleString(getIntlLocale());
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)} %` : '—');
const catalogHref = (term: string) => `/catalogo?q=${encodeURIComponent(term)}`;

function download(name: string, rows: (string | number)[][]) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
}

function Term({ term }: { term: string }) {
  return (
    <Link href={catalogHref(term)} target="_blank" className="inline-flex items-center gap-1 font-semibold hover:text-brand-700" title={t('Ver lo que encuentra el comprador')}>
      {term} <ExternalLink className="size-3 text-muted" />
    </Link>
  );
}

/** Admin → Búsquedas → Ajustes (setting search.analytics). */
function SearchSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get('/admin/settings') });
  const saved = q.data?.settings?.['search.analytics'];
  const [v, setV] = useState<any>(null);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (saved) {
      setV(saved);
      setWords((saved.ignoredTerms ?? []).join('\n'));
    }
  }, [saved]);
  if (q.isLoading || !v) return null;
  const num = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: Number(e.target.value.replace(/[^\d]/g, '')) || '' });
  const save = async () => {
    setBusy(true);
    try {
      const ignoredTerms = words.split(/[\n,]/).map((w) => w.trim()).filter(Boolean);
      await put('/admin/settings', { settings: { 'search.analytics': { ...v, ignoredTerms } } });
      await qc.invalidateQueries({ queryKey: ['admin-settings'] });
      await qc.invalidateQueries({ queryKey: ['admin-search-analytics'] });
      toast.success(t('Configuración guardada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mt-5">
      <CardHeader icon={<Settings />} title={t('Ajustes de las búsquedas')} subtitle={t('Qué se registra y cuánto tiempo se guarda. Nunca se guarda quién buscó.')} />
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <div className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 md:col-span-2">
          <div>
            <p className="font-semibold">{t('Registrar las búsquedas')}</p>
            <p className="text-sm text-muted">{t('Guarda cada búsqueda de la portada, el catálogo, la cabecera y Ctrl+K: el texto sin tildes ni mayúsculas, el idioma, el país aproximado y cuántos productos encontró. Apagado, no se guarda nada nuevo.')}</p>
          </div>
          <Switch checked={v.enabled !== false} onCheckedChange={(x) => setV({ ...v, enabled: x })} />
        </div>
        <Field label="Días que se guardan las búsquedas" hint="Entre 7 y 730. Las más antiguas se borran cada noche.">
          <Input inputMode="numeric" value={String(v.retentionDays ?? '')} onChange={num('retentionDays')} />
        </Field>
        <Field label="Mínimo de búsquedas para «En alza»" hint="Un término aparece en alza si se buscó al menos estas veces en el período y más que en el período anterior.">
          <Input inputMode="numeric" value={String(v.trendingMinSearches ?? '')} onChange={num('trendingMinSearches')} />
        </Field>
        <Field label="Filas por lista" hint="Entre 10 y 200.">
          <Input inputMode="numeric" value={String(v.reportLimit ?? '')} onChange={num('reportLimit')} />
        </Field>
        <div className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 md:col-span-2">
          <div>
            <p className="font-semibold">{t('Mostrar las búsquedas a las tiendas')}</p>
            <p className="text-sm text-muted">{t('En Vendedor → Estadísticas cada tienda ve las búsquedas que llevaron a sus productos, lo más buscado en sus categorías y las búsquedas sin resultados. Solo cifras totales.')}</p>
          </div>
          <Switch checked={v.sellersEnabled !== false} onCheckedChange={(x) => setV({ ...v, sellersEnabled: x })} />
        </div>
        <div className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 md:col-span-2">
          <div>
            <p className="font-semibold">{t('Aviso semanal a las tiendas')}</p>
            <p className="text-sm text-muted">{t('Cada lunes, en la campana y por correo, cada tienda recibe los términos más buscados de la semana en sus categorías. Las tiendas pueden desactivarlo en sus preferencias de notificaciones.')}</p>
          </div>
          <Switch checked={v.sellerWeeklyNotice !== false} onCheckedChange={(x) => setV({ ...v, sellerWeeklyNotice: x })} />
        </div>
        <Field label="Mínimo de búsquedas para mostrar un término a las tiendas" hint="Entre 2 y 100. Así ninguna tienda ve búsquedas sueltas.">
          <Input inputMode="numeric" value={String(v.sellerMinSearches ?? '')} onChange={num('sellerMinSearches')} />
        </Field>
        <Field label="Palabras ignoradas" hint="Una por línea. Las búsquedas que las contienen no se guardan ni se muestran (por ejemplo pruebas internas o palabras ofensivas)." className="md:col-span-2">
          <Textarea rows={4} value={words} onChange={(e) => setWords(e.target.value)} />
        </Field>
      </div>
      <div className="flex justify-end border-t border-line p-4">
        <Button onClick={save} disabled={busy}>{busy ? t('Guardando…') : t('Guardar cambios')}</Button>
      </div>
    </Card>
  );
}

/**
 * Whether searches are really being recorded: everything kept and the latest one received. Tells an empty
 * period (no one searched) apart from a recording problem.
 */
function RecordingStatus({ health, enabled }: { health?: { stored: number; last_at: string | null }; enabled: boolean }) {
  if (!health || !enabled) return null;
  const stale = !health.last_at || Date.now() - new Date(health.last_at).getTime() > 3 * 24 * 3600_000;
  return (
    <div className={`mb-4 rounded-xl border p-4 text-sm ${stale ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`} data-search-health>
      <b>{health.last_at ? t('Registro activo: última búsqueda recibida el {d}.', { d: fmtDateTime(health.last_at) }) : t('Registro activo, pero todavía no se ha recibido ninguna búsqueda.')}</b>{' '}
      {t('{a} búsquedas guardadas en total.', { a: n(health.stored) })}
      {stale && (
        <span className="mt-1 block text-xs">
          {t('Solo cuentan las búsquedas escritas en el buscador de la tienda (portada, cabecera o catálogo). Las visitas que llegan desde Google directamente a un producto o que navegan por categorías no son búsquedas. Pocas búsquedas significa pocas visitas: comparte enlaces de la tienda y activa el feed de Google para atraer tráfico.')}
        </span>
      )}
    </div>
  );
}

export default function AdminSearches() {
  const [period, setPeriod] = useState<Period>('7d');
  const q = useQuery({ queryKey: ['admin-search-analytics', period], queryFn: () => get(`/admin/search-analytics?period=${period}`) });
  const periods = [
    { value: '24h' as Period, label: t('24 horas') },
    { value: '7d' as Period, label: t('7 días') },
    { value: '30d' as Period, label: t('30 días') },
    { value: '90d' as Period, label: t('90 días') },
  ];
  const header = (
    <PageHeader
      crumbs={[{ label: t('Inicio') }, { label: t('Búsquedas') }]}
      title={t('Búsquedas')}
      description={t('Lo que buscan los compradores en el marketplace y lo que no encuentran. No se guarda quién buscó.')}
      actions={
        <>
          <Pills value={period} onChange={setPeriod} options={periods} />
          {q.data && (
            <Button
              variant="outline"
              onClick={() =>
                download(`busquedas-${period}.csv`, [
                  [t('Término'), t('Búsquedas'), t('Resultados'), t('Con clic'), t('Con compra'), t('Idiomas'), t('Países')],
                  ...(q.data.top as Row[]).map((r) => [r.term, r.searches, r.last_results ?? 0, r.clicked ?? 0, r.purchased ?? 0, (r.locales ?? []).join(' '), (r.countries ?? []).join(' ')]),
                  [],
                  [t('Sin resultados'), t('Búsquedas'), t('Países')],
                  ...(q.data.zero as Row[]).map((r) => [r.term, r.searches, (r.countries ?? []).join(' ')]),
                ])
              }
            >
              <Download /> {t('Exportar CSV')}
            </Button>
          )}
        </>
      }
    />
  );
  if (q.isLoading) return <>{header}<PageLoader /></>;
  if (q.isError || !q.data) return <>{header}<div className="card p-6"><ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div><SearchSettings /></>;
  const d = q.data;
  const tot = d.totals ?? {};
  const change = tot.previous ? ((tot.searches - tot.previous) / tot.previous) * 100 : null;
  const top: Row[] = d.top ?? [];
  const zero: Row[] = d.zero ?? [];
  const trending: Row[] = d.trending ?? [];
  return (
    <>
      {header}
      {!d.enabled && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{t('El registro de búsquedas está apagado: no se guardan búsquedas nuevas. Actívalo en los ajustes al final de esta página.')}</div>
      )}
      <RecordingStatus health={d.health} enabled={d.enabled} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Búsquedas" value={n(tot.searches)} icon={<Search />} change={change} hint={t('vs. período anterior')} />
        <StatCard label="Sin resultados" value={pct(tot.zero_results, tot.searches)} icon={<SearchX />} tone="red" hint={t('{a} búsquedas no encontraron productos', { a: n(tot.zero_results) })} />
        <StatCard label="Con clic en un producto" value={pct(tot.clicked, tot.searches)} icon={<MousePointerClick />} tone="amber" hint={t('{a} búsquedas', { a: n(tot.clicked) })} />
        <StatCard label="Terminan en compra" value={pct(tot.purchased, tot.searches)} icon={<ShoppingBag />} tone="green" hint={t('{a} búsquedas', { a: n(tot.purchased) })} />
      </div>

      <Card className="mt-5">
        <CardHeader title={t('Búsquedas en el tiempo')} subtitle={t('{a} términos distintos en el período', { a: n(tot.terms) })} />
        <div className="p-4">{d.series?.length ? <AreaTrend data={d.series} yKey="searches" currency={false} hourly={period === '24h'} /> : <Empty icon={<Search />} title={t('Aún no hay búsquedas en este período')} />}</div>
      </Card>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader icon={<Search />} title={t('Lo más buscado')} subtitle={t('Términos ordenados por número de búsquedas.')} />
          {top.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-xs text-muted">
                  <tr><th className="px-5 py-2.5">{t('Término')}</th><th className="text-right">{t('Búsquedas')}</th><th className="text-right">{t('Resultados')}</th><th className="text-right">{t('Con clic')}</th><th className="pr-5 text-right">{t('Con compra')}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {top.map((r) => (
                    <tr key={r.term}>
                      <td className="px-5 py-2.5"><Term term={r.term} /></td>
                      <td className="text-right font-bold">{n(r.searches)}</td>
                      <td className={`text-right ${r.last_results === 0 ? 'font-semibold text-red-600' : ''}`}>{n(r.last_results ?? 0)}</td>
                      <td className="text-right">{pct(r.clicked ?? 0, r.searches)}</td>
                      <td className="pr-5 text-right">{pct(r.purchased ?? 0, r.searches)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty icon={<Search />} title={t('Aún no hay búsquedas en este período')} />}
        </Card>

        <Card>
          <CardHeader icon={<SearchX />} title={t('Búsquedas sin resultados')} subtitle={t('Lo que la gente quiere y no encuentra: productos que conviene conseguir o vendedores que invitar.')} />
          {zero.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-xs text-muted">
                  <tr><th className="px-5 py-2.5">{t('Término')}</th><th className="text-right">{t('Veces sin resultados')}</th><th className="pl-4">{t('Países')}</th><th className="pr-5 text-right">{t('Última vez')}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {zero.map((r) => (
                    <tr key={r.term}>
                      <td className="px-5 py-2.5"><Term term={r.term} /></td>
                      <td className="text-right font-bold text-red-600">{n(r.zero_searches ?? r.searches)}</td>
                      <td className="pl-4 text-muted">{(r.countries ?? []).slice(0, 3).map((c) => countryName(c)).join(', ') || '—'}</td>
                      <td className="pr-5 text-right text-muted">{r.last_at ? fmtDate(r.last_at) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty icon={<SearchX />} title={t('Todas las búsquedas encontraron productos')} />}
        </Card>

        <Card>
          <CardHeader icon={<TrendingUp />} title={t('En alza')} subtitle={t('Términos que se buscan más que en el período anterior (mínimo {a} búsquedas).', { a: d.trendingMinSearches })} />
          {trending.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-xs text-muted">
                  <tr><th className="px-5 py-2.5">{t('Término')}</th><th className="text-right">{t('Ahora')}</th><th className="text-right">{t('Antes')}</th><th className="pr-5 text-right">{t('Cambio')}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {trending.map((r) => (
                    <tr key={r.term}>
                      <td className="px-5 py-2.5"><Term term={r.term} /></td>
                      <td className="text-right font-bold">{n(r.searches)}</td>
                      <td className="text-right text-muted">{n(r.previous ?? 0)}</td>
                      <td className="pr-5 text-right font-semibold text-emerald-600">{r.previous ? `+${(((r.searches - r.previous) / r.previous) * 100).toFixed(0)} %` : t('Nuevo')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty icon={<TrendingUp />} title={t('No hay términos en alza en este período')} />}
        </Card>

        <Card>
          <CardHeader title={t('Países que más buscan')} subtitle={t('País aproximado de cada búsqueda.')} />
          {d.countries?.length ? (
            <ul className="divide-y divide-line">
              {d.countries.map((c: { country: string; searches: number }) => (
                <li key={c.country} className="flex items-center justify-between px-5 py-2.5 text-sm"><span>{countryName(c.country)}</span><b>{n(c.searches)}</b></li>
              ))}
            </ul>
          ) : <Empty title={t('Sin datos de país en este período')} />}
        </Card>
      </div>
      <p className="mt-4 text-xs text-muted">{t('Las búsquedas se guardan {a} días. Una búsqueda cuenta como clic si el comprador abre un producto desde sus resultados, y como compra si compra ese producto en los 7 días siguientes.', { a: d.retentionDays })}</p>
      <SearchSettings />
    </>
  );
}
