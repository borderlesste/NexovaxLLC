'use client';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { OrderInvoiceView } from '@/components/finance/order-invoice';

/** Admin → Pedidos → pedido → «Factura»: the store order's invoice with the commission breakdown. */
export default function AdminOrderInvoicePage() {
  const { id } = useParams<{ id: string }>();
  return <OrderInvoiceView path={`/admin/order-invoices/${id}`} back={(d) => ({ href: `/admin/pedidos/${d.orderId}`, label: t('Volver al pedido') })} send />;
}
