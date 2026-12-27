'use client';
import { t } from '@/lib/i18n';
import { HubAdminSection } from '@/components/hubs/hub-admin-section';
import { ApprovedHubs } from '@/components/hubs/hub-admin-lists';
import { Card } from '@/components/ui/card';

export default function ApprovedHubsPage() {
  return <HubAdminSection title={t('Hubs aprobados')}>{() => <Card><ApprovedHubs /></Card>}</HubAdminSection>;
}
