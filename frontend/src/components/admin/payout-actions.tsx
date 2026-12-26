'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, Check, Info, Landmark, Lock, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, post } from '@/lib/api';
import { fmtDate, money } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/misc';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { PayoutDestination } from './payout-destination';

type Action = 'APPROVE' | 'START' | 'MARK_PAID' | 'NOT_PAID' | 'CANCEL';
const DONE: Record<Action, string> = {
  APPROVE: 'Retiro aprobado.',
  START: 'Pago iniciado. El retiro quedó bloqueado: ya puedes hacer la transferencia.',
  MARK_PAID: 'Retiro liquidado.',
  NOT_PAID: 'El dinero volvió al saldo de la tienda.',
  CANCEL: 'Retiro rechazado.',
};

/** «Ana inició este pago el 3 ene 2027.», for payouts another administrator may already be transferring. */
export const payoutStartedBy = (p: any) =>
  p.payment ? (p.payment.startedBy ? t('{a} inició este pago el {b}.', { a: p.payment.startedBy, b: fmtDate(p.payment.startedAt) }) : t('Este pago se inició el {b}.', { b: fmtDate(p.payment.startedAt) })) : '';

/** The payout being confirmed, so the admin sees exactly what the action applies to. */
function PayoutSummary({ p }: { p: any }) {
  const rows: [string, React.ReactNode][] = [
    [t('Tienda'), p.seller.name],
    [t('Monto'), <b key="a" className="text-ink">{money(p.amount, p.currency)}</b>],
    [t('Destino'), `${p.account.label ?? '—'}${p.account.last4 ? ` ****${p.account.last4}` : ''}`],
    [t('Solicitado'), fmtDate(p.requestedAt)],
    [t('Estado'), <StatusBadge key="s" status={p.status} />],
  ];
  return (
    <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg bg-surface p-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>
      ))}
    </dl>
  );
}

function Explain({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="mb-4">
      <p className="mb-2 text-sm font-bold">{title}</p>
      <ol className="space-y-1.5 text-sm text-ink">
        {items.map((s, i) => (
          <li key={i} className="flex gap-2"><span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-50 text-[11px] font-bold text-brand-700">{i + 1}</span><span>{s}</span></li>
        ))}
      </ol>
    </div>
  );
}

function Note({ tone, children }: { tone: 'info' | 'warn'; children: React.ReactNode }) {
  const warn = tone === 'warn';
  return (
    <p className={`mb-4 flex gap-2 rounded-lg p-3 text-sm ${warn ? 'bg-amber-50 text-amber-800' : 'bg-brand-50 text-brand-800'}`}>
      {warn ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Info className="mt-0.5 size-4 shrink-0" />}
      <span>{children}</span>
    </p>
  );
}

/**
 * Approve, start the payment, record the bank transfer or reject a seller payout. Every action opens a
 * confirmation window that says what it does to the money before anything is sent. The bank details appear only
 * after «Iniciar pago» and only to the administrator who pressed it, so the same payout isn't transferred twice.
 */
export function PayoutActions({ p, onDone }: { p: any; onDone: () => unknown }) {
  const [open, setOpen] = useState<Action | null>(null);
  const [ref, setRef] = useState('');
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const { me } = useAuth();
  const [busy, setBusy] = useState<Action | null>(null);
  const amount = money(p.amount, p.currency);
  const close = () => { setOpen(null); setRef(''); setReason(''); setChecked(false); };
  const run = async (action: Action, extra: Record<string, string | boolean> = {}) => {
    setBusy(action);
    try {
      await post(`/admin/payouts/${p.id}/action`, { action, ...extra });
      toast.success(t(DONE[action]));
      close();
      await onDone();
      // The payout is locked and is this administrator's to pay: go straight to the bank details.
      if (action === 'START') setOpen('MARK_PAID');
    } catch (e) {
      toast.error(errorMessage(e));
      // Someone else may have moved it on: show its real state instead of an outdated button.
      onDone();
    } finally { setBusy(null); }
  };
  if (!['APPROVAL_REQUIRED', 'REQUESTED', 'APPROVED', 'PROCESSING'].includes(p.status)) return null;
  // A payout in an open or sent batch is handled from Finanzas → Pagos por lote.
  if (p.batch) return <span className="flex justify-end"><Link className="font-mono text-xs text-brand-700 hover:underline" href={`/admin/finanzas/lotes/${p.batch.id}`}>{t('Lote {n}', { n: p.batch.number })}</Link></span>;
  const needsApproval = ['APPROVAL_REQUIRED', 'REQUESTED'].includes(p.status);
  const started = p.status === 'PROCESSING';
  const mine = started && !!p.payment?.startedById && p.payment.startedById === me?.id;
  const startedBy = payoutStartedBy(p);
  const description = `${p.seller.name} · ${amount}`;
  return (
    <span className="flex justify-end gap-1">
      {needsApproval && <Button size="sm" variant="soft" onClick={() => setOpen('APPROVE')}><Check /> {t('Aprobar')}</Button>}
      {p.status === 'APPROVED' && <Button size="sm" onClick={() => setOpen('START')}><Lock /> {t('Iniciar pago')}</Button>}
      {started && <Button size="sm" onClick={() => setOpen('MARK_PAID')}><Landmark /> {t('Liquidar')}</Button>}
      {started && <Button size="sm" variant="ghost" onClick={() => setOpen('NOT_PAID')}><Undo2 /> {t('No se pagó')}</Button>}
      {!started && <Button size="sm" variant="ghost" onClick={() => setOpen('CANCEL')} aria-label={t('Rechazar retiro')} title={t('Rechazar retiro')}><X /></Button>}

      <Dialog open={open === 'APPROVE'} onOpenChange={(o) => !o && close()} title={t('Aprobar retiro {n}', { n: p.number })} description={description}
        footer={<><Button variant="secondary" onClick={close}>{t('Cancelar')}</Button><Button onClick={() => run('APPROVE')} loading={busy === 'APPROVE'}><Check /> {t('Aprobar retiro')}</Button></>}>
        <PayoutSummary p={p} />
        <Explain title={t('Qué pasa al aprobar')} items={[
          t('Confirmas que la tienda puede cobrar este monto. El retiro pasa a «Aprobado».'),
          t('Todavía no se envía dinero. El monto ya está apartado del saldo de la tienda desde que lo solicitó.'),
          t('Después pulsa «Iniciar pago» para ver los datos del banco y hacer la transferencia, o inclúyelo en un pago por lote.'),
          t('Mientras no inicies el pago, todavía puedes rechazarlo.'),
        ]} />
        <Note tone="info">{t('Antes de aprobar, revisa que la cuenta de destino esté a nombre de la tienda o de su titular.')}</Note>
      </Dialog>

      <Dialog open={open === 'START'} onOpenChange={(o) => !o && close()} title={t('Iniciar el pago del retiro {n}', { n: p.number })} description={description}
        footer={<><Button variant="secondary" onClick={close}>{t('Volver')}</Button><Button onClick={() => run('START')} loading={busy === 'START'}><Lock /> {t('Iniciar pago')}</Button></>}>
        <PayoutSummary p={p} />
        <Explain title={t('Qué pasa al iniciar el pago')} items={[
          t('El retiro queda bloqueado: ni la tienda ni otro administrador puede cancelarlo, rechazarlo o iniciarlo otra vez.'),
          t('Entonces verás los datos del banco para hacer la transferencia de {amount}. Este botón no mueve dinero.', { amount }),
          t('Cuando la transferencia salga, escribe la referencia del banco y confirma el pago con «Liquidar».'),
          t('Si al final no la haces o el banco la devuelve, usa «No se pagó» y el dinero vuelve al saldo de la tienda.'),
        ]} />
        <Note tone="warn">{t('Inícialo solo si vas a hacer la transferencia ahora.')}</Note>
      </Dialog>

      <Dialog open={open === 'MARK_PAID'} onOpenChange={(o) => !o && close()} title={t('Liquidar retiro {n}', { n: p.number })} description={description} size="lg"
        footer={<><Button variant="secondary" onClick={close}>{t('Volver')}</Button><Button onClick={() => run('MARK_PAID', { reference: ref.trim() })} loading={busy === 'MARK_PAID'} disabled={!started || !ref.trim()}><Landmark /> {t('Confirmar pago')}</Button></>}>
        <PayoutSummary p={p} />
        {started && !mine && <Note tone="warn">{startedBy} {t('No hagas otra transferencia. Registra la referencia solo si esa persona ya envió el dinero.')}</Note>}
        <Explain title={t('Cómo liquidar')} items={[
          ...(mine ? [t('Envía {amount} a la cuenta de destino desde la banca de la empresa, una sola vez. Este botón no mueve dinero: solo registra la transferencia que ya hiciste.', { amount })] : []),
          t('Escribe abajo la referencia que dio el banco.'),
          t('Al confirmar, el retiro queda «Pagado», el monto sale del saldo de la tienda y se registra en la contabilidad. La tienda recibe un correo con la referencia.'),
        ]} />
        {mine && p.account.id && open === 'MARK_PAID' && <div className="mb-4"><p className="mb-1.5 text-sm font-bold">{t('Datos para la transferencia')}</p><PayoutDestination accountId={p.account.id} pay={{ amount: p.amount, currency: p.currency }} /></div>}
        <Note tone="warn">{t('No se puede deshacer. Confirma solo cuando la transferencia ya salió de la cuenta de la empresa.')}</Note>
        <Field label={t('Referencia bancaria')} required><Input rule="reference" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('Ej. TRF-2026-000123')} /></Field>
      </Dialog>

      <Dialog open={open === 'NOT_PAID'} onOpenChange={(o) => !o && close()} title={t('El retiro {n} no se pagó', { n: p.number })} description={description}
        footer={<><Button variant="secondary" onClick={close}>{t('Volver')}</Button><Button variant="dangerSolid" onClick={() => run('NOT_PAID', { reason: reason.trim(), confirmed: true })} loading={busy === 'NOT_PAID'} disabled={!checked || reason.trim().length < 5}><Undo2 /> {t('Devolver el dinero al saldo')}</Button></>}>
        <PayoutSummary p={p} />
        {!mine && <Note tone="warn">{startedBy} {t('Pregúntale antes de continuar.')}</Note>}
        <Explain title={t('Qué pasa al confirmar')} items={[
          t('El retiro se cierra sin pago y {amount} vuelve al saldo disponible de la tienda.', { amount }),
          t('La tienda recibe un correo con el motivo y puede solicitar el dinero otra vez.'),
        ]} />
        <Note tone="warn">{t('Si la transferencia sí salió, la tienda cobraría dos veces. Revisa el movimiento en el banco antes de confirmar.')}</Note>
        <label className="mb-4 flex cursor-pointer items-start gap-2 text-sm font-semibold">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{t('Revisé la cuenta de la empresa: la transferencia no salió o el banco devolvió el dinero.')}</span>
        </label>
        <Field label={t('Motivo (lo verá la tienda)')} required>
          <Textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Ej. El banco devolvió la transferencia porque el número de cuenta no es correcto.')} />
        </Field>
      </Dialog>

      <Dialog open={open === 'CANCEL'} onOpenChange={(o) => !o && close()} title={t('Rechazar retiro {n}', { n: p.number })} description={description}
        footer={<><Button variant="secondary" onClick={close}>{t('Volver')}</Button><Button variant="dangerSolid" onClick={() => run('CANCEL', { reason: reason.trim() })} loading={busy === 'CANCEL'} disabled={reason.trim().length < 5}><X /> {t('Rechazar retiro')}</Button></>}>
        <PayoutSummary p={p} />
        <Explain title={t('Qué pasa al rechazar')} items={[
          t('El retiro se cancela y no se envía dinero.'),
          t('{amount} vuelve al saldo disponible de la tienda, que puede solicitarlo de nuevo cuando quiera.', { amount }),
          t('La tienda recibe un correo con el motivo que escribas.'),
        ]} />
        <Field label={t('Motivo (lo verá la tienda)')} required>
          <Textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Ej. La cuenta de destino no está a nombre del titular de la tienda.')} />
        </Field>
      </Dialog>
    </span>
  );
}
