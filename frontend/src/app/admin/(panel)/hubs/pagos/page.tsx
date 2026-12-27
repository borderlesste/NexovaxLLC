'use client';
import { t } from '@/lib/i18n';
import { HubAdminSection } from '@/components/hubs/hub-admin-section';
import { HubPayments } from '@/components/hubs/hub-money-admin';
import { Card } from '@/components/ui/card';

export default function HubPaymentsPage() {
  return <HubAdminSection title={t('Pagos')} needs="money">{() => <Card><HubPayments /></Card>}</HubAdminSection>;
}
