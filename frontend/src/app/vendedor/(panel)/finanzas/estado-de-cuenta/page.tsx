'use client';
import { t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { SellerStatement } from '@/components/finance/seller-statement';

/** The store's account statement: full history by period, CSV and printable/PDF monthly statement. */
export default function SellerStatementPage() {
  return (
    <>
      <div className="print:hidden">
        <PageHeader crumbs={[{ label: t('Mi tienda') }, { label: t('Finanzas'), href: '/vendedor/finanzas' }, { label: t('Estado de cuenta') }]} title={t('Estado de cuenta')}
          description={t('Todos los movimientos de tu saldo: ventas, comisiones, reembolsos, retiros y ajustes.')} />
      </div>
      <SellerStatement endpoint="/seller/finance/statement" backHref="/vendedor/finanzas" backLabel={t('Volver a finanzas')} />
    </>
  );
}
