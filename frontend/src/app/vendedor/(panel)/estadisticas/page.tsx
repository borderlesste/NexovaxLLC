'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronsUpDown, ChevronUp, Eye, Heart, Lightbulb, MousePointerClick, Package, Percent, Search, Send, ShoppingCart, TicketPercent } from 'lucide-react';
import { get } from '@/lib/api';
import { cn, money } from '@/lib/utils';
import { formatDate, getIntlLocale, t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Empty, PageLoader, Pills } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { PagedArea, usePager } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { DEFAULT_STATS_SORT, nextStatsSort, productStatsList, type StatsSort, type StatsSortKey } from '@/lib/product-stats-list';
import { statsActionHref, type StatsAction } from '@/lib/stats-actions';
import { Bars } from '@/components/charts/charts';
import { OfferCampaigns, OfferDialog } from '@/components/seller/offer-dialog';
import { SearchInsights } from '@/components/seller/search-insights';

const day = (d: string) => formatDate(new Date(String(d).slice(0, 10) + 'T12:00:00'), { day: '2-digit', month: 'short' });
const ACTION: Record<StatsAction, { label: string; icon: any }> = {
  COUPON: { label: 'Crear cupón', icon: TicketPercent },
  PRICE: { label: 'Cambiar precio u oferta', icon: Percent },
  EDIT: { label: 'Mejorar publicación', icon: Package },
  STOCK: { label: 'Reponer inventario', icon: Package },
};

const COLUMNS: [StatsSortKey, string][] = [
  ['title', 'Producto'], ['views', 'Visitas'], ['visitors', 'Visitantes'], ['avgDwellSeconds', 'Tiempo medio'], ['addToCart', 'Carrito'],
  ['favorites', 'Favoritos'], ['units', 'Vendidos'], ['conversion', 'Conversión'], ['stock', 'Stock'],
];
function sortText({ key, desc }: StatsSort) {
  if (key === 'title') return desc ? t('Ordenado por nombre, de la Z a la A') : t('Ordenado por nombre, de la A a la Z');
  if (key === DEFAULT_STATS_SORT.key && desc) return t('Ordenado por visitas');
  const a = t(COLUMNS.find(([k]) => k === key)![1]);
  return desc ? t('Ordenado por «{a}», de mayor a menor', { a }) : t('Ordenado por «{a}», de menor a mayor', { a });
}

/** Column title that orders the table. The arrow uses the gap between columns, so it takes no width. */
function SortHead({ column, label, sort, onSort }: { column: StatsSortKey; label: string; sort: StatsSort; onSort: (s: StatsSort) => void }) {
  const on = sort.key === column;
  const Icon = !on ? ChevronsUpDown : sort.desc ? ChevronDown : ChevronUp;
  return (
    <th className={column === 'title' ? 'px-5 py-2.5' : undefined} aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button type="button" onClick={() => onSort(nextStatsSort(sort, column))} className={cn('relative py-1 text-left hover:text-ink', on && 'text-ink')} data-stats-sort={column}>
        {t(label)}<Icon aria-hidden className={cn('absolute -right-3.5 top-1/2 size-3 -translate-y-1/2', !on && 'opacity-40')} />
      </button>
    </th>
  );
}

export default function SellerStatsPage() {
  const [days, setDays] = useState('30');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(DEFAULT_STATS_SORT);
  const [offerFor, setOfferFor] = useState<any>(null);
  const q = useQuery({ queryKey: ['seller-analytics', days], queryFn: () => get<any>(`/seller/analytics?days=${days}`), placeholderData: (p) => p });
  const size = useSellerStatsRows();
  const all = useMemo<any[]>(() => q.data?.products ?? [], [q.data]);
  const listed = useMemo(() => productStatsList(all, search, sort), [all, search, sort]);
  const tips = usePager(all.flatMap((p) => p.suggestions.map((sg: any) => ({ p, sg }))), size.listRows, days);
  const products = usePager(listed, size.productRows, `${days}|${sort.key}|${sort.desc}|${search.trim()}`);
  if (queryFailed(q)) return <QueryError q={q} />;
  if (q.isLoading || !q.data) return <PageLoader />;
  const d = q.data;
  const s = d.summary;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Inicio') }, { label: t('Estadísticas') }]} title={t('Estadísticas de tus productos')}
        description={t('Visitas, carritos, favoritos y ventas de cada producto. Son cifras totales: nunca se muestra quién es cada cliente.')}
        actions={<Pills value={days} onChange={setDays} options={[{ value: '7', label: t('7 días') }, { value: '30', label: t('30 días') }, { value: '90', label: t('90 días') }]} />} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5" data-stats-summary>
        <StatCard label={t('Visitas')} value={s.views.toLocaleString(getIntlLocale())} icon={<Eye />} hint={t('{n} visitantes', { n: s.visitors.toLocaleString(getIntlLocale()) })} />
        <StatCard label={t('Agregados al carrito')} value={s.addToCart.toLocaleString(getIntlLocale())} icon={<ShoppingCart />} />
        <StatCard label={t('En favoritos')} value={s.favorites.toLocaleString(getIntlLocale())} icon={<Heart />} hint={t('+{n} en el período', { n: s.favoritesAdded })} />
        <StatCard label={t('Pedidos')} value={s.orders.toLocaleString(getIntlLocale())} icon={<Package />} hint={t('Ventas: {a}', { a: money(s.revenue) })} />
        <StatCard label={t('Conversión')} value={s.conversion != null ? `${s.conversion} %` : '—'} icon={<MousePointerClick />} hint={t('Pedidos por cada 100 visitantes')} />
      </div>
      <Card className="mt-5">
        <CardHeader title={t('Actividad diaria')} subtitle={t('Visitas, carritos y pedidos por día')} />
        <div className="p-4"><Bars data={d.series} xKey="day" xFormatter={day} bars={[{ key: 'views', name: t('Visitas') }, { key: 'cart', name: t('Carritos') }, { key: 'orders', name: t('Pedidos') }]} currency={false} /></div>
      </Card>
      {tips.total > 0 && (
        <Card className="mt-5" data-stats-tips>
          <CardHeader icon={<Lightbulb />} title={t('Sugerencias')} subtitle={t('Acciones recomendadas según el comportamiento de tus visitantes')} />
          <PagedArea always pager={tips} label="sugerencias">
            <ul className="divide-y divide-line">
              {tips.rows.map(({ p, sg }) => (
                <li key={p.id + sg.code} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm" data-tip={sg.code}>
                  <div className="min-w-0 flex-1 basis-64">
                    <Badge tone={sg.tone} className="max-w-full"><span className="truncate" title={p.title}>{p.title}</span></Badge>
                    <p className="mt-1 text-muted">{t(sg.message, sg.params)}</p>
                  </div>
                  <span className="flex flex-wrap gap-2">
                    {sg.actions.map((a: string) => {
                      if (a === 'OFFER') return <Button key={a} size="sm" onClick={() => setOfferFor(p)} data-offer-open><Send /> {t('Ofrecer cupón a interesados')}</Button>;
                      const x = ACTION[a as StatsAction];
                      return <Button key={a} size="sm" variant="outline" asChild><Link href={statsActionHref(a as StatsAction, p.id)} data-tip-action={a}><x.icon /> {t(x.label)}</Link></Button>;
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </PagedArea>
        </Card>
      )}
      <Card className="mt-5">
        <CardHeader title={t('Por producto')} subtitle={sortText(sort)} />
        {all.length > 0 && <div className="border-b border-line p-4"><Input type="search" icon={<Search />} aria-label={t('Buscar en mis productos')} placeholder={t('Buscar en mis productos')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" data-stats-search /></div>}
        {products.total ? (
          <PagedArea always pager={products} label="productos"><div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-sm [&_:is(th,td):not(:first-child)]:whitespace-nowrap [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!" data-stats-products>
              <thead className="bg-surface text-left text-xs text-muted">
                <tr>{COLUMNS.map(([k, label]) => <SortHead key={k} column={k} label={label} sort={sort} onSort={setSort} />)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {products.rows.map((p) => (
                  <tr key={p.id} data-stats-row={p.id}>
                    <td className="px-5 py-3"><Link href={`/producto/${p.slug}`} className="font-semibold hover:text-brand-700">{p.title}</Link>
                      <span className="block text-xs text-muted">{p.price ? money(p.price) : '—'}{p.onSale ? ` · ${t('En oferta')}` : ''}{p.hasCoupon ? ` · ${t('Con cupón')}` : ''}</span></td>
                    <td className="font-semibold">{p.views}</td>
                    <td>{p.visitors}</td>
                    <td>{p.avgDwellSeconds != null ? `${p.avgDwellSeconds} s` : '—'}</td>
                    <td>{p.addToCart}</td>
                    <td>{p.favorites}{p.favoritesAdded > 0 && <span className="ml-1 text-xs text-emerald-700">+{p.favoritesAdded}</span>}
                      {(p.favorites > 0 || p.addToCart > 0) && <button className="block text-left text-xs font-semibold text-brand-700 hover:underline" onClick={() => setOfferFor(p)} data-offer-row-open={p.id}>{t('Ofrecer cupón')}</button>}</td>
                    <td>{p.units}<span className="block text-xs text-muted">{money(p.revenue)}</span></td>
                    <td>{p.conversion != null ? `${p.conversion} %` : '—'}</td>
                    <td className={p.stock <= 0 ? 'font-semibold text-red-600' : ''}>{p.stock}{p.waiting > 0 && <span className="block text-xs font-normal text-brand-700" data-waiting>{p.waiting === 1 ? t('1 espera') : t('{n} esperan', { n: p.waiting })}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div></PagedArea>
        ) : all.length ? (
          <Empty icon={<Search />} title={t('Ningún producto coincide con «{a}»', { a: search.trim() })} action={<Button size="sm" variant="outline" onClick={() => setSearch('')}>{t('Quitar la búsqueda')}</Button>} />
        ) : <Empty icon={<Eye />} title={t('Aún no hay datos')} description={t('Las estadísticas aparecen cuando tus productos reciben visitas.')} />}
      </Card>
      <SearchInsights days={days} />
      <OfferCampaigns />
      {offerFor && <OfferDialog product={{ id: offerFor.id, title: offerFor.title }} onClose={() => setOfferFor(null)} />}
    </>
  );
}
