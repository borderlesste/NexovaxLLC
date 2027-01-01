'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Coins, Eye, HandCoins, Receipt, RotateCcw, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { GourdesToSend, MoncashRefundNote } from '@/lib/moncash';
import { fmtDate, money } from '@/lib/utils';
import { hubClaimLabel, hubEarningState, hubLiableLabel, hubStatus, type HubBalance } from '@/lib/hubs';
import { payoutDestination, payoutMethodLabel, type PayoutProfile } from '@/lib/payout-profile';
import { HubEarnings, HubMovements } from '@/components/hubs/hub-money';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Checkbox, Dialog, Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

type Payable = HubBalance & { hubId: string; name: string; payoutProfile: PayoutProfile | null };
const LISTS = ['admin-hub-money', 'admin-hub-application', 'admin-paid-history', 'admin-bank-references'];

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div><dt className="text-muted">{label}</dt><dd className="break-words font-semibold">{children}</dd></div>
);

/** The money is sent outside the platform; here its reference is recorded. The full account is shown on request and each look is recorded. */
function PayDialog({ hub, onClose }: { hub: Payable; onClose: () => void }) {
  const qc = useQueryClient();
  const [reference, setReference] = useState('');
  const [account, setAccount] = useState<PayoutProfile | null>(null);
  const [busy, setBusy] = useState<'account' | 'pay' | null>(null);
  const show = async () => {
    setBusy('account');
    try { setAccount(await post(`/admin/hub-money/hubs/${hub.hubId}/account`, {})); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const pay = async () => {
    setBusy('pay');
    try {
      qc.setQueryData(['admin-hub-money', hub.hubId], await post(`/admin/hub-money/hubs/${hub.hubId}/action`, { action: 'PAY', amount: Number(hub.payable), reference: reference.trim() }));
      toast.success(t('Pago registrado: {a}.', { a: money(hub.payable, hub.currency) }));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
      for (const k of LISTS) void qc.invalidateQueries({ queryKey: [k] });
    }
  };
  const b = account?.bank;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Pagar a {n}', { n: hub.name })} description={t('Envía {a} a: ', { a: money(hub.payable, hub.currency) })}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button loading={busy === 'pay'} disabled={reference.trim().length < 3} onClick={pay} data-hub-pay-confirm>{t('Confirmar pago')}</Button></>}>
      <div className="space-y-4 text-sm">
        <div className="rounded-lg bg-surface p-3" data-hub-pay-to>
          {account ? (
            <dl className="grid gap-3 sm:grid-cols-2">
              <Row label={t('Cobra por')}>{payoutMethodLabel(account.method)}</Row>
              {account.method === 'PAYPAL' ? <Row label={t('Correo')}>{account.paypalEmail}</Row> : <Row label={t('Titular')}>{b?.holderName}</Row>}
              {account.method === 'BANK' ? (
                <>
                  <Row label={t('Banco')}>{b?.bankName}</Row>
                  <Row label={t('Número de cuenta / IBAN')}>{b?.accountNumber}</Row>
                  <Row label={t('Tipo de cuenta')}>{b?.accountType === 'SAVINGS' ? t('Ahorros') : t('Corriente')}</Row>
                  {b?.routingCode && <Row label={t('Código SWIFT / ruta')}>{b.routingCode}</Row>}
                  <Row label={t('País')}>{countryName(b?.country)}</Row>
                </>
              ) : account.method !== 'PAYPAL' && <Row label={t('Cuenta')}>{b?.account}</Row>}
            </dl>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2"><span>{payoutDestination(hub.payoutProfile!)}</span>
              {hub.payoutProfile!.method === 'BANK' && <Button size="sm" variant="secondary" onClick={show} loading={busy === 'account'} data-hub-account><Eye /> {t('Ver la cuenta completa')}</Button>}</div>
          )}
        </div>
        <GourdesToSend method={hub.payoutProfile?.method} amount={hub.payable} currency={hub.currency} />
        <Field label={t('Referencia del pago')} required><Input value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} placeholder={t('Ej.: número de la transferencia')} /></Field>
      </div>
    </Dialog>
  );
}

const PayButton = ({ hub, onPay }: { hub: Payable; onPay: () => void }) => <Button size="sm" disabled={!hub.canPay || !hub.payoutProfile} onClick={onPay} data-hub-pay>{t('Registrar pago')}</Button>;

/** Admin → Hubs → Pagos: every Hub with money, the ones that can be paid first. */
export function HubPayments() {
  const q = useQuery({ queryKey: ['admin-hub-money'], queryFn: () => get('/admin/hub-money') });
  const [pay, setPay] = useState<Payable | null>(null);
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} />;
  const { terms, hubs } = q.data;
  return (
    <>
      <p className="px-5 py-4 text-sm text-muted">{t('Envía el dinero a cada Hub por su método de cobro y registra aquí la referencia. Se puede pagar {n} días después de cada entrega, si no hay reclamos.', { n: terms.holdDays })}</p>
      {hubs.length ? (
        <div className="overflow-x-auto border-t border-line"><table className="w-full min-w-[820px] text-sm" data-hub-payables>
          <thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Hub')}</th><th>{t('Cobra por')}</th><th>{t('Disponible')}</th><th>{t('En espera')}</th><th>{t('Garantía')}</th><th>{t('Debe')}</th><th /></tr></thead>
          <tbody className="divide-y divide-line">
            {hubs.map((h: any) => (
              <tr key={h.hubId} className="align-top" data-hub-payable={h.number}>
                <td className="px-5 py-3"><Link href={`/admin/hubs/${h.applicationId}`} className="font-semibold text-brand-700 hover:underline">{h.name}</Link><span className="block text-xs text-muted">{h.number} · {countryName(h.countryCode)}{h.status !== 'ACTIVE' && ` · ${hubStatus(h.status)[0]}`}</span></td>
                <td className="max-w-56 py-3 pr-3 text-xs">{h.payoutProfile ? payoutDestination(h.payoutProfile) : <span className="text-red-600">{t('Sin método de cobro registrado')}</span>}</td>
                <td className="py-3 pr-3 font-bold">{money(h.payable, h.currency)}{!h.canPay && Number(h.payable) > 0 && <span className="block text-xs font-normal text-amber-700">{t('Por debajo del mínimo de {a}', { a: money(h.minimum, h.currency) })}</span>}</td>
                <td className="py-3 pr-3">{money(h.held, h.currency)}{Number(h.blocked) > 0 && <span className="block text-xs text-amber-700">{t('{a} con reclamos', { a: money(h.blocked, h.currency) })}</span>}</td>
                <td className="py-3 pr-3">{money(h.guarantee, h.currency)}</td>
                <td className="py-3 pr-3">{Number(h.debt) > 0 ? <b className="text-red-600">{money(h.debt, h.currency)}</b> : '—'}</td>
                <td className="py-3 pr-5 text-right"><PayButton hub={h} onPay={() => setPay(h)} /></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : <Empty icon={<Wallet />} title={t('Ningún Hub tiene dinero todavía')} description={t('Aparecen aquí cuando entregan su primer paquete.')} />}
      {pay && <PayDialog hub={pay} onClose={() => setPay(null)} />}
    </>
  );
}

/** Admin → Hubs → one Hub: its balance, what it owes and every movement. Nothing until its API and tables exist. */
export function HubMoneyPanel({ hub, own }: { hub: { id: string; name: string }; own: boolean }) {
  const qc = useQueryClient();
  const key = ['admin-hub-money', hub.id];
  const q = useQuery({ queryKey: key, queryFn: () => get(`/admin/hub-money/hubs/${hub.id}`), retry: false });
  const [paying, setPaying] = useState(false);
  const [debt, setDebt] = useState<'DEBT_PAYMENT' | 'DEBT_WAIVER' | null>(null);
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const d = q.data;
  const b: HubBalance = d.balance;
  const row: Payable = { ...b, hubId: hub.id, name: hub.name, payoutProfile: d.payoutProfile };
  const m = (v: string) => money(v, b.currency);
  const start = (a: 'DEBT_PAYMENT' | 'DEBT_WAIVER') => { setAmount(Number(b.debt).toFixed(2)); setText(''); setDebt(a); };
  const save = async () => {
    setBusy(true);
    try {
      qc.setQueryData(key, await post(`/admin/hub-money/hubs/${hub.id}/action`, { action: debt, amount: Number(amount), ...(debt === 'DEBT_PAYMENT' ? { reference: text.trim() } : { note: text.trim() }) }));
      for (const k of LISTS) if (k !== 'admin-hub-money') void qc.invalidateQueries({ queryKey: [k] });
      toast.success(t('Deuda actualizada.'));
      setDebt(null);
    } catch (e) { toast.error(errorMessage(e)); void q.refetch(); } finally { setBusy(false); }
  };
  return (
    <Card data-hub-money-panel>
      <CardHeader icon={<Coins />} title={t('Dinero del Hub')} subtitle={d.payoutProfile ? payoutDestination(d.payoutProfile) : t('Todavía no indicó cómo quiere cobrar.')} action={!own && <PayButton hub={row} onPay={() => setPaying(true)} />} />
      <dl className="grid grid-cols-2 gap-4 p-5 text-sm sm:grid-cols-3">
        <Row label={t('Disponible')}>{m(b.payable)}{!b.canPay && Number(b.payable) > 0 && <span className="block text-xs font-normal text-amber-700">{t('Por debajo del mínimo de {a}', { a: m(b.minimum) })}</span>}</Row>
        <Row label={t('En espera')}>{m(b.held)}</Row>
        <Row label={t('Detenido por reclamos')}>{m(b.blocked)}</Row>
        <Row label={t('Garantía')}>{m(b.guarantee)}</Row>
        <Row label={t('Pagado')}>{m(b.paid)}</Row>
        <Row label={t('Debe')}><span className={Number(b.debt) > 0 ? 'text-red-600' : undefined}>{m(b.debt)}</span></Row>
      </dl>
      {!own && Number(b.debt) > 0 && (
        <div className="flex flex-wrap gap-2 px-5 pb-5"><Button size="sm" variant="secondary" onClick={() => start('DEBT_PAYMENT')} data-hub-debt-paid><HandCoins /> {t('Registrar que pagó su deuda')}</Button><Button size="sm" variant="ghost" onClick={() => start('DEBT_WAIVER')} data-hub-debt-waive>{t('Perdonar la deuda')}</Button></div>
      )}
      <div className="border-t border-line">
        <div><p className="flex items-center gap-2 border-b border-line px-5 py-3 text-sm font-bold"><Wallet className="size-4 text-brand-600" /> {t('Ganancias por paquete')}</p><HubEarnings rows={d.earnings} currency={b.currency} admin /></div>
        <div className="border-t border-line"><p className="flex items-center gap-2 border-b border-line px-5 py-3 text-sm font-bold"><Receipt className="size-4 text-brand-600" /> {t('Pagos y descuentos')}</p><HubMovements rows={d.movements} currency={b.currency} admin /></div>
      </div>
      {paying && <PayDialog hub={row} onClose={() => setPaying(false)} />}
      <Dialog open={!!debt} onOpenChange={(o) => !o && setDebt(null)} title={debt === 'DEBT_WAIVER' ? t('Perdonar la deuda') : t('Registrar que pagó su deuda')}
        description={debt === 'DEBT_WAIVER' ? t('NexovaX asume esa pérdida. No se puede deshacer.') : t('Úsalo cuando el Hub ya te envió el dinero.')}
        footer={<><Button variant="secondary" onClick={() => setDebt(null)}>{t('Cancelar')}</Button><Button variant={debt === 'DEBT_WAIVER' ? 'dangerSolid' : 'primary'} onClick={save} loading={busy} disabled={!(Number(amount) > 0) || text.trim().length < 3} data-hub-debt-confirm>{t('Confirmar')}</Button></>}>
        <div className="space-y-4">
          <Field label={t('Monto')} hint={t('(debe {a})', { a: m(b.debt) })} required><Input rule="money" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          {debt === 'DEBT_PAYMENT' ? <Field label={t('Referencia del pago')} required><Input value={text} maxLength={80} onChange={(e) => setText(e.target.value)} /></Field>
            : <Field label={t('Motivo')} required hint={t('(solo lo ve el equipo)')}><Textarea rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
        </div>
      </Dialog>
    </Card>
  );
}

type Refund = { liable: string; refundFee: boolean; restock: boolean; note: string; reference: string };

/** Admin → Hubs → one package: how its fee is shared, and the way to give the money back when it never reached the buyer. */
export function HubPackageMoney({ k, onChanged }: { k: any; onChanged: (d?: any) => void }) {
  const { share, refund, form, charged } = k.money;
  const [v, setV] = useState<Refund | null>(null);
  const [charge, setCharge] = useState<{ amount: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const m = (a: string | number) => money(a, k.currency);
  const started = refund && !refund.done;
  const canKeepFee = !!form?.canKeepFee && v?.liable === 'STORE';
  const left = Number(k.value) - Number(charged);
  const canCharge = !!k.receivedAt && ['DELIVERED', 'RETURNED'].includes(k.status) && left > 0;
  const open = () => setV({ liable: refund?.liable ?? form.liable, refundFee: refund?.refundFee ?? form.refundFee, restock: refund?.restock ?? form.restock, note: '', reference: '' });
  const act = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try {
      const d = await fn();
      toast.success(ok);
      setV(null);
      setCharge(null);
      onChanged(d?.boxCode ? d : undefined);
    } catch (e) {
      toast.error(errorMessage(e));
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const sendRefund = () => act(() => post(`/admin/hub-money/packages/${k.id}/refund`, {
    liable: v!.liable, refundFee: v!.refundFee || !canKeepFee, restock: v!.restock, note: v!.note.trim() || undefined, manualReference: v!.reference.trim() || undefined,
  }), t('Dinero devuelto al comprador.'));
  const sendCharge = () => act(() => post(`/admin/hub-money/hubs/${k.hub.id}/action`, { action: 'CHARGE', amount: Number(charge!.amount), note: charge!.note.trim(), packageId: k.id }), t('Cobro registrado.'));
  if (!share && !refund && !form && !canCharge && !Number(charged)) return null;
  const [stateLabel, tone] = hubEarningState(share?.state ?? '');
  const LIABLE: [string, string][] = [
    ['STORE', t('Se le descuenta la venta, como en una cancelación.')],
    ['HUB', t('La tienda cobra su venta y el Hub queda debiendo {a}.', { a: m(left > 0 ? left : 0) })],
    ['PLATFORM', t('La tienda cobra su venta y NexovaX asume la pérdida.')],
  ];
  return (
    <Card data-hub-package-money>
      <CardHeader icon={<Coins />} title={t('Dinero')} />
      <div className="space-y-4 p-5 text-sm">
        {form && (
          <div className="rounded-xl bg-amber-50 p-4 text-amber-900">
            <p className="flex gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" /> {started ? t('El reembolso no se terminó.') : t('Falta devolverle el dinero al comprador.')}</p>
            {started && refund.error && <p className="mt-1 break-words text-xs">{refund.error}</p>}
            <Button className="mt-3" size="sm" onClick={open} data-hub-refund><RotateCcw /> {started ? t('Reintentar el reembolso') : t('Devolver el dinero')}</Button>
          </div>
        )}
        {refund?.done && (
          <dl className="space-y-3" data-hub-refunded>
            <Row label={t('Devuelto al comprador')}>{refund.refunded ? m(refund.refunded) : '—'} <span className="font-normal text-muted">· {refund.number} · {fmtDate(refund.at)}</span>{!refund.refundFee && Number(k.fee) > 0 && <span className="block font-normal text-muted">{t('Sin la tarifa del Hub, porque no lo retiró.')}</span>}</Row>
            <Row label={t('Quién respondió')}>{hubLiableLabel(refund.liable)}</Row>
            {Number(refund.storeCredit) > 0 && <Row label={t('Abonado a la tienda')}>{m(refund.storeCredit)}</Row>}
          </dl>
        )}
        {share && (
          <dl className="space-y-3">
            <Row label={t('Parte del Hub')}>{m(share.hub)} <Badge tone={tone}>{stateLabel}</Badge>{share.state === 'BLOCKED' ? <span className="block font-normal text-muted">{hubClaimLabel(share.claim)}</span> : share.state === 'HELD' && <span className="block font-normal text-muted">{t('Se libera el {d}', { d: fmtDate(share.availableAt) })}</span>}</Row>
            <Row label={t('Parte de NexovaX')}>{m(share.platform)}</Row>
          </dl>
        )}
        {Number(charged) > 0 && <dl><Row label={t('Cobrado al Hub')}>{m(charged)}</Row></dl>}
        {canCharge && !form && <Button size="sm" variant="ghost" onClick={() => setCharge({ amount: '', note: '' })} data-hub-charge>{t('Cobrarle un daño al Hub')}</Button>}
      </div>
      {v && form && (
        <Dialog open onOpenChange={(o) => !o && setV(null)} title={t('Devolver el dinero del paquete {code}', { code: k.boxCode })} description={t('El comprador recibe el dinero por el mismo medio con el que pagó. No se puede deshacer.')}
          footer={<><Button variant="secondary" onClick={() => setV(null)}>{t('Cancelar')}</Button><Button onClick={sendRefund} loading={busy} disabled={form.needsReference && v.reference.trim().length < 3} data-hub-refund-confirm>{started ? t('Reintentar') : t('Devolver el dinero')}</Button></>}>
          <div className="space-y-5 text-sm">
            <fieldset disabled={!!started} className="space-y-2">
              <legend className="mb-2 font-semibold">{t('¿Quién responde por el paquete?')}</legend>
              {LIABLE.map(([l, hint]) => (
                <label key={l} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${v.liable === l ? 'border-brand-400 bg-brand-50/60' : 'border-line'}`} data-hub-liable={l}>
                  <input type="radio" name="liable" checked={v.liable === l} onChange={() => setV({ ...v, liable: l })} className="mt-0.5 size-4 shrink-0 accent-brand-600" />
                  <span><b className="block">{hubLiableLabel(l)}</b><span className="text-muted">{hint}</span></span>
                </label>
              ))}
              {!form.received && v.liable === 'HUB' && <p className="text-xs text-amber-700">{t('El Hub nunca confirmó que recibió este paquete.')}</p>}
            </fieldset>
            {Number(k.fee) > 0 && <Checkbox className="flex items-start" disabled={!canKeepFee || !!started} checked={v.refundFee || !canKeepFee} onChange={(on) => setV({ ...v, refundFee: on })} label={t('Devolver también la tarifa del Hub ({a})', { a: m(k.fee) })} />}
            {form.canRestock && <Checkbox className="flex items-start" disabled={!!started} checked={v.restock} onChange={(on) => setV({ ...v, restock: on })} label={t('Volver a poner los productos en el inventario de la tienda')} />}
            {form.needsReference && form.moncash && <MoncashRefundNote phone={form.moncash.phone} transactionId={form.moncash.transactionId} amountHtg={v.refundFee || !canKeepFee ? form.moncash.amountHtg : form.moncash.amountHtgWithoutFee} />}
            {form.needsReference && <Field label={t('Referencia de la devolución')} hint={form.moncash ? undefined : t('(este pedido se pagó por transferencia)')} required><Input value={v.reference} maxLength={80} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>}
            {!started && <Field label={t('Nota')} hint={t('(solo lo ve el equipo)')}><Textarea rows={2} maxLength={500} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>}
          </div>
        </Dialog>
      )}
      {charge && (
        <Dialog open onOpenChange={(o) => !o && setCharge(null)} title={t('Cobrarle un daño al Hub')} description={t('Se descuenta de lo que gane. No devuelve dinero al comprador: eso se hace desde la devolución del pedido.')}
          footer={<><Button variant="secondary" onClick={() => setCharge(null)}>{t('Cancelar')}</Button><Button variant="dangerSolid" onClick={sendCharge} loading={busy} disabled={!(Number(charge.amount) > 0) || Number(charge.amount) > left || !charge.note.trim()} data-hub-charge-confirm>{t('Confirmar')}</Button></>}>
          <div className="space-y-4">
            <Field label={t('Monto')} hint={t('(máximo {a})', { a: m(left) })} required><Input rule="money" value={charge.amount} onChange={(e) => setCharge({ ...charge, amount: e.target.value })} /></Field>
            <Field label={t('Motivo')} required hint={t('(el Hub lo lee)')}><Textarea rows={3} maxLength={500} value={charge.note} onChange={(e) => setCharge({ ...charge, note: e.target.value })} /></Field>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
