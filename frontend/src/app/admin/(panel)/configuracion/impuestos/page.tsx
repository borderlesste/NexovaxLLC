'use client';
import { t } from '@/lib/i18n';
import { useQueryClient } from '@tanstack/react-query';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';
import { TaxRatesCard } from '@/components/admin/settings/tax-rates-card';

function Taxes() {
  const { d } = useSettingsForm();
  const qc = useQueryClient();
  return <TaxRatesCard rates={d.taxRates} onChanged={() => qc.invalidateQueries({ queryKey: ['admin-settings'] })} />;
}

export default function TaxesPage() {
  return <SettingsPage title={t('Impuestos')} own wide><Taxes /></SettingsPage>;
}
