'use client';
import { Users } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { ROLE_NAMES, ROLE_SCOPE } from '@/lib/permissions';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Roles() {
  const { d } = useSettingsForm();
  return (
    <Card>
      <CardHeader icon={<Users />} title={t('Roles y permisos')} subtitle={t('Roles del sistema y permisos asignados (RBAC).')} />
      <table className="w-full text-sm"><thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Rol')}</th><th>{t('Descripción')}</th><th>{t('Usuarios')}</th><th>{t('Permisos')}</th></tr></thead>
        <tbody className="divide-y divide-line">{d.roles.map((r: any) => <tr key={r.code}><td className="px-5 py-3 font-bold">{t(r.name)}<span className="block text-xs font-normal text-muted">{r.code}</span></td><td className="text-muted">{t(r.description ?? '')}</td><td>{r.users}</td><td>{r.permissions}</td></tr>)}</tbody></table>
      <p className="p-5 text-xs text-muted">{t('Asigna o revoca roles a cada persona desde la sección Usuarios.')}</p>
      <div className="grid grid-cols-1 gap-4 border-t border-line p-5 lg:grid-cols-2" data-role-scope>
        {(['SUPPORT', 'MODERATOR'] as const).map((r) => (
          <div key={r} className="rounded-xl border border-line p-4">
            <p className="font-bold">{t(ROLE_NAMES[r])}</p>
            <p className="mt-3 text-xs font-bold uppercase text-emerald-700">{t('Puede')}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{ROLE_SCOPE[r]!.can.map((x) => <li key={x}>{t(x)}</li>)}</ul>
            <p className="mt-3 text-xs font-bold uppercase text-red-700">{t('No puede')}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">{ROLE_SCOPE[r]!.cannot.map((x) => <li key={x}>{t(x)}</li>)}</ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

export default function RolesPage() {
  return <SettingsPage title={t('Roles y permisos')} own><Roles /></SettingsPage>;
}
