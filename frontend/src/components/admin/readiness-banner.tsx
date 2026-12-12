'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';

/** Red banner for admins when the production check finds something that blocks real operations. */
export function ReadinessBanner() {
  const q = useQuery({ queryKey: ['admin-readiness'], queryFn: () => get('/admin/readiness'), retry: false, staleTime: 5 * 60_000 });
  const r = q.data;
  if (!r || r.ok) return null;
  return (
    <Link href="/admin/configuracion/verificacion" className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 hover:bg-red-100">
      <ShieldAlert className="mt-0.5 size-5 shrink-0" />
      <span><b>{t('Verificación de producción: {n} problema(s) que bloquean operaciones.', { n: r.errors })}</b>
        <span className="block">{t('Falta algo que el marketplace necesita para operar con dinero real. Ver el detalle.')}</span></span>
    </Link>
  );
}
