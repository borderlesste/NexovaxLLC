'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Handshake } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { GourdesToSend } from '@/lib/moncash';
import { money } from '@/lib/utils';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';
import { payoutDestination } from '@/lib/payout-profile';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Dialog, Empty, PageLoader } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';

/** Admin: affiliates with commissions available; pay them outside the platform and record the reference. */
export function AffiliatePayouts() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().adminListRows;
  const q = useQuery({ queryKey: ['affiliate-payables'], queryFn: () => get<any[]>('/admin/affiliates/payables') });
  const [pay, setPay] = useState<any>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await post<any>(`/admin/affiliates/${pay.userId}/pay`, { reference: ref.trim() });
      toast.success(t('Pago registrado: {a}.', { a: money(r.paid) }));
      setPay(null);
      qc.invalidateQueries({ queryKey: ['affiliate-payables'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const dest = (p: any) => (p ? payoutDestination(p) : <span className="text-red-600">{t('Sin método de cobro registrado')}</span>);
  return (
    <Card className="mt-5" data-affiliate-payouts>
      <CardHeader icon={<Handshake />} title={t('Pagos a afiliados')} subtitle={t('Comisiones disponibles (ya se descontaron a cada tienda). Envía el dinero y registra la referencia.')} />
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.length ? (
        <PagedList always items={q.data} pageSize={pageSize} label="afiliados" className="overflow-x-auto">{(rows) => <table className="w-full text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!">
          <thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Afiliado')}</th><th>{t('Cobra por')}</th><th>{t('Comisiones')}</th><th>{t('Disponible')}</th><th /></tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((a) => (
              <tr key={a.userId} data-affiliate-payable={a.email}>
                <td className="px-5 py-3 font-semibold">{a.name}<span className="block text-xs font-normal text-muted">{a.email}</span></td>
                <td className="text-xs">{dest(a.payoutProfile)}</td>
                <td>{a.earnings}</td>
                <td className="font-bold">{money(a.available)}{a.belowMinimum && <span className="block text-xs font-normal text-amber-700" data-affiliate-below-minimum>{t('Por debajo del mínimo de {a}', { a: money(a.minimum) })}</span>}</td>
                <td className="pr-5 text-right"><Button size="sm" disabled={!a.payoutProfile || a.belowMinimum} onClick={() => { setRef(''); setPay(a); }} data-affiliate-pay>{t('Registrar pago')}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>}</PagedList>
      ) : <Empty title={t('No hay comisiones de afiliados por pagar')} />}
      {pay && (
        <Dialog open onOpenChange={(o) => !o && setPay(null)} title={t('Pagar a {n}', { n: pay.name })} description={t('Envía {a} a: ', { a: money(pay.available) })}
          footer={<><Button variant="secondary" onClick={() => setPay(null)}>{t('Cancelar')}</Button><Button loading={busy} disabled={ref.trim().length < 3} onClick={submit}>{t('Confirmar pago')}</Button></>}>
          <div className="mb-3"><p className="rounded-lg bg-surface p-3 text-sm">{dest(pay.payoutProfile)}</p><GourdesToSend method={pay.payoutProfile?.method} amount={pay.available} /></div>
          <Field label={t('Referencia del pago')} required><Input value={ref} maxLength={80} onChange={(e) => setRef(e.target.value)} placeholder={t('Ej.: ID de la transacción de PayPal')} /></Field>
        </Dialog>
      )}
    </Card>
  );
}
