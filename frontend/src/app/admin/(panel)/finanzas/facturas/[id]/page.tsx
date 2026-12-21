'use client';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { CommissionInvoiceView } from '@/components/finance/commission-invoice';

export default function AdminCommissionInvoicePage() {
  const { id } = useParams<{ id: string }>();
  return <CommissionInvoiceView path={`/admin/commission-invoices/${id}`} backHref="/admin/finanzas/facturas" backLabel={t('Facturas de comisión')} sendPath={`/admin/commission-invoices/${id}/send`} />;
}
