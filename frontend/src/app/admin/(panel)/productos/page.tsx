'use client';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, Check, Clock, Download, Eye, FileText, Search, ShieldOff, Star } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { cn, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Empty, Segmented, Skeleton } from '@/components/ui/misc';
import { PagedArea, usePagedQuery } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { ProductImage } from '@/components/shop/product-card';
import { t } from '@/lib/i18n';
import { ReasonDialog } from '@/components/admin/reason-dialog';
import { FeaturedOrder } from '@/components/admin/featured-order';
import { toCsv } from '@/lib/csv';

function AdminProducts() {
  const sp = useSearchParams();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState(sp.get('search') ?? '');
  const [categoryId, setCategoryId] = useState('');
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => get('/categories'), staleTime: 300_000 });
  const readPage = (page: number, pageSize?: number) => get(`/admin/products?status=${status}&search=${encodeURIComponent(search)}&categoryId=${categoryId}&page=${page}${pageSize ? `&pageSize=${pageSize}` : ''}`);
  const { q, pager } = usePagedQuery(['admin-products', status, search, categoryId], readPage);
  const c = q.data?.counts;
  const [featKey, setFeatKey] = useState(0);
  const toggleFeatured = async (p: any) => {
    try {
      await post(`/admin/products/${p.id}/featured`, { featured: !p.featured });
      toast.success(p.featured ? t('Producto quitado de destacados.') : t('Producto destacado en la portada.'));
      q.refetch();
      setFeatKey((k) => k + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  // The product waiting for confirmation: nothing is sent until its dialog is confirmed.
  const [asking, setAsking] = useState<any>(null);
  const reactivating = asking?.status === 'SUSPENDED';
  const setSuspension = async (reason: string) => {
    try {
      const r = await post(`/admin/products/${asking.id}/suspend`, { action: reactivating ? 'REACTIVATE' : 'SUSPEND', reason: reason || undefined });
      // Suspended before it was ever published: it goes back to that state instead of to the catalog.
      const unpublished = reactivating && r?.status && r.status !== 'ACTIVE';
      toast.success(unpublished ? t('El producto volvió al estado que tenía antes de suspenderlo, sin publicarse.') : t('Producto actualizado.'));
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      qc.invalidateQueries({ queryKey: ['admin-products'] });
    }
  };
  const [exporting, setExporting] = useState(false);
  /** Every product that matches the filters, not only the page on screen. */
  const exportCsv = async () => {
    setExporting(true);
    try {
      const found = new Map<string, any>();
      for (let page = 1; ; page++) {
        const r = await readPage(page, 100);
        // Asked past the end, the API repeats the last page.
        if (!r.items.length || (r.page ?? page) < page) break;
        for (const p of r.items) found.set(p.id, p);
        if (found.size >= r.total) break;
      }
      const rows = [[t('Producto'), 'SKU', t('Categoría'), t('Vendedor'), t('Precio'), t('Stock'), t('Estado')], ...[...found.values()].map((p) => [p.title, p.sku, p.category, p.seller.name, p.price, p.stock, p.status])];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
      a.download = 'productos.csv';
      a.click();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel') }, { label: t('Productos') }]} title={t('Productos')} description={t('Administra el catálogo de productos de todos los vendedores.')} actions={<Button variant="secondary" onClick={exportCsv} loading={exporting}><Download /> {t('Exportar')}</Button>} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Productos registrados')} value={c?.total ?? '—'} icon={<Box />} hint={t('en todo el marketplace')} />
        <StatCard label={t('Publicados')} value={c?.active ?? '—'} icon={<Check />} tone="green" hint={t('activos en catálogo')} />
        <StatCard label={t('En revisión')} value={c?.pending ?? '—'} icon={<Clock />} hint={t('pendientes de moderación')} />
        <StatCard label={t('Borradores')} value={c?.draft ?? '—'} icon={<FileText />} tone="amber" hint={t('sin publicar')} />
      </div>
      {q.data?.featuredEnabled && <div className="mt-5"><FeaturedOrder refreshKey={featKey} /></div>}
      <Card className="mt-5">
        <Segmented className="px-3" value={status} onChange={setStatus} options={[
          { value: '', label: t('Todos'), count: c?.total }, { value: 'ACTIVE', label: t('Publicados') }, { value: 'PENDING_REVIEW', label: t('En revisión') }, { value: 'DRAFT', label: t('Borradores') }, { value: 'REJECTED', label: t('Rechazados') }, { value: 'SUSPENDED', label: t('Suspendidos') },
        ]} />
        <div className="flex flex-wrap gap-3 p-4">
          <Input icon={<Search />} placeholder={t('Buscar por nombre, SKU o vendedor...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="w-56"><option value="">{t('Categorías: todas')}</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </div>
        {q.isLoading ? <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div> : queryFailed(q) ? <QueryError q={q} /> : !q.data?.items.length ? <Empty icon={<Box />} title={t('Sin productos')} /> : (
          <PagedArea always pager={pager} label="productos" className={cn('overflow-x-auto transition-opacity', q.isPlaceholderData && 'opacity-60')}>
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Producto')}</th><th>{t('Categoría')}</th><th>{t('Vendedor')}</th><th>{t('Precio')}</th><th>{t('Stock')}</th><th>{t('Estado')}</th><th /></tr></thead>
              <tbody className="divide-y divide-line">
                {q.data.items.map((p: any) => (
                  <tr key={p.id}>
                    <td className="px-5 py-3"><div className="flex items-center gap-3"><ProductImage src={p.imageUrl} alt={p.title} className="size-12 rounded-lg bg-surface" /><span><b className="line-clamp-1">{p.title}</b><span className="text-xs text-muted">{t('SKU:')}{' '}{p.sku}</span></span></div></td>
                    <td className="text-muted">{p.category}</td><td>{p.seller.name}</td><td className="font-semibold">{p.price ? money(p.price) : '—'}</td>
                    <td className={p.stock === 0 ? 'font-semibold text-red-600' : ''}>{p.stock}</td><td><StatusBadge status={p.status} /></td>
                    <td className="pr-5 text-right">
                      <div className="flex justify-end gap-1">
                        {p.status === 'PENDING_REVIEW' ? <Button size="sm" variant="soft" asChild><Link href={`/admin/moderacion?p=${p.id}`}>{t('Revisar')}</Link></Button>
                          : p.status === 'ACTIVE' ? <Button size="sm" variant="ghost" asChild><Link href={`/producto/${p.slug}`} target="_blank"><Eye /></Link></Button> : null}
                        {q.data.featuredEnabled && p.status === 'ACTIVE' && <Button size="sm" variant="ghost" onClick={() => toggleFeatured(p)} title={p.featured ? t('Quitar de destacados') : t('Destacar en la portada')} aria-pressed={p.featured} data-featured={p.featured ? 'on' : 'off'}><Star className={p.featured ? 'fill-amber-400 text-amber-500' : ''} /></Button>}
                        {['ACTIVE', 'SUSPENDED'].includes(p.status) && <Button size="sm" variant="ghost" onClick={() => setAsking(p)} title={p.status === 'SUSPENDED' ? t('Reactivar') : t('Suspender')}><ShieldOff /></Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </PagedArea>
        )}
      </Card>
      {asking && (
        <ReasonDialog title={reactivating ? t('Reactivar producto') : t('Suspender producto')} description={asking.title} reason={reactivating ? 'optional' : 'required'} danger={!reactivating}
          confirmLabel={reactivating ? t('Reactivar') : t('Suspender')} onClose={() => setAsking(null)} onConfirm={setSuspension}>
          <p className="mb-3 text-sm text-muted">{reactivating ? t('El producto vuelve a publicarse en el catálogo.') : t('El producto deja de verse en el catálogo hasta que lo reactives. El motivo queda en su historial.')}</p>
        </ReasonDialog>
      )}
    </>
  );
}

export default function Page() {
  return <Suspense><AdminProducts /></Suspense>;
}
