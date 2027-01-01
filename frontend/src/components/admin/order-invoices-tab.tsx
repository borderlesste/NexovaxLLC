'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn, money } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox, Empty, PageLoader } from '@/components/ui/misc';
import { PagedArea } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { InvoiceFilters, invoiceDay, type InvoiceSearchState } from './invoice-search';

interface OrderInvoiceRow { id: string; number: string; sellerId: string; store: string; orderId: string; order: string; paidAt: string; cancelled: boolean; test: boolean; currency: string; total: string; refunded: string; commission: string; sentAt: string | null }
interface Result { items: OrderInvoiceRow[]; total: number; page: number; pageSize: number; timeZone: string }

function State({ row }: { row: OrderInvoiceRow }) {
  const refunded = Number(row.refunded);
  return (
    <span className="flex flex-wrap gap-1">
      {row.cancelled ? <Badge tone="red">{t('Cancelado')}</Badge> : refunded <= 0 ? <Badge tone="green">{t('Pagado')}</Badge>
        : <Badge tone="amber">{refunded >= Number(row.total) ? t('Reembolsado') : t('Reembolso parcial')}</Badge>}
      {row.test && <Badge tone="gray">{t('Prueba')}</Badge>}
    </span>
  );
}

/** Facturación → Pedidos: the invoice of every paid store order, to find, open and print. */
export function OrderInvoicesTab({ search }: { search: InvoiceSearchState }) {
  const { query, page } = search;
  const q = useQuery({
    queryKey: ['admin-order-invoices', query, page],
    // While paging, the page on screen stays until the next one arrives.
    placeholderData: (prev: Result | undefined, prevQuery) => (prevQuery?.queryKey[1] === query ? prev : undefined),
    queryFn: () => get<Result>(`/admin/order-invoices/search?${query}&page=${page}`),
  });
  const d = q.data;
  return (
    <Card data-order-invoices>
      <CardHeader icon={<FileText />} title={t('Facturas de pedidos')} subtitle={t('El detalle de cada venta pagada, con su comisión. Es informativa: no cobra nada.')} />
      <InvoiceFilters search={search} placeholder={t('Tienda, factura (V-12) o pedido (NX-1001)')} dateHint={t('Las fechas son las del pago del pedido.')}>
        <Checkbox checked={search.filters.test} onChange={(test) => search.set({ test })} label={t('Incluir pedidos de prueba')} />
      </InvoiceFilters>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : d?.items.length ? (
        <PagedArea always label={d.total === 1 ? 'factura' : 'facturas'} className={cn('overflow-x-auto border-t border-line transition-opacity', q.isPlaceholderData && 'opacity-60')}
          pager={{ page: d.page, pages: Math.max(1, Math.ceil(d.total / d.pageSize)), pageSize: d.pageSize, total: d.total, resetKey: query, setPage: (p) => search.set({ page: p }) }}>
          <table className="w-full min-w-[820px] text-sm [&_:is(th,td):last-child]:pr-5! [&_:is(th,td):not(:first-child)]:px-3">
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Factura')}</th><th>{t('Pedido')}</th><th>{t('Tienda')}</th><th>{t('Pagado')}</th><th>{t('Estado')}</th><th className="text-right">{t('Comisión neta')}</th><th className="text-right">{t('Total')}</th><th /></tr></thead>
            <tbody className="divide-y divide-line">{d.items.map((i) => {
              const href = search.invoiceHref(`/admin/facturacion/pedido/${i.id}`);
              return (
                <tr key={i.id}>
                  <td className="whitespace-nowrap px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={href}>{i.number}</Link>
                    {i.sentAt && <span className="block text-xs text-muted">{t('Enviada el {a}', { a: invoiceDay(i.sentAt, d.timeZone) })}</span>}</td>
                  <td className="whitespace-nowrap"><Link className="font-mono text-brand-700 hover:underline" href={`/admin/pedidos/${i.orderId}`}>{i.order}</Link></td>
                  <td><Link className="hover:underline" href={`/admin/vendedores/${i.sellerId}`}>{i.store}</Link></td>
                  <td className="whitespace-nowrap text-muted">{invoiceDay(i.paidAt, d.timeZone)}</td>
                  <td><State row={i} /></td>
                  <td className="whitespace-nowrap text-right tabular-nums">{money(i.commission, i.currency)}</td>
                  <td className="whitespace-nowrap text-right font-semibold tabular-nums">{money(i.total, i.currency)}</td>
                  <td className="text-right"><Button size="sm" variant="ghost" asChild><Link href={href}><FileText /> {t('PDF')}</Link></Button></td>
                </tr>
              );
            })}</tbody>
          </table>
        </PagedArea>
      ) : search.filtered ? <Empty icon={<FileText />} title={t('Ninguna factura coincide con la búsqueda')} />
        : <Empty icon={<FileText />} title={t('Aún no hay facturas de pedidos')} description={t('Cada pedido tiene la suya cuando el comprador paga.')} />}
    </Card>
  );
}
