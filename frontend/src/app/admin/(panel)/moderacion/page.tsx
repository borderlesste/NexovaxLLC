'use client';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Circle, Clock, ClipboardCheck, Eye, FileText, MessageSquare, Pencil, Search, Store, Video, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { cn, fmtDate, money, relative } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Empty, Segmented, Spinner } from '@/components/ui/misc';
import { PagedArea, usePagedQuery } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { ProductImage } from '@/components/shop/product-card';
import { getLocale, t } from '@/lib/i18n';
import { productMetadataLabels } from '@/lib/product-metadata';
import { taxClassLabel } from '@/lib/tax-class';
import { videoDuration } from '@/lib/product-video';
import { ModerationTabs } from './tabs';

function Moderation() {
  const sp = useSearchParams();
  const qc = useQueryClient();
  const [tab, setTab] = useState('PENDING_REVIEW');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(sp.get('p'));
  // One note per product: what was written for one is never sent with the decision about another.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const note = (selected && notes[selected]) || '';
  const [busy, setBusy] = useState<string | null>(null);
  const { q: list, pager } = usePagedQuery(['moderation', tab, search], (page) => get(`/admin/products?status=${tab}&search=${encodeURIComponent(search)}&page=${page}`));
  useEffect(() => {
    if (!selected && list.data?.items[0] && tab === 'PENDING_REVIEW') setSelected(list.data.items[0].id);
  }, [list.data, selected, tab]);
  const review = useQuery({ queryKey: ['review', selected], queryFn: () => get(`/admin/products/${selected}/review`), enabled: !!selected });
  const c = list.data?.counts;
  const decide = async (decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES') => {
    const id = selected;
    if (!id) return;
    setBusy(decision);
    try {
      await post(`/admin/products/${id}/moderate`, { decision, note: note || undefined });
      toast.success(decision === 'APPROVE' ? t('Producto aprobado y publicado.') : decision === 'REJECT' ? t('Producto rechazado.') : t('Se solicitaron cambios al vendedor.'));
      setNotes(({ [id]: _sent, ...rest }) => rest);
      qc.invalidateQueries({ queryKey: ['admin-attention'] });
      // The next product is chosen from the new list: the old one still has the product just decided.
      await qc.invalidateQueries({ queryKey: ['moderation'] });
      setSelected((now) => (now === id ? null : now));
      qc.removeQueries({ queryKey: ['review', id] });
    } catch (e) {
      toast.error(errorMessage(e));
      // Someone else may have decided it meanwhile.
      qc.invalidateQueries({ queryKey: ['moderation'] });
      qc.invalidateQueries({ queryKey: ['review', id] });
    } finally {
      setBusy(null);
    }
  };
  const r = review.data;
  const labels = productMetadataLabels(getLocale());
  const checks = r ? [[t('Información completa (título, descripción, categoría)'), r.checklist.complete], [t('Imágenes de calidad y reales del producto'), r.checklist.images], [t('Precio y stock válidos'), r.checklist.priceStock]] : [];
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel') }, { label: t('Moderación') }]} title={t('Moderación de productos')} description={t('Revisa, aprueba o rechaza los productos enviados por los vendedores del marketplace.')} />
      <ModerationTabs active="products" />
      <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard label={t('Pendientes de revisión')} value={c?.pending ?? '—'} icon={<Clock />} />
            <StatCard label={t('Aprobados hoy')} value={c?.approved_today ?? '—'} icon={<Check />} tone="green" />
            <StatCard label={t('Rechazados hoy')} value={c?.rejected_today ?? '—'} icon={<X />} tone="red" />
          </div>
          <Card>
            <Segmented className="px-3" value={tab} onChange={(v) => { setTab(v); setSelected(null); }} options={[
              { value: 'PENDING_REVIEW', label: t('Pendientes'), count: c?.pending }, { value: 'ACTIVE', label: t('Aprobados'), count: c?.active }, { value: 'REJECTED', label: t('Rechazados'), count: c?.rejected },
            ]} />
            <div className="p-4"><Input icon={<Search />} placeholder={t('Buscar por nombre, SKU o vendedor...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" /></div>
            {list.isLoading ? <div className="grid place-items-center py-10"><Spinner /></div> : queryFailed(list) ? <QueryError q={list} /> : !list.data?.items.length ? <Empty icon={<ClipboardCheck />} title={t('No hay productos en esta cola')} /> : (
              <PagedArea always pager={pager} label="productos" className={cn('overflow-x-auto transition-opacity', list.isPlaceholderData && 'opacity-60')}>
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Producto')}</th><th>{t('Vendedor / Tienda')}</th><th>{t('Fecha de envío')}</th><th>{t('Categoría')}</th><th>{t('Estado')}</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {list.data.items.map((p: any) => (
                      <tr key={p.id} onClick={() => setSelected(p.id)} className={cn('cursor-pointer hover:bg-surface/70', selected === p.id && 'bg-brand-50/70')}>
                        <td className="px-5 py-3"><div className="flex items-center gap-3"><ProductImage src={p.imageUrl} alt="" className="size-12 rounded-lg bg-surface" /><span><b className="line-clamp-1">{p.title}</b><span className="text-xs text-muted">{t('SKU:')}{' '}{p.sku}</span></span></div></td>
                        <td><span className="flex items-center gap-1"><Store className="size-4 text-muted" /> {p.seller.name}</span></td>
                        <td className="text-muted">{fmtDate(p.submittedAt ?? p.updatedAt)}<br /><span className="text-xs">{relative(p.submittedAt ?? p.updatedAt)}</span></td>
                        <td className="text-muted">{p.category}</td><td><StatusBadge status={p.status} label={p.status === 'PENDING_REVIEW' ? t('Pendiente') : undefined} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </PagedArea>
            )}
          </Card>
        </div>
        <Card className="h-fit 2xl:sticky 2xl:top-24">
          {!selected ? <Empty icon={<ClipboardCheck />} title={t('Selecciona un producto')} description={t('Elige un producto de la lista para revisarlo.')} /> : queryFailed(review) ? <QueryError q={review} /> : !r ? <div className="grid place-items-center py-16"><Spinner /></div> : (
            <div>
              <div className="flex items-start justify-between border-b border-line px-5 py-4">
                <div><p className="text-lg font-bold">{t('Revisión del producto')}</p><p className="text-xs text-muted">{t('Evalúa la información y decide su publicación.')}</p></div>
                <button onClick={() => setSelected(null)} aria-label={t('Cerrar')}><X className="size-5 text-muted" /></button>
              </div>
              <div className="space-y-5 p-5">
                <div className="flex gap-3">
                  <div className="grid w-[55%] content-start grid-cols-2 gap-2">
                    {r.media.map((m: any, i: number) => {
                      const variant = r.variants.find((v: any) => v.id === m.variantId);
                      return <figure key={m.id} className={i === 0 ? 'col-span-2' : undefined}>
                        <ProductImage src={m.url} alt={r.title} className="aspect-square w-full rounded-lg bg-surface" />
                        {variant && <figcaption className="break-words text-xs text-muted">{[...Object.values(variant.optionValues), variant.sku].join(' · ')}</figcaption>}
                      </figure>;
                    })}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1 text-sm">
                    <p className="text-lg font-extrabold leading-tight">{r.title}</p>
                    <p className="text-muted">{t('SKU:')}{' '}{r.variants[0]?.sku}</p>
                    <p><span className="text-muted">{t('Vendedor:')}</span> {r.seller.name} <StatusBadge status={r.seller.status} /></p>
                    <p><span className="text-muted">{t('Categoría:')}</span> {r.category}</p>
                    <p><span className="text-muted">{t('Categoría fiscal:')}</span> {taxClassLabel(r.taxClass ?? r.categoryTaxClass)}</p>
                    {r.condition && <p><span className="text-muted">{labels.condition}</span> <b>{r.condition === 'USED' ? labels.used : labels.new}</b></p>}
                    <p><span className="text-muted">{t('Precio:')}</span> <b>{r.variants[0]?.price ? money(r.variants[0].price) : '—'}</b></p>
                    <p><span className="text-muted">{t('Stock:')}</span> <b>{r.variants.reduce((a: number, v: any) => a + v.stock, 0)} {t('unidades')}</b> · {r.variants.length} {t('variantes')}</p>
                  </div>
                </div>
                {r.taxClassPending && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{t('El vendedor pide la categoría fiscal «{a}». La de su categoría es «{b}». Si apruebas el producto, se usará para calcular el impuesto.', { a: taxClassLabel(r.taxClass ?? r.categoryTaxClass), b: taxClassLabel(r.categoryTaxClass) })}</p>}
                {r.video && <div data-review-video>
                  <p className="mb-2 flex items-center gap-2 font-bold"><Video className="size-4 text-brand-600" /> {t('Video del producto')} <span className="font-normal text-muted">{videoDuration(r.video.durationSeconds)}</span></p>
                  <video key={r.video.url} src={r.video.url} poster={r.video.posterUrl ?? undefined} controls playsInline preload="none" aria-label={t('Video del producto')} className="aspect-video w-full rounded-lg bg-black object-contain" />
                </div>}
                <div>
                  <p className="mb-2 flex items-center gap-2 font-bold"><FileText className="size-4 text-brand-600" /> {t('Descripción del vendedor')}</p>
                  <p className="max-h-36 overflow-y-auto whitespace-pre-line rounded-xl border border-line bg-surface/60 p-3 text-sm">{r.description}</p>
                </div>
                {r.sizeGuide && <div>
                  <p className="mb-2 font-bold">{labels.sizeGuide}</p>
                  <p className="max-h-36 overflow-y-auto whitespace-pre-line break-words rounded-xl border border-line p-3 text-sm">{r.sizeGuide}</p>
                </div>}
                <div>
                  <p className="mb-2 flex items-center gap-2 font-bold"><ClipboardCheck className="size-4 text-brand-600" /> {t('Checklist de revisión')}</p>
                  <ul className="divide-y divide-line rounded-xl border border-line text-sm">
                    {checks.map(([lbl, ok]: any) => <li key={lbl} className="flex items-center gap-2 px-3 py-2.5">{ok ? <CheckCircle2 className="size-5 text-emerald-500" /> : <Circle className="size-5 text-amber-500" />} {t(lbl)}</li>)}
                    <li className="flex items-center gap-2 px-3 py-2.5"><Eye className="size-5 text-muted" /> <span>{t('Cumple con las políticas del marketplace')}<span className="block text-xs text-muted">{t('No se comprueba automáticamente: revísalo antes de aprobar.')}</span></span></li>
                  </ul>
                </div>
                <div>
                  <p className="mb-2 flex items-center gap-2 font-bold"><MessageSquare className="size-4 text-brand-600" /> {t('Notas de moderación')}{' '}<span className="font-normal text-muted">{t('(obligatorio al rechazar)')}</span></p>
                  <Textarea rows={3} value={note} onChange={(e) => { const id = selected, text = e.target.value; setNotes((n) => ({ ...n, [id]: text })); }} maxLength={300} placeholder={t('Agrega una nota sobre la revisión de este producto…')} />
                  <p className="mt-1 text-right text-xs text-muted">{note.length} / 300</p>
                </div>
                {r.status === 'PENDING_REVIEW' ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Button onClick={() => decide('APPROVE')} loading={busy === 'APPROVE'} disabled={!!busy}><Check /> {t('Aprobar')}</Button>
                    <Button variant="outline" onClick={() => decide('REQUEST_CHANGES')} loading={busy === 'REQUEST_CHANGES'} disabled={!!busy}><Pencil /> {t('Solicitar cambios')}</Button>
                    <Button variant="danger" onClick={() => decide('REJECT')} loading={busy === 'REJECT'} disabled={!!busy}><X /> {t('Rechazar')}</Button>
                  </div>
                ) : <p className="rounded-lg bg-surface p-3 text-center text-sm">{t('Estado actual:')}{' '}<StatusBadge status={r.status} /></p>}
              </div>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Moderation /></Suspense>;
}
