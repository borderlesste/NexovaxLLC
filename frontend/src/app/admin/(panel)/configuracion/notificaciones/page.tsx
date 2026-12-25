'use client';
import { Bell } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/misc';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Notifications() {
  const { s, set } = useSettingsForm();
  return (
    <Card>
      <CardHeader icon={<Bell />} title={t('Notificaciones')} subtitle={t('Canales de aviso a compradores y vendedores.')} />
      <div className="space-y-3 p-5 text-sm">
        <div className="flex items-center justify-between rounded-xl border border-line p-4"><span><b className="block">{t('Notificaciones por correo')}</b><span className="text-xs text-muted">{t('Pedidos, pagos, envíos, moderación, retiros y soporte, en el idioma de cada usuario.')}</span></span><Switch checked={!!s['features.email_notifications']} onCheckedChange={(v) => set('features.email_notifications', v)} /></div>
        <div className="rounded-xl bg-emerald-50 p-4 text-emerald-800">{t('Los correos se envían con Resend desde el dominio verificado del marketplace.')}</div>
        <div className="flex items-center justify-between rounded-xl border border-line p-4"><span><b className="block">{t('Mensajería en la plataforma')}</b><span className="text-xs text-muted">{t('Avisos de mensajes nuevos en el panel y la campana.')}</span></span><Badge tone="green">{t('Activo')}</Badge></div>
        <div className="rounded-xl border border-line p-4" data-bell-archive-days>
          <Field label={t('Días que una notificación leída sigue en la campana')} required
            hint={`${t('Pasado este plazo, la notificación leída sale de la campana y queda solo en el historial («Ver todas las notificaciones»). Las no leídas siempre se muestran.')} ${t('Entre {a} y {b}.', { a: 1, b: 365 })}`}>
            <Input inputMode="numeric" className="max-w-[140px]" value={String(s['security.controls']?.notificationBellArchiveDays ?? '')}
              onChange={(e) => set('security.controls', { ...(s['security.controls'] ?? {}), notificationBellArchiveDays: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
          </Field>
        </div>
      </div>
    </Card>
  );
}

export default function NotificationsPage() {
  return <SettingsPage title={t('Notificaciones')}><Notifications /></SettingsPage>;
}
