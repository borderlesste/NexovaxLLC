'use client';
import { use } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { isStorePickup, OrderDetailView } from '@/components/orders/order-detail';
import { isHubOrder } from '@/components/hubs/hub-order-package';
import { OrderNumberCopy } from '@/components/orders/order-number-copy';
import { t } from '@/lib/i18n';

export default function SellerOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['seller-order', id], queryFn: () => get(`/seller/orders/${id}`) });
  if (q.isLoading) return <PageLoader />;
  if (q.isError) return <ErrorBox message="No encontramos este pedido." />;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Pedidos'), href: '/vendedor/pedidos' }, { label: q.data.number }]} title={t('Pedido {n}', { n: q.data.number })} description={sellerOrderHint(q.data)} actions={<OrderNumberCopy number={q.data.number} />} />
      <OrderDetailView order={q.data} role="seller" onChanged={() => { q.refetch(); qc.invalidateQueries({ queryKey: ['seller-order-counts'] }); }} />
    </>
  );
}

/** What the seller has to do with this order now, instead of the same sentence on every order. */
function sellerOrderHint(o: any) {
  const pickup = (o.sellerOrders ?? []).some(isStorePickup);
  if (o.lifecycleStatus === 'CANCELLED') return t('Este pedido está cancelado. Aquí tienes su detalle y su historial.');
  if (o.fulfillmentStatus === 'DELIVERED')
    return pickup ? t('El comprador ya retiró este pedido en la tienda. Aquí tienes su detalle y su historial.') : t('Este pedido ya fue entregado. Aquí tienes su detalle y su historial.');
  const viaHub = (o.sellerOrders ?? []).find(isHubOrder);
  if (viaHub)
    return !viaHub.hub || viaHub.hub.status === 'CREATED' ? t('Prepara el pedido, fotografía la caja con su código y envíala al Hub que eligió el comprador.') : t('Este pedido se entrega en un Hub. Abajo ves en qué punto está la caja.');
  if (pickup) return t('Prepara el pedido y confirma el retiro con el código que muestra el comprador.');
  return t('Prepara el pedido, registra el envío y actualiza el seguimiento.');
}
