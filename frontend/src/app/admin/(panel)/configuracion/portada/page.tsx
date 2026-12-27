'use client';
import { t } from '@/lib/i18n';
import { HomeLayoutEditor } from '@/components/admin/home-layout-editor';
import { FlashDealsAdmin } from '@/components/admin/flash-deals-admin';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Home() {
  const { s, d, set } = useSettingsForm();
  return <><HomeLayoutEditor value={s['home.layout']} defaults={d.homeLayoutDefaults} onChange={(v) => set('home.layout', v)} /><FlashDealsAdmin /></>;
}

export default function HomePage() {
  return <SettingsPage title={t('Portada')}><Home /></SettingsPage>;
}
