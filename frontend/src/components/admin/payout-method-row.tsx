'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Check, Eye, ShieldCheck, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, post } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { rejectionCauses, type RejectionText } from '@/lib/payout-rejection';
import { fmtDateTime } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PayoutDestination, PAYOUT_METHOD_NAMES } from '@/components/admin/payout-destination';
import { PayoutRejectDialog } from '@/components/admin/payout-reject-dialog';
import { ReasonDialog } from '@/components/admin/reason-dialog';

type NameResult = 'match' | 'partial' | 'none';
interface NameCheck {
  source: 'OWNER' | 'LEGAL' | 'TAX_FORM';
  name: string | null;
  result: NameResult | null;
  form?: string | null;
  unreviewed?: boolean;
}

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
  /** Why it was rejected: the causes chosen, or the text typed before there was a list. */
  reasons?: RejectionText[] | null;
  reason?: string | null;
  /** The holder compared with the names the store gave; missing when they could not be read. */
  names?: NameCheck[] | null;
}

const RESULT: Record<NameResult, ['green' | 'amber' | 'red', string]> = { match: ['green', 'Coincide'], partial: ['amber', 'Coincide en parte'], none: ['red', 'No coincide'] };
const FORMS: Record<string, string> = { W9: 'W-9', W8BEN: 'W-8BEN', W8BENE: 'W-8BEN-E' };
const sourceLabel = (n: NameCheck) => (n.source === 'OWNER' ? t('Propietario') : n.source === 'LEGAL' ? t('Razón social') : n.form ? t('Formulario {f}', { f: FORMS[n.form] ?? n.form }) : t('Formulario W-9 o W-8'));

/** The holder next to each name of the store, so that whoever verifies does not have to look for them. */
function HolderNames({ holder, names }: { holder?: string | null; names: NameCheck[] }) {
  return (
    <dl className="grid w-full gap-2 rounded-lg bg-surface p-3 text-xs sm:grid-cols-2 xl:grid-cols-4" data-holder-names>
      <div className="min-w-0"><dt className="text-muted">{t('Titular')}</dt><dd className="break-words text-sm font-semibold">{holder || t('Sin datos')}</dd></div>
      {names.map((n) => (
        <div key={n.source} className="min-w-0" data-name-source={n.source}>
          <dt className="text-muted">{sourceLabel(n)}{n.name && n.unreviewed ? ` · ${t('sin revisar')}` : ''}</dt>
          <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {n.name ? <span className="min-w-0 break-words text-sm font-semibold">{n.name}</span> : <span className="text-sm text-muted">{t('Sin datos')}</span>}
            {n.result && <Badge tone={RESULT[n.result][0]}>{t(RESULT[n.result][1])}</Badge>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A store's payout method with its review: see the full details, verify or reject. Used in the store's page and in Métodos de cobro. */
export function PayoutMethodRow({ method: a, onDone }: { method: PayoutMethod; onDone: () => void }) {
  const { isAdmin } = useAuth();
  const [shown, setShown] = useState(false);
  const [ask, setAsk] = useState<'verify' | 'reject' | null>(null);
  const kind = t(PAYOUT_METHOD_NAMES[a.methodCode] ?? a.methodCode);
  const account = [a.label, a.last4 && `**** ${a.last4}`].filter(Boolean).join(' ');
  const compared = a.names?.filter((n) => n.result) ?? [];
  const noMatch = compared.length > 0 && compared.every((n) => n.result === 'none');
  const about = [a.store?.name, account].filter(Boolean).join(' · ');
  const causes = a.verificationStatus === 'FAILED' ? rejectionCauses(a) : [];
  const review = async (ok: boolean, reasonIds?: string[]) => {
    try {
      await post(`/admin/payout-accounts/${a.id}/verify`, { approve: ok, reasonIds });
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
        {causes.map((c) => <p key={c} className="break-words text-xs text-red-600">{t('Motivo: {a}', { a: c })}</p>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {isAdmin && <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}><Eye /> {shown ? t('Ocultar datos') : t('Ver datos')}</Button>}
        {a.verificationStatus === 'VERIFIED' ? <Badge tone="green"><ShieldCheck className="size-3" /> {t('Verificado')}</Badge>
          : a.verificationStatus === 'FAILED' ? <Badge tone="red">{t('Rechazado')}</Badge>
          : isAdmin ? <>
            <Button size="sm" onClick={() => setAsk('verify')}><Check /> {t('Verificar')}</Button>
            <Button size="sm" variant="danger" onClick={() => setAsk('reject')}><X /> {t('Rechazar')}</Button>
          </> : <Badge tone="amber">{t('Pendiente')}</Badge>}
      </div>
      {a.names && (shown || a.verificationStatus === 'PENDING') && <HolderNames holder={a.holder} names={a.names} />}
      {shown && <div className="w-full"><PayoutDestination accountId={a.id} /></div>}
      {ask === 'verify' && (
        <ReasonDialog title={t('Verificar método de cobro')} description={about} confirmLabel={t('Verificar')} reason="none" danger={false} onClose={() => setAsk(null)} onConfirm={() => review(true)}>
          <p className="mb-3 text-sm text-muted">{t('La tienda podrá pedir retiros a esta cuenta. Comprueba antes el titular y los datos.')}</p>
          {noMatch && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="alert">{t('El titular «{a}» no coincide con ningún nombre que dio la tienda. Verifícalo solo si comprobaste que la cuenta es suya.', { a: a.holder ?? '' })}</p>}
        </ReasonDialog>
      )}
      {ask === 'reject' && <PayoutRejectDialog description={about} methodCode={a.methodCode} onClose={() => setAsk(null)} onConfirm={(ids) => review(false, ids)} />}
    </li>
  );
}
