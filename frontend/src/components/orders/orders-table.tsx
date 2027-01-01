'use client';
import Link from 'next/link';
import { cn, fmtDate, money } from '@/lib/utils';
import { StatusBadge } from '@/components/ui/badge';
import { Empty } from '@/components/ui/misc';
import { PagedArea, type Pager } from '@/components/ui/paged-list';
import { ShoppingCart } from 'lucide-react';
import { t } from '@/lib/i18n';

export function OrdersTable({ data, base, showSeller, pager, fading }: { data: any; base: string; showSeller?: boolean; pager: Pager; /** The next page is on its way. */ fading?: boolean; }) {
  if (!data.items.length) return <Empty icon={<ShoppingCart />} title={t('No hay pedidos')} />;
  return (
    <PagedArea always pager={pager} label="pedidos" className={cn('overflow-x-auto transition-opacity', fading && 'opacity-60')}>
      <table className="w-full min-w-[860px] text-sm">
        <thead className="bg-surface text-left text-xs font-semibold text-muted">
          <tr><th className="px-5 py-3">{t('Pedido')}</th><th>{t('Cliente')}</th>{showSeller && <th>{t('Vendedor')}</th>}<th>{t('Fecha')}</th><th>{t('Productos')}</th><th>{t('Total')}</th><th>{t('Estado')}</th><th /></tr>
        </thead>
        <tbody className="divide-y divide-line">
          {data.items.map((o: any) => (
            <tr key={o.sellerOrderId} className="hover:bg-surface/60">
              <td className="px-5 py-3 font-bold">#{o.orderNumber}</td>
              <td className="font-semibold">{o.customer.name}</td>
              {showSeller && <td className="text-muted">{o.seller.name}</td>}
              <td className="text-muted">{fmtDate(o.placedAt)}</td>
              <td className="text-muted">{o.units} {t(o.units === 1 ? 'producto' : 'productos')}</td>
              <td className="font-bold">{money(o.total, o.currency)}</td>
              <td><StatusBadge status={o.status} /></td>
              <td className="pr-5 text-right"><Link href={`${base}/${o.orderId}`} className="font-semibold text-brand-700 hover:underline">{t('Ver detalle')}</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </PagedArea>
  );
}
