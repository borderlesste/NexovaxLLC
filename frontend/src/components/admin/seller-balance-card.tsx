'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, HandCoins, Minus, Plus, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDateTime, money, uid } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty } from '@/components/ui/misc';

type Kind = 'CREDIT' | 'DEBIT' | 'DEBT_PAYMENT';

const KIND_LABEL: Record<Kind, string> = { CREDIT: 'Abono', DEBIT: 'Cargo', DEBT_PAYMENT: 'Pago de deuda' };

/**
 * Store balance as finance sees it (pending, available, payout in progress, owed) and the manual
 * adjustments: credit, charge (beyond the available balance it becomes debt) and a debt the store paid
 * by transfer. Every adjustment is a posted ledger entry with reason, note for the store and admin.
 */
export function SellerBalanceCard({ sellerId, onChanged }: { sellerId: string; onChanged?: () => void }) {
  const q = useQuery({ queryKey: ['admin-seller-balance', sellerId], queryFn: () => get(`/admin/sellers/${sellerId}/balance`) });
  const [kind, setKind] = useState<Kind | null>(null);
  const [f, setF] = useState({ amount: '', reason: '', note: '', reference: '' });
  const [idem, setIdem] = useState(uid());
  const [busy, setBusy] = useState(false);
  if (queryFailed(q)) return <Card className="mt-5"><QueryError q={q} /></Card>;
  if (q.isLoading || !q.data) return null;
  const d = q.data;
  const cur = d.currency;
  const b = d.balances;
  const open = (k: Kind) => {
    setF({ amount: k === 'DEBT_PAYMENT' ? Number(b.receivable).toFixed(2) : '', reason: k === 'DEBT_PAYMENT' ? '' : d.rules.reasons[0] ?? '', note: '', reference: '' });
    setIdem(uid());
    setKind(k);
  };
  const amount = Number(f.amount);
  const fromAvailable = Math.min(amount || 0, Number(b.available));
  const becomesDebt = kind === 'DEBIT' ? Math.max(0, (amount || 0) - Number(b.available)) : 0;
  const invalid = !(amount > 0) || amount > d.rules.maxAdjustmentAmount || f.note.trim().length < 10
    || (kind === 'DEBT_PAYMENT' ? (f.reference.trim().length < 3 || amount > Number(b.receivable)) : !f.reason);
  const save = async () => {
    setBusy(true);
    try {
      await post(`/admin/sellers/${sellerId}/balance-adjustments`, { kind, amount, reason: kind === 'DEBT_PAYMENT' ? undefined : f.reason, note: f.note.trim(), reference: f.reference.trim() || undefined, idempotencyKey: idem });
      toast.success(t('Ajuste registrado en el libro mayor.'));
      setKind(null);
      q.refetch();
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mt-5" data-seller-balance>
      <CardHeader icon={<Wallet />} title={t('Saldo y ajustes')}
        subtitle={d.rules.autoRecoverDebt ? t('El saldo a deber se descuenta automáticamente del disponible de la tienda.') : t('La recuperación automática del saldo a deber está desactivada en Configuración.')}
        action={<span className="flex flex-wrap gap-1">
          <Button size="sm" variant="secondary" asChild><Link href={`/admin/vendedores/${sellerId}/estado-de-cuenta`}><FileText /> {t('Estado de cuenta')}</Link></Button>
          <Button size="sm" onClick={() => open('CREDIT')}><Plus /> {t('Abonar')}</Button>
          <Button size="sm" variant="danger" onClick={() => open('DEBIT')}><Minus /> {t('Cargar')}</Button>
          {Number(b.receivable) > 0 && <Button size="sm" variant="secondary" onClick={() => open('DEBT_PAYMENT')}><HandCoins /> {t('Registrar pago de deuda')}</Button>}
        </span>} />
      <div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-4">
        <div className="rounded-xl bg-surface p-4"><p className="text-xs font-semibold text-muted">{t('Pendiente')}</p><p className="mt-1 text-xl font-extrabold">{money(b.pending, cur)}</p></div>
        <div className="rounded-xl bg-emerald-50 p-4"><p className="text-xs font-semibold text-emerald-700">{t('Disponible')}</p><p className="mt-1 text-xl font-extrabold">{money(b.available, cur)}</p></div>
        <div className="rounded-xl bg-surface p-4"><p className="text-xs font-semibold text-muted">{t('En retiro')}</p><p className="mt-1 text-xl font-extrabold">{money(b.reserve, cur)}</p></div>
        <div className={`rounded-xl p-4 ${Number(b.receivable) > 0 ? 'bg-red-50' : 'bg-surface'}`}><p className={`text-xs font-semibold ${Number(b.receivable) > 0 ? 'text-red-700' : 'text-muted'}`}>{t('Saldo a deber')}</p><p className="mt-1 text-xl font-extrabold">{money(b.receivable, cur)}</p></div>
      </div>
      {d.adjustments.length ? (
        <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
          <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Fecha')}</th><th>{t('Tipo')}</th><th>{t('Motivo y detalle')}</th><th>{t('Registrado por')}</th><th className="pr-5 text-right">{t('Monto')}</th></tr></thead>
          <tbody className="divide-y divide-line">{d.adjustments.map((a: any) => (
            <tr key={a.id}><td className="px-5 py-3 text-muted">{fmtDateTime(a.postedAt)}</td>
              <td><Badge tone={a.kind === 'DEBIT' ? 'red' : a.kind === 'CREDIT' ? 'green' : 'violet'}>{t(KIND_LABEL[a.kind as Kind] ?? a.kind)}</Badge></td>
              <td className="max-w-[360px]"><p className="font-semibold">{a.reason}</p><p className="text-xs text-muted">{a.note}{a.reference ? ` · ${t('Ref.')} ${a.reference}` : ''}</p></td>
              <td className="text-muted">{a.recordedBy ?? '—'}</td>
              <td className={`pr-5 text-right font-semibold ${a.kind === 'DEBIT' ? 'text-red-600' : 'text-emerald-700'}`}>{a.kind === 'DEBIT' ? '- ' : '+ '}{money(a.amount, a.currency)}</td></tr>
          ))}</tbody></table></div>
      ) : <Empty title={t('Sin ajustes manuales')} />}
      <Dialog open={!!kind} onOpenChange={(o) => !o && setKind(null)}
        title={kind === 'CREDIT' ? t('Abonar al saldo de la tienda') : kind === 'DEBIT' ? t('Cargar al saldo de la tienda') : t('Registrar pago de saldo a deber')}
        description={kind === 'DEBT_PAYMENT' ? t('La tienda te transfirió lo que debía. Saldo a deber: {a}', { a: money(b.receivable, cur) }) : t('Disponible: {a} · Saldo a deber: {b}', { a: money(b.available, cur), b: money(b.receivable, cur) })}
        footer={<><Button variant="secondary" onClick={() => setKind(null)}>{t('Cancelar')}</Button><Button variant={kind === 'DEBIT' ? 'dangerSolid' : undefined} onClick={save} loading={busy} disabled={invalid}>{t('Registrar')}</Button></>}>
        <div className="grid gap-3">
          <Field label={`${t('Monto')} (${cur})`} required
            error={amount > d.rules.maxAdjustmentAmount ? t('El máximo por ajuste es {a}.', { a: money(d.rules.maxAdjustmentAmount, cur) }) : kind === 'DEBT_PAYMENT' && amount > Number(b.receivable) ? t('No puede superar el saldo a deber.') : undefined}>
            <Input rule="money" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} />
          </Field>
          {kind !== 'DEBT_PAYMENT' && (
            <Field label={t('Motivo')} required hint={t('Los motivos se editan en Configuración → Comisiones.')}>
              <Select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{d.rules.reasons.map((r: string) => <option key={r} value={r}>{r}</option>)}</Select>
            </Field>
          )}
          <Field label={t('Explicación para la tienda')} required hint={t('La tienda la verá en su estado de cuenta y en el aviso que recibe.')}>
            <Textarea rows={3} maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <Field label={kind === 'DEBT_PAYMENT' ? t('Referencia de la transferencia') : t('Referencia interna')} required={kind === 'DEBT_PAYMENT'}>
            <Input rule="reference" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder={t('Número de comprobante, pedido o reporte')} />
          </Field>
          {kind === 'DEBIT' && amount > 0 && (
            <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
              {becomesDebt > 0
                ? t('Se tomarán {a} del disponible y {b} quedarán como saldo a deber de la tienda.', { a: money(fromAvailable, cur), b: money(becomesDebt, cur) })
                : t('Se descontarán {a} del saldo disponible.', { a: money(amount, cur) })}
            </p>
          )}
          {kind === 'CREDIT' && d.rules.autoRecoverDebt && Number(b.receivable) > 0 && amount > 0 && (
            <p className="rounded-lg bg-surface p-3 text-xs text-muted">{t('Como la tienda tiene saldo a deber, el abono se aplicará primero a esa deuda.')}</p>
          )}
        </div>
      </Dialog>
    </Card>
  );
}
