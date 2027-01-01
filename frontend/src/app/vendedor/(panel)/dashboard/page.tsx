'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Box, CreditCard, ShoppingCart, Truck } from 'lucide-react';
import { errorMessage, get } from '@/lib/api';
import { money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Select } from '@/components/ui/input';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { AreaTrend, Donut } from '@/components/charts/charts';
import { useAuth } from '@/lib/auth';
import { RecentActivity, StockWatch } from '@/components/seller/dashboard-lists';
import { SellerSetupGuide } from '@/components/seller/setup-guide';
import { WithdrawalCard } from '@/components/seller/withdrawal-card';
import { t } from '@/lib/i18n';

/** Status each order shows in Pedidos; the last ones are of an API that still sends the fulfilment state. */
const MIX: Record<string, string> = { PENDING_PAYMENT: 'Pendientes de pago', PAID: 'Por preparar', PREPARING: 'Preparando', CANCEL_REQUESTED: 'Cancelación solicitada', CANCELLING: 'Cancelados', CANCELLED: 'Cancelados', DELIVERED: 'Entregados', FULFILLED: 'Preparando', PARTIALLY_FULFILLED: 'Preparando', UNFULFILLED: 'Pendientes', SHIPPED: 'Enviados', PARTIALLY_SHIPPED: 'Enviados', PARTIALLY_DELIVERED: 'Enviados' };

export default function SellerDashboard() {
  const { me } = useAuth();
  const [days, setDays] = useState(30);
  const q = useQuery({ queryKey: ['seller-dashboard', days], queryFn: () => get(`/seller/dashboard?days=${days}`) });
  const store = useQuery({ queryKey: ['seller-store'], queryFn: () => get('/seller/store') });
  if (q.isLoading) return <PageLoader />;
  if (q.isError || !q.data) return <div className="card p-6"><ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>;
  const d = q.data;
  const mixMap = new Map<string, number>();
  for (const m of d.statusMix) mixMap.set(MIX[m.status] ?? t('Otros'), (mixMap.get(MIX[m.status] ?? t('Otros')) ?? 0) + m.count);
  const totalOrders = [...mixMap.values()].reduce((a, b) => a + b, 0);
  return (
    <>
      <PageHeader crumbs={[{ label: t('Mi tienda') }, { label: t('Dashboard') }]} title={t('Dashboard')} description={t('Bienvenido a {a}. Este es el resumen de tu tienda.', { a: store.data?.displayName ?? t('tu tienda') })}
        actionsClassName="w-full sm:w-auto sm:items-end sm:gap-4"
        actions={<>
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-full sm:w-44"><option value={7}>{t('Últimos 7 días')}</option><option value={30}>{t('Últimos 30 días')}</option><option value={90}>{t('Últimos 90 días')}</option></Select>
          <WithdrawalCard className="w-full sm:w-[366px]" />
        </>} />
      <SellerSetupGuide />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Ventas de mi tienda')} value={money(d.kpis.sales, d.currency)} icon={<CreditCard />} change={d.kpis.salesChange} hint={t('vs. período anterior')} />
        <StatCard label={t('Pedidos recibidos')} value={d.kpis.orders} icon={<ShoppingCart />} change={d.kpis.ordersChange} hint={t('vs. período anterior')} />
        <StatCard label={t('Productos publicados')} value={d.kpis.activeProducts} icon={<Box />} hint={t('en mi catálogo')} />
        <StatCard label={t('Pedidos por atender')} value={d.kpis.pendingOrders} icon={<Truck />} tone={d.kpis.pendingOrders ? 'amber' : 'brand'} hint={t('preparar o despachar')} />
      </div>
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card className="flex flex-col">
          <CardHeader title={t('Ventas de mi tienda')} subtitle={t('Comportamiento durante el período')} />
          {/* The chart takes the height «Mis pedidos» gives to the row. */}
          <div className="relative min-h-72 flex-1"><div className="absolute inset-4"><AreaTrend data={d.series} height="100%" /></div></div>
        </Card>
        <Card>
          <CardHeader title={t('Mis pedidos')} subtitle={t('Resumen de pedidos de la tienda')} />
          <div className="p-5">
            <Donut data={[...mixMap.entries()].map(([name, value]) => ({ name, value }))} total={totalOrders} label={t('pedidos')} />
            <p className="mt-5 border-t border-line pt-4 text-xs text-muted"><Truck className="mr-1 inline size-4" /> {t('Tienes')}{' '}<b className="text-ink">{d.kpis.pendingOrders} {t('pedidos')}</b> {t('que requieren preparación y seguimiento.')}</p>
          </div>
        </Card>
      </div>
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <StockWatch items={d.lowStock} skus={d.skus} />
        <RecentActivity latest={d.activity} />
      </div>
      <p className="mt-6 text-right text-xs text-muted">{t('Hola')}{' '}{me?.firstName ?? me?.displayName}{t(', los datos se actualizan en tiempo real.')}</p>
    </>
  );
}
