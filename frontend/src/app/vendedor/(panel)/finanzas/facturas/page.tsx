'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { errorMessage, get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useSellerStatsRows } from '@/lib/config';
import { fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { monthLabel } from '@/components/finance/commission-invoice';

/** Vendedor → Finanzas → Facturas: the monthly commission invoices issued to the store and the order invoices the team sent to it. */
export default function SellerCommissionInvoicesPage() {
  const q = useQuery({ queryKey: ['seller-commission-invoices'], queryFn: () => get('/seller/commission-invoices') });
  const pageSize = useSellerStatsRows().sellerListRows;
  // Optional block: it only shows up when the team sent at least one order invoice.
  const orders = useQuery({ queryKey: ['seller-order-invoices'], queryFn: () => get('/seller/order-invoices'), retry: false });
  return (
    <>
      <PageHeader crumbs={[{ label: t('Finanzas'), href: '/vendedor/finanzas' }, { label: t('Facturas de comisión') }]} title={t('Facturas de comisión')}
        description={t('Cada mes recibes una factura con las comisiones que el marketplace cobró sobre tus ventas. El importe ya se descontó de tus ventas.')} />
      {q.isLoading ? <PageLoader /> : q.error ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <Card>
          {q.data?.length ? (
            <PagedList always items={q.data as any[]} pageSize={pageSize} label="facturas" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Número')}</th><th>{t('Periodo')}</th><th>{t('Emitida')}</th><th>{t('Estado')}</th><th className="pr-5 text-right">{t('Total')}</th></tr></thead>
              <tbody className="divide-y divide-line">{rows.map((i: any) => (
                <tr key={i.id}>
                  <td className="px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={`/vendedor/finanzas/facturas/${i.id}`}>{i.number}</Link></td>
                  <td>{monthLabel(i.month)}</td>
                  <td className="text-muted">{fmtDate(i.issuedAt)}</td>
                  <td><Badge tone={i.status === 'VOID' ? 'red' : 'green'}>{i.status === 'VOID' ? t('Anulada') : t('Emitida')}</Badge></td>
                  <td className="pr-5 text-right font-semibold tabular-nums">{money(i.total, i.currency)}</td>
                </tr>
              ))}</tbody></table>}</PagedList>
          ) : <Empty icon={<FileText />} title={t('Aún no tienes facturas de comisión')} description={t('La primera llega al mes siguiente de tu primera venta con comisión.')} />}
        </Card>
      )}
      {!!orders.data?.length && (
        <Card className="mt-5" data-seller-order-invoices>
          <CardHeader icon={<FileText />} title={t('Facturas de pedidos')} subtitle={t('El detalle de una venta, con su comisión, que te envió el equipo.')} />
          <PagedList always items={orders.data as any[]} pageSize={pageSize} label="facturas" className="overflow-x-auto">{(rows) => <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Número')}</th><th>{t('Pedido')}</th><th>{t('Pagado')}</th><th>{t('Enviada')}</th><th className="pr-5 text-right">{t('Total')}</th></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((i: any) => (
              <tr key={i.id}>
                <td className="px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={`/vendedor/finanzas/facturas/pedido/${i.id}`}>{i.number}</Link></td>
                <td>{i.order}</td>
                <td className="text-muted">{fmtDate(i.paidAt)}</td>
                <td className="text-muted">{fmtDate(i.sentAt)}</td>
                <td className="pr-5 text-right font-semibold tabular-nums">{money(i.total, i.currency)}</td>
              </tr>
            ))}</tbody></table>}</PagedList>
        </Card>
      )}
    </>
  );
}
