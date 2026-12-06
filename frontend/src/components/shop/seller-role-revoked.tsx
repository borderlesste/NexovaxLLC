'use client';
import Link from 'next/link';
import { Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/misc';
import { t } from '@/lib/i18n';

/** Shown when the account's «Vendedor» role was turned off in Admin → Usuarios (the API refuses its store). */
export function SellerRoleRevoked() {
  return (
    <div className="mx-auto max-w-lg px-4 py-20">
      <Empty
        icon={<Store />}
        title={t('Tu permiso de vendedor está desactivado')}
        description={t('El equipo del marketplace desactivó el acceso de vendedor de esta cuenta. Si crees que es un error, contacta a soporte.')}
        action={<Button asChild><Link href="/ayuda">{t('Contactar a soporte')}</Link></Button>}
      />
    </div>
  );
}
