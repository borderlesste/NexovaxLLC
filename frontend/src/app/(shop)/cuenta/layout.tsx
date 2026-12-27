'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Bell, CalendarDays, CreditCard, Heart, MapPin, MessageSquare, Package, RotateCcw, Shield, Store, User, Users, LayoutDashboard, Handshake, Share2, BookOpen, Warehouse } from 'lucide-react';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { PageLoader } from '@/components/ui/misc';
import { t } from '@/lib/i18n';

const LINKS = [
  ['/cuenta/perfil', 'Mi perfil', User],
  ['/cuenta/pedidos', 'Mis pedidos', Package],
  ['/cuenta/reservas', 'Mis reservas', CalendarDays],
  ['/cuenta/devoluciones', 'Devoluciones', RotateCcw],
  ['/cuenta/enlaces', 'Enlaces compartidos', Share2],
  ['/cuenta/afiliados', 'Afiliados', Handshake],
  ['/cuenta/notificaciones', 'Notificaciones', Bell],
  ['/cuenta/favoritos', 'Mis favoritos', Heart],
  ['/cuenta/tiendas', 'Mis tiendas', Users],
  ['/cuenta/mensajes', 'Mensajes', MessageSquare],
  ['/cuenta/direcciones', 'Direcciones', MapPin],
  ['/cuenta/tarjetas', 'Mis tarjetas', CreditCard],
  ['/cuenta/reportes', 'Mis reportes', AlertCircle],
  ['/cuenta/seguridad', 'Seguridad', Shield],
] as const;

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  const { session, loading, seller, isStaff } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (!loading && !session) router.replace(`/auth/iniciar-sesion?next=${encodeURIComponent(pathname)}`);
  }, [loading, session, router, pathname]);
  // The Hub entry only exists for whoever can apply or already has an application or a Hub.
  const hub = useQuery({ queryKey: ['my-hub'], queryFn: () => get('/me/hub'), enabled: !!session, retry: false, staleTime: 300_000 }).data;
  if (loading || !session) return <PageLoader />;
  return (
    <div className="mx-auto grid max-w-[1400px] grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:px-8">
      <aside className="h-fit lg:sticky lg:top-24">
        <p className="mb-2 px-3 text-sm font-bold text-muted">{t('Mi cuenta')}</p>
        <nav className="flex gap-1 overflow-x-auto lg:flex-col">
          {[...LINKS, ...(hub?.open || hub?.application || hub?.hub ? ([['/cuenta/hub', 'Punto Hub', Warehouse]] as const) : []), ...(isStaff ? ([['/cuenta/guia', 'Guía del equipo', BookOpen]] as const) : [])].map(([href, label, Icon]) => (
            <Link key={href} href={href} className={cn('flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold', pathname.startsWith(href) ? 'bg-brand-50 text-brand-700' : 'text-ink hover:bg-white')}>
              <Icon className="size-[18px]" /> {t(label)}
            </Link>
          ))}
        </nav>
        <div className="mt-4 hidden space-y-2 lg:block">
          <Link href={seller ? '/vendedor/dashboard' : '/vendedor/registro'} className="flex items-center gap-3 rounded-xl bg-brand-50 px-4 py-3 text-sm font-bold text-brand-700"><Store className="size-5" /> {seller ? t('Panel de vendedor') : t('Vender en NEXOVAX')}</Link>
          {isStaff && <Link href="/admin/dashboard" className="flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 text-sm font-bold"><LayoutDashboard className="size-5 text-brand-600" /> {t('Administración')}</Link>}
        </div>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
