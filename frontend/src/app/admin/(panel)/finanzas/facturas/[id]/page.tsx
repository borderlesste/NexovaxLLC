'use client';
import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { useInvoiceListHref } from '@/components/admin/invoice-search';
import { CommissionInvoiceView } from '@/components/finance/commission-invoice';

function Invoice() {
  const { id } = useParams<{ id: string }>();
  const backHref = useInvoiceListHref('/admin/finanzas/facturas');
  return <CommissionInvoiceView path={`/admin/commission-invoices/${id}`} backHref={backHref} backLabel={t('Facturación')} sendPath={`/admin/commission-invoices/${id}/send`} />;
}

export default function AdminCommissionInvoicePage() {
  return <Suspense><Invoice /></Suspense>;
}
