'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Clock, Package, Search, ShoppingCart, Truck } from 'lucide-react';
import { get } from '@/lib/api';
import { usePagedQuery } from '@/components/ui/paged-list';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, StatCard } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PageLoader, Segmented } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { OrdersTable } from '@/components/orders/orders-table';
import { t } from '@/lib/i18n';

function AdminOrders() {
  const sp = useSearchParams();
  const [status, setStatus] = useState(sp.get('status') ?? '');
  const [search, setSearch] = useState(sp.get('search') ?? '');
  const counts = useQuery({ queryKey: ['admin-order-counts'], queryFn: () => get('/admin/orders/counts') });
  const { q, pager } = usePagedQuery(['admin-orders', status, search], (page) => get(`/admin/orders?status=${status}&search=${encodeURIComponent(search)}&page=${page}`));
  const c = counts.data;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Inicio') }, { label: t('Pedidos') }]} title={t('Pedidos')} description={t('Supervisa las compras, los pagos y los envíos del marketplace.')} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Pedidos totales')} value={c?.total ?? '—'} icon={<ShoppingCart />} />
        <StatCard label={t('Pendientes')} value={c ? c.pending_payment + c.to_prepare : '—'} icon={<Clock />} tone="amber" hint={t('requieren seguimiento')} />
        <StatCard label={t('En preparación')} value={c?.preparing ?? '—'} icon={<Package />} />
        <StatCard label={t('Entregados')} value={c?.delivered ?? '—'} icon={<Truck />} tone="green" />
      </div>
      <Card className="mt-5">
        <Segmented className="px-3" value={status} onChange={setStatus} options={[
          { value: '', label: t('Todos'), count: c?.total }, { value: 'PENDING_PAYMENT', label: t('Pendientes de pago'), count: c?.pending_payment }, { value: 'PAID', label: t('Pagados'), count: c?.to_prepare },
          { value: 'PREPARING', label: t('En preparación'), count: c?.preparing }, { value: 'SHIPPED', label: t('Enviados'), count: c?.shipped }, { value: 'DELIVERED', label: t('Entregados'), count: c?.delivered }, { value: 'CANCEL_REQUESTED', label: t('Cancelación solicitada'), count: c?.cancel_requested }, { value: 'CANCELLING', label: t('Cancelados por reembolsar'), count: c?.cancelling }, { value: 'CANCELLED', label: t('Cancelados'), count: c?.cancelled },
        ]} />
        <div className="p-4"><Input icon={<Search />} placeholder={t('Buscar pedido, cliente o tienda...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" /></div>
        {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data && <OrdersTable data={q.data} base="/admin/pedidos" showSeller pager={pager} fading={q.isPlaceholderData} />}
      </Card>
    </>
  );
}
export default function Page() { return <Suspense><AdminOrders /></Suspense>; }
