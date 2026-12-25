'use client';
import { t } from '@/lib/i18n';
import { FxRatesEditor } from '@/components/admin/fx-rates-editor';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Currencies() {
  const { s, set } = useSettingsForm();
  return <FxRatesEditor value={s['fx.rates']} onChange={(v) => set('fx.rates', v)} />;
}

export default function CurrenciesPage() {
  return <SettingsPage title={t('Monedas')}><Currencies /></SettingsPage>;
}
