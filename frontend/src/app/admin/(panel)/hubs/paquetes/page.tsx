'use client';
import { t } from '@/lib/i18n';
import { HubAdminSection } from '@/components/hubs/hub-admin-section';
import { HubPackages } from '@/components/hubs/hub-admin-lists';
import { Card } from '@/components/ui/card';

export default function HubPackagesPage() {
  return <HubAdminSection title={t('Paquetes')} needs="packages">{() => <Card><HubPackages /></Card>}</HubAdminSection>;
}
