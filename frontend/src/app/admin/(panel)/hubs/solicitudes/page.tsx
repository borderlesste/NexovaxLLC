'use client';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { t } from '@/lib/i18n';
import { HubApplications } from '@/components/hubs/hub-admin-lists';
import { HubAdminSection } from '@/components/hubs/hub-admin-section';
import { Card } from '@/components/ui/card';

export default function HubApplicationsPage() {
  return (
    <HubAdminSection title={t('Solicitudes')}>
      {(d) => (
        <>
          {!d.program.applicationCountries.length && (
            <Link href="/admin/hubs/ajustes" className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-line bg-white p-4 text-sm text-muted hover:text-ink" data-hubs-closed>{t('Las solicitudes están cerradas: nadie puede enviarlas hasta que marques un país en Ajustes.')} <ChevronRight className="size-4 shrink-0" /></Link>
          )}
          <Card><HubApplications /></Card>
        </>
      )}
    </HubAdminSection>
  );
}
