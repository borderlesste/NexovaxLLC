'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Popover from '@radix-ui/react-popover';
import { Bell, CheckCheck, CreditCard, Headphones, MessageSquare, Package, RotateCcw, Settings, Shield, Store, X } from 'lucide-react';
import { get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { leaveSafely } from '@/lib/unsaved-changes';
import { cn, relative } from '@/lib/utils';

export const CATEGORY_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  ORDERS: Package, MESSAGES: MessageSquare, RETURNS: RotateCcw, PAYMENTS: CreditCard, SUPPORT: Headphones, STORE: Store, ACCOUNT: Shield,
};
export const CATEGORY_TONE: Record<string, string> = {
  ORDERS: 'bg-brand-50 text-brand-600', MESSAGES: 'bg-violet-50 text-violet-600', RETURNS: 'bg-amber-50 text-amber-600', PAYMENTS: 'bg-emerald-50 text-emerald-600',
  SUPPORT: 'bg-sky-50 text-sky-600', STORE: 'bg-orange-50 text-orange-600', ACCOUNT: 'bg-slate-100 text-slate-600',
};

export interface Notice { id: string; category: string; eventType: string; title: string; body?: string | null; url?: string | null; read: boolean; createdAt: string }

/**
 * Bell with the unread count (polls every 45 s). The panel shows unread notices first; when there are none it says
 * «Estás al día» and offers «Ver anteriores»: read notices not removed with ✕ and read less than
 * Admin → Configuración → Notificaciones days ago. The full history is in «Ver todas las notificaciones».
 */
export function NotificationBell({ className, allHref = '/cuenta/notificaciones' }: { className?: string; allHref?: string }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const count = useQuery({ queryKey: ['notifications-count'], queryFn: () => get<{ unread: number }>('/me/notifications/unread-count'), enabled: !!me, refetchInterval: 45_000 });
  const fresh = useQuery({ queryKey: ['notifications', 'bell', 'new'], queryFn: () => get<{ items: Notice[]; unread: number; hasMore: boolean }>('/me/notifications?view=new&limit=20'), enabled: !!me && open });
  const past = useQuery({ queryKey: ['notifications', 'bell', 'earlier'], queryFn: () => get<{ items: Notice[]; hasMore: boolean }>('/me/notifications?view=earlier&limit=15'), enabled: !!me && open && earlier });
  if (!me) return null;
  const unread = fresh.data?.unread ?? count.data?.unread ?? 0;
  const refresh = (r?: { unread: number }) => {
    if (r) qc.setQueryData(['notifications-count'], { unread: r.unread });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  const onOpenChange = (v: boolean) => {
    setOpen(v);
    if (!v) setEarlier(false);
  };
  const openNotice = async (n: Notice) => {
    onOpenChange(false);
    if (!n.read) refresh(await post('/me/notifications/read', { ids: [n.id] }).catch(() => undefined));
    const url = n.url;
    if (url) leaveSafely(() => router.push(url), url);
  };
  const hide = async (n: Notice) => refresh(await post(`/me/notifications/${n.id}/hide`).catch(() => undefined));
  const row = (n: Notice) => {
    const Icon = CATEGORY_ICON[n.category] ?? Bell;
    return (
      <li key={n.id} className={cn('group relative', !n.read && 'bg-brand-50/60')} data-notice data-read={n.read || undefined}>
        <button onClick={() => openNotice(n)} className="flex w-full gap-3 py-3 pl-4 pr-10 text-left hover:bg-surface/70">
          <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', CATEGORY_TONE[n.category], n.read && 'opacity-60')}><Icon className="size-4" /></span>
          <span className="min-w-0 flex-1">
            <span className={cn('block text-sm', !n.read ? 'font-bold text-ink' : 'font-medium text-muted')}>{n.title}</span>
            {n.body && <span className="line-clamp-2 block text-xs text-muted">{n.body}</span>}
            <span className="mt-0.5 block text-[11px] text-muted">{relative(n.createdAt)}</span>
          </span>
          {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-600" aria-label={t('No leída')} />}
        </button>
        <button onClick={() => hide(n)} className="absolute right-2 top-2.5 rounded-md p-1 text-muted opacity-70 hover:bg-white hover:text-ink hover:opacity-100 focus:opacity-100" title={t('Quitar de la campana')} aria-label={t('Quitar de la campana')} data-notice-hide>
          <X className="size-3.5" />
        </button>
      </li>
    );
  };
  const items = fresh.data?.items ?? [];
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger className={cn('relative rounded-lg p-2 hover:bg-brand-50', className)} aria-label={t('Notificaciones')} data-bell>
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent-500 px-1 text-[10px] font-bold text-white" data-bell-count>{unread > 99 ? '99+' : unread}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-50 w-[min(380px,calc(100vw-24px))] overflow-hidden rounded-xl border border-line bg-white shadow-xl" data-bell-panel>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-bold">{t('Notificaciones')}</p>
            <div className="flex items-center gap-1">
              {unread > 0 && (
                <button onClick={async () => refresh(await post('/me/notifications/read', { all: true }).catch(() => undefined))} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50" data-bell-read-all>
                  <CheckCheck className="size-3.5" /> {t('Marcar todo como leído')}
                </button>
              )}
              <Link href={`${allHref}?tab=preferencias`} onClick={() => onOpenChange(false)} className="rounded-md p-1.5 text-muted hover:bg-surface" aria-label={t('Preferencias de notificación')}><Settings className="size-4" /></Link>
            </div>
          </div>
          <div className="max-h-[440px] overflow-y-auto scrollbar-thin">
            {fresh.isLoading ? (
              <p className="p-6 text-center text-sm text-muted">{t('Cargando…')}</p>
            ) : items.length ? (
              <ul className="divide-y divide-line" data-bell-new>{items.map(row)}</ul>
            ) : (
              <div className="px-6 pb-4 pt-7 text-center" data-bell-caught-up>
                <span className="mx-auto mb-2 grid size-10 place-items-center rounded-full bg-emerald-50 text-emerald-600"><CheckCheck className="size-5" /></span>
                <p className="font-bold">{t('Estás al día')}</p>
                <p className="text-sm text-muted">{t('No tienes notificaciones nuevas.')}</p>
              </div>
            )}
            {!fresh.isLoading && !earlier && (
              <div className={cn('pb-3 text-center', items.length && 'border-t border-line pt-3')}>
                <button onClick={() => setEarlier(true)} className="rounded-md px-3 py-1.5 text-sm font-semibold text-brand-700 hover:bg-brand-50" data-bell-earlier-toggle>{t('Ver anteriores')}</button>
              </div>
            )}
            {earlier && (
              <div className="border-t border-line" data-bell-earlier>
                <p className="bg-surface px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-muted">{t('Anteriores')}</p>
                {past.isLoading ? (
                  <p className="p-4 text-center text-sm text-muted">{t('Cargando…')}</p>
                ) : past.data?.items.length ? (
                  <ul className="divide-y divide-line">{past.data.items.map(row)}</ul>
                ) : (
                  <p className="p-4 text-center text-sm text-muted">{t('No hay notificaciones anteriores.')}</p>
                )}
              </div>
            )}
          </div>
          <Link href={allHref} onClick={() => onOpenChange(false)} className="block border-t border-line py-2.5 text-center text-sm font-semibold text-brand-700 hover:bg-surface">{t('Ver todas las notificaciones')}</Link>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
