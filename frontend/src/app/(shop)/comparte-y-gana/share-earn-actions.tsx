'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Handshake, Link2, LogIn, Store, UserPlus } from 'lucide-react';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { money } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const NEXT = encodeURIComponent('/comparte-y-gana');

/** What the visitor can do next: sign up (guest), see their earnings (signed in), or open a program (seller). */
export function ShareEarnActions() {
  const { session, me } = useAuth();
  const mine = useQuery({ queryKey: ['my-affiliates'], queryFn: () => get<any>('/me/affiliates'), enabled: !!session });
  if (!session)
    return (
      <div className="mt-5 flex flex-wrap gap-2.5" data-share-earn-guest>
        <Button asChild className="bg-pink-600 text-white hover:bg-pink-700"><Link href={`/auth/registrarse?next=${NEXT}`}><UserPlus /> {t('Crear cuenta gratis')}</Link></Button>
        <Button asChild variant="secondary"><Link href={`/auth/iniciar-sesion?next=${NEXT}`}><LogIn /> {t('Iniciar sesión')}</Link></Button>
      </div>
    );
  const b = mine.data?.balances;
  const ownsStore = !!me?.sellers?.some((s) => s.isOwner || s.areas?.includes('MARKETING'));
  return (
    <div className="mt-5 space-y-3" data-share-earn-user>
      {b && (
        <div className="grid max-w-xl grid-cols-3 gap-2 text-center" data-share-earn-balances>
          <div className="rounded-xl bg-white/80 p-3"><p className="text-xs text-muted">{t('Pendiente')}</p><p className="font-extrabold">{money(b.pending)}</p></div>
          <div className="rounded-xl bg-white/80 p-3"><p className="text-xs text-muted">{t('Disponible para cobrar')}</p><p className="font-extrabold text-brand-700">{money(b.available)}</p></div>
          <div className="rounded-xl bg-white/80 p-3"><p className="text-xs text-muted">{t('Cobrado')}</p><p className="font-extrabold text-emerald-700">{money(b.paid)}</p></div>
        </div>
      )}
      <div className="flex flex-wrap gap-2.5">
        <Button asChild className="bg-pink-600 text-white hover:bg-pink-700"><Link href="/cuenta/afiliados"><Handshake /> {t('Mis comisiones')}</Link></Button>
        <Button asChild variant="secondary"><Link href="/cuenta/enlaces"><Link2 /> {t('Mis enlaces compartidos')}</Link></Button>
      </div>
      {ownsStore && (
        <div className="max-w-xl rounded-xl border border-pink-200 bg-white/80 p-4 text-sm" data-share-earn-seller>
          <p className="font-semibold">{t('¿Quieres que otros vendan por ti?')}</p>
          <p className="mt-1 text-muted">{t('Activa el programa de afiliados en tu tienda: tú eliges el porcentaje, los días y los productos, y solo pagas cuando hay una venta.')}</p>
          <Button asChild size="sm" variant="soft" className="mt-2"><Link href="/vendedor/afiliados"><Store /> {t('Activar en mi tienda')}</Link></Button>
        </div>
      )}
    </div>
  );
}
