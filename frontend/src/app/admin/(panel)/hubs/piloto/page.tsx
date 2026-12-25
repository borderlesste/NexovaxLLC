'use client';
import { t } from '@/lib/i18n';
import { HubAdminSection } from '@/components/hubs/hub-admin-section';
import { HubPilot } from '@/components/hubs/hub-pilot';

export default function HubPilotPage() {
  return <HubAdminSection title={t('Piloto')} needs="pilot">{(d) => <HubPilot overview={d} />}</HubAdminSection>;
}
