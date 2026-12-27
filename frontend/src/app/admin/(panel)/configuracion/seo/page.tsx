'use client';
import { t } from '@/lib/i18n';
import { SeoEditor } from '@/components/admin/seo-editor';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Seo() {
  const { s, set } = useSettingsForm();
  return <SeoEditor value={s['seo.defaults']} onChange={(v) => set('seo.defaults', v)} marketplaceName={s['marketplace.name']} />;
}

export default function SeoPage() {
  return <SettingsPage title={t('SEO')}><Seo /></SettingsPage>;
}
