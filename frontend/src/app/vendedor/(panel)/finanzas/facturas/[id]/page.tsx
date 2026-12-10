'use client';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { CommissionInvoiceView } from '@/components/finance/commission-invoice';

export default function SellerCommissionInvoicePage() {
  const { id } = useParams<{ id: string }>();
  return <CommissionInvoiceView path={`/seller/commission-invoices/${id}`} backHref="/vendedor/finanzas/facturas" backLabel={t('Facturas de comisión')} />;
}
