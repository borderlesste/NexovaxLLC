'use client';
import { t } from '@/lib/i18n';
import { HubAdminSection, hubsReady } from '@/components/hubs/hub-admin-section';
import { HubDeliverySettings } from '@/components/hubs/hub-delivery-settings';
import { HubMoneySettings } from '@/components/hubs/hub-money-settings';
import { HubSettings } from '@/components/hubs/hub-settings';

export default function HubSettingsPage() {
  return (
    <HubAdminSection title={t('Ajustes')}>
      {(d) => {
        const ready = hubsReady(d);
        return (
          <div className="space-y-5">
            <HubSettings overview={d} />
            {d.delivery && !ready.packages && <p className="rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hub-delivery-not-ready>{t('Para preparar la entrega de paquetes, ejecuta en Supabase la migración 20261224050000 y recarga esta página en un minuto.')}</p>}
            {ready.packages && d.delivery.money && (ready.money ? <HubMoneySettings overview={d} />
              : <p className="rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hub-money-not-ready>{t('Para preparar los pagos a los Hubs, ejecuta en Supabase la migración 20261224070000 y recarga esta página en un minuto.')}</p>)}
            {ready.packages && <HubDeliverySettings overview={d} />}
          </div>
        );
      }}
    </HubAdminSection>
  );
}
