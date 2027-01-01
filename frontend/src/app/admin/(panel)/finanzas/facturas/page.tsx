'use client';
import { Suspense } from 'react';
import { t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/misc';
import { CommissionInvoicesTab } from '@/components/admin/commission-invoices-tab';
import { useInvoiceSearch, type InvoiceTab } from '@/components/admin/invoice-search';
import { OrderInvoicesTab } from '@/components/admin/order-invoices-tab';

/**
 * Admin → Finanzas → Facturación: the single place to find an invoice. «Comisiones» has the monthly ones each store
 * receives (issue, send, void); «Pedidos» the detail of each paid sale.
 */
function Billing() {
  const search = useInvoiceSearch();
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Facturación') }]} title={t('Facturación')}
        description={t('Todas las facturas en un solo lugar: búscalas por tienda, número o fecha. Aquí no se cobra ni se paga nada.')} />
      <Tabs value={search.filters.tab} onValueChange={(tab) => search.set({ tab: tab as InvoiceTab })}>
        <TabsList><TabsTrigger value="comisiones">{t('Comisiones')}</TabsTrigger><TabsTrigger value="pedidos">{t('Pedidos')}</TabsTrigger></TabsList>
        <TabsContent value="comisiones" className="mt-5"><CommissionInvoicesTab search={search} /></TabsContent>
        <TabsContent value="pedidos" className="mt-5"><OrderInvoicesTab search={search} /></TabsContent>
      </Tabs>
    </>
  );
}

export default function AdminBillingPage() {
  return <Suspense><Billing /></Suspense>;
}
