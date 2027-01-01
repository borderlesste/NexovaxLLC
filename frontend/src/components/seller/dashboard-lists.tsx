'use client';
import Link from 'next/link';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Clock, Package, PackageCheck, ShoppingCart, TrendingUp } from 'lucide-react';
import { ApiError, errorMessage, get } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { cn, money, relative } from '@/lib/utils';
import { pageOf } from '@/lib/pager';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { Empty, ErrorBox, Spinner } from '@/components/ui/misc';
import { PagedArea, usePager } from '@/components/ui/paged-list';
import { ProductImage } from '@/components/shop/product-card';

export interface StockAlert { variantId: string; title: string; variantTitle?: string | null; available: number; state: string; imageUrl?: string | null }
export interface Activity { id?: string; kind: string; status?: string | null; number?: string | null; amount?: string | null; currency?: string | null; title: string; detail: string; at: string }
interface ActivityPage { items: Activity[]; total: number; page: number; pageSize: number }

// Both cards sit side by side: with pages they share the height, a short list ends where its rows end (self-start).

/** «Inventario y disponibilidad»: variants out of stock or running low, the most urgent first. `skus` = all the variants of the store. */
export function StockWatch({ items, skus = 0 }: { items: StockAlert[]; skus?: number }) {
  const pager = usePager(items, useSellerStatsRows().dashboardStockRows);
  return (
    <Card className={cn('flex min-w-0 flex-col', pager.pages < 2 && 'self-start')} data-stock-watch>
      <CardHeader title={t('Inventario y disponibilidad')} subtitle={t('Productos que requieren seguimiento')} action={<Link href="/vendedor/inventario" className="shrink-0 text-sm font-semibold text-brand-700">{t('Ver inventario →')}</Link>} />
      {items.length ? (
        <PagedArea always pager={pager} label="variantes">
          <ul className="divide-y divide-line">
            {pager.rows.map((i) => (
              <li key={i.variantId} className="flex items-center gap-3 px-5 py-3">
                <ProductImage src={i.imageUrl} alt={i.title} className="size-11 shrink-0 rounded-lg bg-surface" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 break-words text-sm font-semibold sm:line-clamp-1" title={i.title}>{i.title}</p>
                  <p className="break-words text-xs text-muted sm:truncate">{i.variantTitle ? `${i.variantTitle} · ` : ''}{t('Stock disponible:')}{' '}{i.available}</p>
                </div>
                <StatusBadge status={i.state} label={i.state === 'OK' ? t('Disponible') : i.state === 'LOW' ? t('Stock bajo') : t('Stock agotado')} />
              </li>
            ))}
          </ul>
        </PagedArea>
      ) : skus ? (
        <Empty icon={<PackageCheck />} title={t('Todo al día')} description={t('Ningún producto está agotado ni con stock bajo.')} />
      ) : (
        <Empty icon={<Package />} title={t('Aún no tienes productos')} action={<Button asChild size="sm"><Link href="/vendedor/productos/nuevo">{t('Crear producto')}</Link></Button>} />
      )}
    </Card>
  );
}

const REVIEW: Record<string, [string, typeof Check]> = {
  ACTIVE: ['Producto aprobado', Check],
  REJECTED: ['Producto rechazado', AlertTriangle],
  PENDING_REVIEW: ['Producto en revisión', Clock],
};

/** What a row says. Rows of an API without the separate fields keep the text it sent. */
function describe(a: Activity): { title: string; detail: string; Icon: typeof Check } {
  if (a.kind === 'ORDER')
    return { title: a.number ? t('Nuevo pedido #{a}', { a: `NX-${a.number}` }) : a.title, detail: a.amount ? t('Compra por {a}', { a: money(a.amount, a.currency ?? undefined) }) : a.detail, Icon: ShoppingCart };
  const [title, Icon] = REVIEW[a.status ?? ''] ?? [a.title, a.title.includes('rechazado') ? AlertTriangle : Check];
  return { title: t(title), detail: a.detail, Icon };
}

/**
 * «Actividad reciente»: every order and product review of the store, one page at a time from the API.
 * `latest` (the last few, sent with the dashboard) covers an API that does not have the paged list yet.
 */
export function RecentActivity({ latest }: { latest: Activity[] }) {
  const [page, setPage] = useState(1);
  const rows = useSellerStatsRows().dashboardActivityRows;
  const q = useQuery({ queryKey: ['seller-dashboard-activity', page], queryFn: () => get<ActivityPage>(`/seller/dashboard/activity?page=${page}`), placeholderData: keepPreviousData });
  const missing = q.error instanceof ApiError && q.error.status === 404;
  const local = pageOf(latest, page, rows);
  const view: ActivityPage | undefined = missing ? { ...local, items: local.rows } : q.data;
  const pages = view ? Math.max(1, Math.ceil(view.total / view.pageSize)) : 1;
  return (
    <Card className={cn('flex min-w-0 flex-col', pages < 2 && 'self-start')} data-recent-activity>
      <CardHeader title={t('Actividad reciente')} subtitle={t('Novedades de tu tienda')} />
      {!view ? (
        q.isError ? <div className="p-5"><ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div> : <div className="grid flex-1 place-items-center p-10"><Spinner /></div>
      ) : !view.total ? <Empty icon={<TrendingUp />} title={t('Sin actividad todavía')} /> : (
        <PagedArea always label="novedades" pager={{ page: view.page, pages, pageSize: view.pageSize, total: view.total, resetKey: '', setPage }}>
          <ul className={cn('divide-y divide-line transition-opacity', q.isPlaceholderData && 'opacity-60')}>
            {view.items.map((a, i) => {
              const { title, detail, Icon } = describe(a);
              return (
                <li key={a.id ?? i} className="flex gap-3 px-5 py-4">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600"><Icon className="size-4" /></span>
                  <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{title}</p><p className="truncate text-xs text-muted" title={detail}>{detail}</p></div>
                  <span className="shrink-0 text-xs text-muted">{relative(a.at)}</span>
                </li>
              );
            })}
          </ul>
        </PagedArea>
      )}
    </Card>
  );
}
