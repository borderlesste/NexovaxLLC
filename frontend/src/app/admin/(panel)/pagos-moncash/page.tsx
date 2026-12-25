'use client';
import Link from 'next/link';
import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Search, Smartphone, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { gourdes, useMoncashStatus } from '@/lib/moncash';
import { fmtDateTime, money, num } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Dialog, Empty, PageLoader, Pagination } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

const STATUS: Record<string, [string, 'green' | 'amber' | 'red' | 'blue' | 'gray']> = {
  PENDING: ['Esperando el pago', 'amber'],
  PAID: ['Pagado', 'green'],
  TO_RETURN: ['Por devolver', 'red'],
  RETURNED: ['Devuelto', 'blue'],
  CLOSED: ['Sin pagar', 'gray'],
};
const RETURN_REASON: Record<string, string> = {
  CLOSED: 'El dinero llegó cuando la compra ya estaba cerrada.',
  AMOUNT: 'Llegó menos dinero del que se pidió.',
};

/** Admin: every payment asked for with MonCash. The ones without an order are returned by hand here. */
export default function MoncashPaymentsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [back, setBack] = useState<any>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const st = useMoncashStatus();
  const q = useQuery({
    queryKey: ['moncash-payments', status, search, page],
    queryFn: () => get<any>(`/admin/moncash/payments?${new URLSearchParams({ status, search, page: String(page) })}`),
    placeholderData: keepPreviousData,
  });
  const refresh = () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['admin-moncash-status'] }); };
  const check = async (id: string) => {
    setBusy(id);
    try {
      const r = await post<{ status: string }>(`/admin/moncash/payments/${id}/check`);
      toast.info(t(r.status === 'PAID' ? 'MonCash confirma el pago.' : r.status === 'TO_RETURN' ? 'El pago llegó sin compra abierta: hay que devolverlo.' : 'MonCash no tiene ningún pago para esta compra.'));
      refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const returned = async () => {
    setBusy('returned');
    try {
      await post(`/admin/moncash/payments/${back.id}/returned`, { reference: reference.trim() });
      toast.success(t('Devolución registrada. Avisamos al comprador.'));
      setBack(null);
      setReference('');
      refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  return (
    <div>
      <PageHeader title={t('Pagos de MonCash')} description={t('Lo que pagaron los compradores en gourdes y lo que falta devolver.')} />
      <Card>
        <div className="flex flex-wrap items-end gap-3 border-b border-line p-5">
          <form className="flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1" onSubmit={(e) => { e.preventDefault(); setSearch(typed.trim()); setPage(1); }}>
            <Input value={typed} maxLength={40} onChange={(e) => setTyped(e.target.value)} placeholder={t('Pedido, transacción o teléfono')} aria-label={t('Pedido, transacción o teléfono')} />
            <Button type="submit" variant="outline"><Search /> {t('Buscar')}</Button>
          </form>
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-full sm:w-52" aria-label={t('Estado')}>
            <option value="">{t('Todos los estados')}</option>
            {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{t(l)}{k === 'TO_RETURN' && st.data?.toReturn ? ` (${st.data.toReturn})` : ''}</option>)}
          </Select>
        </div>
        {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} className="p-5" /> : !q.data?.items.length ? (
          <Empty icon={<Smartphone />} title={t('No hay pagos de MonCash')} />
        ) : (
          <>
            <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-sm" data-moncash-payments>
              <thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Fecha')}</th><th>{t('Comprador')}</th><th>{t('Pedido')}</th><th>{t('Monto')}</th><th>{t('Estado')}</th><th /></tr></thead>
              <tbody className="divide-y divide-line">
                {q.data.items.map((p: any) => (
                  <tr key={p.id} className="align-top" data-moncash-payment={p.status}>
                    <td className="px-5 py-3">{fmtDateTime(p.createdAt)}{p.environment === 'TEST' && <span className="ml-1 rounded bg-surface px-1.5 text-xs text-muted">{t('prueba')}</span>}</td>
                    <td className="py-3 pr-3 font-semibold">{p.customer}{p.phone && <span className="block text-xs font-normal text-muted">{p.phone}</span>}</td>
                    <td className="py-3 pr-3">{p.orderId ? <Link href={`/admin/pedidos/${p.orderId}`} className="font-semibold text-brand-700 hover:underline">{p.orderNumber}</Link> : '—'}{p.transactionId && <span className="block text-xs text-muted">{t('Transacción {n}', { n: p.transactionId })}</span>}</td>
                    <td className="py-3 pr-3 font-bold">{gourdes(p.paidHtg ?? p.amountHtg)}<span className="block text-xs font-normal text-muted">{money(p.amount, p.currency)} · {t('tasa {r}', { r: num(p.rate) })}</span></td>
                    <td className="py-3 pr-3"><Badge tone={STATUS[p.status][1]}>{t(STATUS[p.status][0])}</Badge>
                      {p.returnReason && <span className="mt-1 block text-xs text-muted">{t(RETURN_REASON[p.returnReason])}</span>}
                      {p.returnedReference && <span className="mt-1 block text-xs text-muted">{t('Referencia')}: {p.returnedReference} · {fmtDateTime(p.returnedAt)}</span>}
                      {p.status === 'PENDING' && p.lastError && <span className="mt-1 block text-xs text-red-700">{t('MonCash no respondió la última vez.')}</span>}</td>
                    <td className="py-3 pr-5 text-right">
                      {['PENDING', 'CLOSED'].includes(p.status) && <Button size="sm" variant="outline" loading={busy === p.id} onClick={() => check(p.id)} data-moncash-check={p.id}><RefreshCw /> {t('Comprobar')}</Button>}
                      {p.status === 'TO_RETURN' && <Button size="sm" onClick={() => setBack(p)} data-moncash-return={p.id}><Undo2 /> {t('Registrar devolución')}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={setPage} label="pagos" />
          </>
        )}
      </Card>
      {back && (
        <Dialog open onOpenChange={(o) => !o && setBack(null)} title={t('Registrar devolución')} description={t('Envía el dinero desde la cuenta MonCash de la empresa y escribe aquí la referencia. El comprador recibe un aviso.')}
          footer={<><Button variant="secondary" onClick={() => setBack(null)}>{t('Cancelar')}</Button><Button onClick={returned} loading={busy === 'returned'} disabled={reference.trim().length < 3} data-moncash-return-confirm>{t('Ya lo envié')}</Button></>}>
          <div className="space-y-4 text-sm">
            <dl className="space-y-1 rounded-lg bg-surface p-3">
              <div><dt className="inline text-muted">{t('Enviar')}: </dt><dd className="inline select-all font-bold">{gourdes(back.paidHtg)}</dd></div>
              <div><dt className="inline text-muted">{t('Al teléfono')}: </dt><dd className="inline select-all font-bold">{back.phone ?? t('MonCash no dijo quién pagó: pídeselo al comprador.')}</dd></div>
              <div><dt className="inline text-muted">{t('Comprador')}: </dt><dd className="inline font-semibold">{back.customer}</dd></div>
            </dl>
            <Field label={t('Referencia de la devolución')} required><Input value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} /></Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}
