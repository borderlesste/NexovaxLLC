'use client';
import { use } from 'react';
import { t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { SellerStatement } from '@/components/finance/seller-statement';

/** A store's account statement as the store sees it (admins only). */
export default function AdminSellerStatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <>
      <div className="print:hidden">
        <PageHeader crumbs={[{ label: t('Vendedores'), href: '/admin/vendedores' }, { label: t('Tienda'), href: `/admin/vendedores/${id}` }, { label: t('Estado de cuenta') }]} title={t('Estado de cuenta de la tienda')} />
      </div>
      <SellerStatement endpoint={`/admin/sellers/${id}/statement`} backHref={`/admin/vendedores/${id}`} backLabel={t('Volver a la tienda')} />
    </>
  );
}
