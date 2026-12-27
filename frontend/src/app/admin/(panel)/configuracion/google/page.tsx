'use client';
import { t } from '@/lib/i18n';
import { GoogleEditor } from '@/components/admin/google-editor';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Google() {
  const { s, set } = useSettingsForm();
  return <GoogleEditor value={s['google.integrations']} siteUrl={s['seo.defaults']?.canonicalUrl || s['marketplace.base_url']} defaultCountry={s['marketplace.default_country']} onChange={(v) => set('google.integrations', v)} />;
}

export default function GooglePage() {
  return <SettingsPage title={t('Google')}><Google /></SettingsPage>;
}
