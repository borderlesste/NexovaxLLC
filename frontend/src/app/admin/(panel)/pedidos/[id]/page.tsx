'use client';
import { t } from '@/lib/i18n';
import { use } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, get } from '@/lib/api';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { OrderDetailView } from '@/components/orders/order-detail';
import { RefundWithoutReturn } from '@/components/returns/refund-without-return';
import { useAuth } from '@/lib/auth';
import { OrderNumberCopy } from '@/components/orders/order-number-copy';

export default function AdminOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-order', id], queryFn: () => get(`/admin/orders/${id}`) });
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return q.error instanceof ApiError && q.error.status === 404 ? <ErrorBox message="No encontramos este pedido." /> : <QueryError q={q} />;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Pedidos'), href: '/admin/pedidos' }, { label: q.data.number }]} title={t('Pedido {n}', { n: q.data.number })} description={`Cliente: ${q.data.customer.name} · ${q.data.customer.email}`} actions={<><OrderNumberCopy number={q.data.number} />{can('orders.refundWithoutReturn') && <RefundWithoutReturn order={q.data} />}</>} />
      <OrderDetailView order={q.data} role="admin" onChanged={() => q.refetch()} />
    </>
  );
}
