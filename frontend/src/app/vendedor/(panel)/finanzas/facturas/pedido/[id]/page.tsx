'use client';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { OrderInvoiceView } from '@/components/finance/order-invoice';

/** An order invoice the team sent to the store (or any of its orders, when the commission breakdown is on). */
export default function SellerOrderInvoicePage() {
  const { id } = useParams<{ id: string }>();
  return <OrderInvoiceView path={`/seller/order-invoices/${id}`} back={() => ({ href: '/vendedor/finanzas/facturas', label: t('Facturas') })} />;
}
