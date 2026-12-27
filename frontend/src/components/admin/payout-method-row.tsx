'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Check, Eye, ShieldCheck, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, post } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PayoutDestination, PAYOUT_METHOD_NAMES } from '@/components/admin/payout-destination';
import { ReasonDialog } from '@/components/admin/reason-dialog';

export interface PayoutMethod {
  id: string;
  label: string;
  last4: string | null;
  methodCode: string;
  verificationStatus: string;
  holder?: string | null;
  currency?: string | null;
  createdAt?: string;
  /** Only in the queue of every store. */
  store?: { id: string; name: string };
  countryCode?: string | null;
  reviewedAt?: string | null;
  reviewer?: string | null;
  reason?: string | null;
}

/** A store's payout method with its review: see the full details, verify or reject. Used in the store's page and in Métodos de cobro. */
export function PayoutMethodRow({ method: a, onDone }: { method: PayoutMethod; onDone: () => void }) {
  const { isAdmin } = useAuth();
  const [shown, setShown] = useState(false);
  const [approve, setApprove] = useState<boolean | null>(null);
  const kind = t(PAYOUT_METHOD_NAMES[a.methodCode] ?? a.methodCode);
  const account = [a.label, a.last4 && `**** ${a.last4}`].filter(Boolean).join(' ');
  const verify = async (ok: boolean, why: string) => {
    try {
      await post(`/admin/payout-accounts/${a.id}/verify`, { approve: ok, reason: why || undefined });
      toast.success(ok ? t('Método verificado.') : t('Método rechazado.'));
      onDone();
      return true;
    } catch (e) { toast.error(errorMessage(e)); return false; }
  };
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm" data-payout-method={a.id}>
      <div className="min-w-0 flex-1 basis-60">
        {a.store && <Link href={`/admin/vendedores/${a.store.id}`} className="block font-semibold text-brand-700 hover:underline">{a.store.name}</Link>}
        <p className="break-words"><b>{a.label}</b> {a.last4 && <span className="text-muted">**** {a.last4}</span>}</p>
        <p className="break-words text-xs text-muted">{[a.holder, kind, a.currency, a.store && a.countryCode ? countryName(a.countryCode) : null].filter(Boolean).join(' · ')}</p>
        {a.store && a.createdAt && <p className="text-xs text-muted">{t('Agregado el {d}', { d: fmtDateTime(a.createdAt) })}</p>}
        {a.reviewedAt && <p className="text-xs text-muted">{a.verificationStatus === 'FAILED' ? t('Rechazado el {d}', { d: fmtDateTime(a.reviewedAt) }) : t('Verificado el {d}', { d: fmtDateTime(a.reviewedAt) })}{a.reviewer ? ` · ${a.reviewer}` : ''}</p>}
        {a.reason && <p className="break-words text-xs text-red-600">{t('Motivo: {a}', { a: a.reason })}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {isAdmin && <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}><Eye /> {shown ? t('Ocultar datos') : t('Ver datos')}</Button>}
        {a.verificationStatus === 'VERIFIED' ? <Badge tone="green"><ShieldCheck className="size-3" /> {t('Verificado')}</Badge>
          : a.verificationStatus === 'FAILED' ? <Badge tone="red">{t('Rechazado')}</Badge>
          : isAdmin ? <>
            <Button size="sm" onClick={() => setApprove(true)}><Check /> {t('Verificar')}</Button>
            <Button size="sm" variant="danger" onClick={() => setApprove(false)}><X /> {t('Rechazar')}</Button>
          </> : <Badge tone="amber">{t('Pendiente')}</Badge>}
      </div>
      {shown && <div className="w-full"><PayoutDestination accountId={a.id} /></div>}
      {approve !== null && (
        <ReasonDialog title={approve ? t('Verificar método de cobro') : t('Rechazar método de cobro')} description={[a.store?.name, account].filter(Boolean).join(' · ')}
          confirmLabel={approve ? t('Verificar') : t('Rechazar')} reason={approve ? 'none' : 'required'} danger={!approve}
          onClose={() => setApprove(null)} onConfirm={(why) => verify(approve, why)}>
          <p className="mb-3 text-sm text-muted">{approve ? t('La tienda podrá pedir retiros a esta cuenta. Comprueba antes el titular y los datos.') : t('La tienda verá el motivo y tendrá que agregar el método de nuevo.')}</p>
        </ReasonDialog>
      )}
    </li>
  );
}
