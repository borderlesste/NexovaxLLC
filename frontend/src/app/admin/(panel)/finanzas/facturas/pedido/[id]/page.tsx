'use client';
import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { useInvoiceListHref } from '@/components/admin/invoice-search';
import { OrderInvoiceView } from '@/components/finance/order-invoice';

/** The store order's invoice with the commission breakdown, opened from Facturación → Pedidos or from the order itself. */
function Invoice() {
  const { id } = useParams<{ id: string }>();
  const list = useInvoiceListHref('');
  return <OrderInvoiceView path={`/admin/order-invoices/${id}`} back={(d) => (list ? { href: list, label: t('Facturación') } : { href: `/admin/pedidos/${d.orderId}`, label: t('Volver al pedido') })} send />;
}

export default function AdminOrderInvoicePage() {
  return <Suspense><Invoice /></Suspense>;
}
