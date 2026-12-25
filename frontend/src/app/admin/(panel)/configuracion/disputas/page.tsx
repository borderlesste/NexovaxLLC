'use client';
import { t } from '@/lib/i18n';
import { ChargebackPolicyCard } from '@/components/admin/chargeback-policy';
import { SettingsPage } from '@/components/admin/settings/settings-form';

function Disputes() {
  return <ChargebackPolicyCard />;
}

export default function DisputesPage() {
  return <SettingsPage title={t('Disputas')} own><Disputes /></SettingsPage>;
}
