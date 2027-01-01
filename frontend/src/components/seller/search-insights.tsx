'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Lightbulb, Search, SearchX, Store } from 'lucide-react';
import { get } from '@/lib/api';
import { getIntlLocale, t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Empty } from '@/components/ui/misc';
import { PagedArea, usePager } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { ADMIN_PREVIEW_HASH } from '@/lib/search-analytics';

const n = (v: number) => Number(v ?? 0).toLocaleString(getIntlLocale());

function Term({ term }: { term: string }) {
  return (
    <Link href={`/catalogo?q=${encodeURIComponent(term)}${ADMIN_PREVIEW_HASH}`} target="_blank" className="inline-flex items-center gap-1 font-semibold hover:text-brand-700" title={t('Ver lo que encuentra el comprador')}>
      {term} <ExternalLink className="size-3 text-muted" />
    </Link>
  );
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm [&_:is(th,td):not(:first-child)]:pl-2">
        <thead className="bg-surface text-left text-xs text-muted">
          <tr>{head.map((h, i) => <th key={h} className={i === 0 ? 'px-5 py-2.5' : i === head.length - 1 ? 'pr-5 text-right' : 'text-right'}>{t(h)}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, k) => (
            <tr key={k}>{r.map((c, i) => <td key={i} className={i === 0 ? 'px-5 py-2.5' : i === r.length - 1 ? 'pr-5 text-right' : 'text-right'}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Vendedor → Estadísticas: what buyers search for (search analytics, aggregated). Terms appear only
 * after a minimum number of searches set by the marketplace, so no single search is ever shown.
 */
export function SearchInsights({ days }: { days: string }) {
  const q = useQuery({ queryKey: ['seller-search-insights', days], queryFn: () => get<any>(`/seller/search-insights?days=${days}`), placeholderData: (p) => p });
  const d = q.data;
  const size = useSellerStatsRows();
  const own = usePager<any>(d?.own ?? [], size.listRows, days);
  const category = usePager<any>(d?.category ?? [], size.listRows, days);
  const opportunities = usePager<any>(d?.opportunities ?? [], size.opportunityChips, days);
  if (!d || !d.enabled) return null;
  const empty = (title: string) => <Empty icon={<Search />} title={t(title)} description={t('Un término aparece cuando se buscó al menos {a} veces en el período.', { a: d.minSearches })} />;
  return (
    <section className="mt-5" data-search-insights>
      <div className="mb-3">
        <h2 className="text-lg font-extrabold">{t('Lo que buscan los compradores')}</h2>
        <p className="text-sm text-muted">{t('Búsquedas totales en el marketplace. Nunca se muestra quién buscó.')}</p>
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader icon={<Store />} title={t('Búsquedas que llevaron a tus productos')} subtitle={t('Lo que escribió la gente antes de abrir un producto de tu tienda.')} />
          {own.total
            ? <PagedArea always pager={own} label="búsquedas"><Table head={['Término', 'Clics', 'Compras']} rows={own.rows.map((r) => [<Term key="t" term={r.term} />, <b key="c">{n(r.clicks)}</b>, n(r.purchased)])} /></PagedArea>
            : empty('Aún no hay búsquedas que lleven a tus productos')}
        </Card>
        <Card className="flex flex-col">
          <CardHeader icon={<Search />} title={t('Lo más buscado en tus categorías')} subtitle={t('Términos con los que los compradores llegaron a productos de las categorías donde vendes.')} />
          {category.total
            ? <PagedArea always pager={category} label="búsquedas"><Table head={['Término', 'Categoría', 'Búsquedas', 'A tu tienda']} rows={category.rows.map((r) => [<Term key="t" term={r.term} />, <span key="c" className="text-muted">{r.category ? t(r.category) : '—'}</span>, <b key="s">{n(r.searches)}</b>, r.yours ? n(r.yours) : <span key="y" className="text-amber-700">{t('Ninguna')}</span>])} /></PagedArea>
            : empty('Aún no hay búsquedas en tus categorías')}
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader icon={<SearchX />} title={t('Oportunidades: búsquedas sin resultados')} subtitle={t('Lo que la gente busca en todo el marketplace y nadie vende todavía. Si puedes ofrecerlo, publícalo.')} />
          {opportunities.total ? (
            <PagedArea always pager={opportunities} label="búsquedas"><ul className="flex flex-wrap gap-2 p-5">
              {opportunities.rows.map((r) => (
                <li key={r.term} className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-sm">
                  <Lightbulb className="size-4 text-amber-500" /><span className="font-semibold">{r.term}</span><span className="text-xs text-muted">{t('{a} búsquedas', { a: n(r.searches) })}</span>
                </li>
              ))}
            </ul></PagedArea>
          ) : empty('No hay búsquedas sin resultados por ahora')}
        </Card>
      </div>
    </section>
  );
}
