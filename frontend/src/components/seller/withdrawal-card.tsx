'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { sellerWithdrawal, type PayoutStep } from '@/lib/seller-withdrawal';
import { cn, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const STEP: Record<PayoutStep, string> = { PENDING: 'Pendiente de aprobación', APPROVED: 'Aprobado, pendiente de pago', PROCESSING: 'Transferencia en proceso' };
const TONE = {
  IN_PROGRESS: { bar: 'bg-brand-600', text: 'text-brand-700' },
  READY: { bar: 'bg-emerald-600', text: 'text-emerald-700' },
  BELOW_MINIMUM: { bar: 'bg-amber-600', text: 'text-amber-700' },
};

/** «Dinero para retirar» on the seller dashboard: always the same size, with only the situation the store is in. */
export function WithdrawalCard({ className }: { className?: string }) {
  const { seller, sellerCan } = useAuth();
  const allowed = sellerCan('FINANCE');
  // Same query as Finanzas with its default period, so both pages share the answer.
  const q = useQuery({ queryKey: ['seller-finance', 30], queryFn: () => get('/seller/finance?days=30'), enabled: allowed });
  if (!allowed) return null;
  const box = cn('card border-brand-200 px-4 py-3', className);
  if (!q.data)
    return (
      <div className={cn(box, 'flex min-h-[104px] items-center justify-between gap-3')} data-withdrawal-card={q.isError ? 'ERROR' : 'LOADING'} aria-busy={!q.isError}>
        <p className="text-xs text-muted">{q.isError ? t('No pudimos cargar tu dinero para retirar.') : t('Dinero para retirar')}</p>
        {q.isError && <Button size="sm" variant="secondary" onClick={() => q.refetch()} loading={q.isFetching}>{t('Reintentar')}</Button>}
      </div>
    );
  const w = sellerWithdrawal(q.data);
  const cur = q.data.currency;
  const tone = TONE[w.state];
  const open = w.state === 'IN_PROGRESS';
  const status = open ? (w.step ? t(STEP[w.step]) : t('En distintas etapas'))
    : w.state === 'READY' ? t('Ya puedes solicitarlo')
    : w.missing > 0 ? t('Te faltan {a}', { a: money(w.missing, cur) })
    : t('Ahora no tienes saldo para retirar.');
  const side = open ? (w.openCount > 1 ? t('{a} retiros en curso', { a: w.openCount }) : t('Retiro en curso')) : w.minimum > 0 ? t('Mínimo: {a}', { a: money(w.minimum, cur) }) : null;
  const progress = open ? 100 : w.progress;
  return (
    <div className={cn(box, 'min-h-[104px]')} data-withdrawal-card={w.state}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted">{t('Dinero para retirar')}</p>
          <p className="truncate text-xl font-extrabold leading-7 tracking-tight text-ink">{money(open ? w.inProgress : w.withdrawable, cur)}</p>
        </div>
        {open ? <Button size="sm" variant="outline" asChild><Link href="/vendedor/finanzas">{t('Ver retiro')}</Link></Button>
          // Only the owner can ask for the money; the team sees the figures in Finanzas.
          : !seller?.isOwner ? <Button size="sm" variant="secondary" asChild><Link href="/vendedor/finanzas">{t('Ver finanzas')}</Link></Button>
          : w.canRequest ? <Button size="sm" asChild><Link href="/vendedor/finanzas?solicitar=1">{t('Solicitar retiro')}</Link></Button>
          : <Button size="sm" variant="secondary" disabled>{t('Solicitar retiro')}</Button>}
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" {...(w.state === 'BELOW_MINIMUM' ? { role: 'progressbar', 'aria-valuenow': progress, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': t('Progreso') } : { 'aria-hidden': true })}>
        <div className={cn('h-full rounded-full', tone.bar)} style={{ width: `${progress}%` }} />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3 text-xs">
        <p className={cn('flex min-w-0 items-center gap-1 font-semibold', tone.text)}>{w.state === 'READY' && <Check className="size-3.5 shrink-0" />}{status}</p>
        {side && <p className="shrink-0 text-muted">{side}</p>}
      </div>
    </div>
  );
}
