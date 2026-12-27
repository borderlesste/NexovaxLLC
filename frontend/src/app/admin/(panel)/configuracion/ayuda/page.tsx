'use client';
import { t } from '@/lib/i18n';
import { HelpEditor } from '@/components/admin/help-editor';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Help() {
  const { s } = useSettingsForm();
  return <HelpEditor settings={s} />;
}

export default function HelpPage() {
  return <SettingsPage title={t('Ayuda y redes')} own><Help /></SettingsPage>;
}
