import { SettingsFormProvider } from '@/components/admin/settings/settings-form';

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <SettingsFormProvider>{children}</SettingsFormProvider>;
}
