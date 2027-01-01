'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ChevronRight, Package } from 'lucide-react';
import { get } from '@/lib/api';
import { cn, fmtDate, money } from '@/lib/utils';
import { StatusBadge } from '@/components/ui/badge';
import { Empty, Segmented, Skeleton } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Button } from '@/components/ui/button';
import { PagedArea, usePagedQuery } from '@/components/ui/paged-list';
import { ProductImage } from '@/components/shop/product-card';
import { t } from '@/lib/i18n';

export default function OrdersPage() {
  const [status, setStatus] = useState('');
  const { q, pager } = usePagedQuery(['my-orders', status], (page) => get(`/orders?status=${status}&page=${page}`));
  return (
    <div>
      <h1 className="text-3xl font-extrabold">{t('Mis pedidos')}</h1>
      <p className="text-muted">{t('Consulta el estado de tus compras y el seguimiento de cada envío.')}</p>
      <div className="card mt-6">
        <Segmented className="px-3" value={status} onChange={setStatus} options={[
          { value: '', label: t('Todos') }, { value: 'PENDING_PAYMENT', label: t('Pago pendiente') }, { value: 'PAID', label: t('Pagados') },
          { value: 'PREPARING', label: t('En preparación') }, { value: 'SHIPPED', label: t('Enviados') }, { value: 'DELIVERED', label: t('Entregados') }, { value: 'CANCELLED', label: t('Cancelados') },
        ]} />
        {q.isLoading ? <div className="space-y-3 p-5">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div> :
          queryFailed(q) ? <QueryError q={q} /> : !q.data?.items.length ? (
            status ? <Empty icon={<Package />} title={t('No hay pedidos con este estado')} />
              : <Empty icon={<Package />} title={t('Aún no tienes pedidos')} action={<Button asChild><Link href="/catalogo">{t('Explorar productos')}</Link></Button>} />
          ) : (
            <PagedArea always pager={pager} label="pedidos" className={cn('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
              <ul className="divide-y divide-line">
                {q.data.items.map((o: any) => (
                  <li key={o.sellerOrderId}>
                    <Link href={`/cuenta/pedidos/${o.orderId}`} className="flex items-center gap-4 p-5 hover:bg-surface">
                      <ProductImage src={o.imageUrl} alt={o.firstTitle ?? ''} className="size-16 shrink-0 rounded-xl bg-surface" />
                      {/* Phones: amount and status go under the text, so neither squeezes the other. */}
                      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-4">
                        <div className="min-w-0 sm:flex-1">
                          <p className="font-bold">{t('Pedido')}{' '}{o.orderNumber} <span className="font-normal text-muted">· {o.seller.name}</span></p>
                          <p className="truncate text-sm text-muted">{o.firstTitle}{o.itemLines > 1 ? t(' y {a} más', { a: o.itemLines - 1 }) : ''} · {o.units} {o.units === 1 ? t('artículo') : t('artículos')}</p>
                          <p className="text-xs text-muted">{fmtDate(o.placedAt)}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:mt-2 sm:block sm:shrink-0 sm:text-right"><p className="font-extrabold">{money(o.total, o.currency)}</p><StatusBadge status={o.status} className="sm:mt-1" />{Number(o.refunded) > 0 && <p className="text-xs text-muted sm:mt-1">{t('Reembolsado')} {money(o.refunded, o.currency)}</p>}</div>
                      </div>
                      <ChevronRight className="size-5 shrink-0 text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
            </PagedArea>
          )}
      </div>
    </div>
  );
}
