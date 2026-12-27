'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { reasonsFor, rejectionText, type RejectionReason } from '@/lib/payout-rejection';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Dialog, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

/** Rejects a payout method with one or more causes of the list, so that the store knows exactly what to correct. Mount it only while it is needed. */
export function PayoutRejectDialog({ description, methodCode, onClose, onConfirm }: {
  description?: string;
  methodCode: string;
  onClose: () => void;
  /** Resolves to true when it was rejected (the dialog then closes); the caller shows any error. */
  onConfirm: (reasonIds: string[]) => Promise<boolean>;
}) {
  const q = useQuery({ queryKey: ['payout-rejection-reasons'], queryFn: () => get<{ reasons: RejectionReason[] }>('/admin/payout-accounts/rejection-reasons'), staleTime: 0 });
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const reasons = reasonsFor(q.data?.reasons ?? [], methodCode);
  const chosen = reasons.filter((r) => ids.includes(r.id)).map((r) => r.id);
  const confirm = async () => {
    setBusy(true);
    try {
      if (await onConfirm(chosen)) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={t('Rechazar método de cobro')} description={description}
      footer={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{t('Cancelar')}</Button>
        <Button variant="dangerSolid" loading={busy} disabled={!chosen.length} onClick={confirm} data-reason-confirm>{t('Rechazar')}</Button>
      </>}>
      {queryFailed(q) ? <QueryError q={q} className="" /> : !q.data ? <PageLoader /> : (
        <fieldset disabled={busy}>
          <legend className="text-sm font-semibold">{t('¿Qué debe corregir la tienda?')}</legend>
          <p className="mb-3 mt-1 text-sm text-muted">{t('Marca uno o varios motivos. La tienda los verá en su idioma y tendrá que agregar el método de nuevo.')}</p>
          <div className="grid gap-2" data-reject-reasons>
            {reasons.map((r) => (
              <Checkbox key={r.id} checked={ids.includes(r.id)} onChange={(on) => setIds((cur) => (on ? [...cur, r.id] : cur.filter((x) => x !== r.id)))} label={rejectionText(r)}
                className={cn('flex items-start rounded-lg border p-3 [&>input]:mt-0.5', ids.includes(r.id) ? 'border-brand-400 bg-brand-50' : 'border-line')} />
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">{t('Los motivos se editan en Configuración → Comisiones.')}</p>
        </fieldset>
      )}
    </Dialog>
  );
}
