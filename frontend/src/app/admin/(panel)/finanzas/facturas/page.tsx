'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Ban, FileText, Send } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty, ErrorBox, PageLoader, Switch } from '@/components/ui/misc';
import { monthLabel } from '@/components/finance/commission-invoice';

const lastMonths = (n: number) => {
  const out: string[] = [];
  const d = new Date();
  for (let i = 1; i <= n; i++) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
};

/**
 * Admin → Finanzas → Facturas de comisión: what each store is billed for a month (from the ledger), issuing the
 * month's invoices, and voiding one (with reason, optionally issuing a replacement with a new number).
 */
export default function AdminCommissionInvoicesPage() {
  const months = lastMonths(12);
  const [month, setMonth] = useState(months[0]);
  const q = useQuery({ queryKey: ['admin-commission-invoices', month], queryFn: () => get(`/admin/commission-invoices/month/${month}`) });
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<any | null>(null);
  const [reason, setReason] = useState('');
  const [reissue, setReissue] = useState(true);
  const d = q.data;
  const pending = (d?.stores ?? []).filter((s: any) => !s.invoice && Number(s.subtotal) > 0).length;
  const issue = async () => {
    setBusy(true);
    try {
      const r = await post('/admin/commission-invoices/issue', { month });
      toast.success(t('Facturas emitidas: {n}.', { n: r.issued }));
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const [sending, setSending] = useState<string | null>(null);
  const sendToSeller = async (id: string) => {
    setSending(id);
    try {
      await post(`/admin/commission-invoices/${id}/send`, {});
      toast.success(t('Factura enviada al vendedor.'));
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(null);
    }
  };
  const doVoid = async () => {
    setBusy(true);
    try {
      await post(`/admin/commission-invoices/${voiding.id}/void`, { reason: reason.trim(), reissue });
      toast.success(reissue ? t('Factura anulada y reemplazada.') : t('Factura anulada.'));
      setVoiding(null);
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Facturas de comisión') }]} title={t('Facturas de comisión')}
        description={t('Una factura al mes por tienda con las comisiones cobradas (menos las devueltas por reembolsos). Se emiten solas el día configurado en Configuración → Comisiones.')}
        actions={<Select value={month} onChange={(e) => setMonth(e.target.value)} className="w-52">{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</Select>} />
      {q.isLoading ? <PageLoader /> : q.error || !d ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="grid gap-5">
          <p className="text-sm text-muted">{t('¿Necesitas la factura de un solo pedido? Abre el pedido y pulsa «Factura» en la tienda que quieras.')} <Link className="font-semibold text-brand-700 hover:underline" href="/admin/pedidos">{t('Ir a Pedidos')}</Link></p>
          <Card>
            <CardHeader icon={<FileText />} title={monthLabel(month)}
              subtitle={d.rules.enabled ? t('Emisión automática el día {d} de cada mes.', { d: d.rules.autoIssueDay }) : t('La emisión automática está desactivada.')}
              action={<Button size="sm" onClick={issue} loading={busy} disabled={!d.ended || pending === 0}><Send /> {t('Emitir facturas pendientes ({n})', { n: pending })}</Button>} />
            {d.stores.length ? (
              <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Tienda')}</th><th>{t('Movimientos')}</th><th className="text-right">{t('Comisión neta')}</th><th className="pr-5">{t('Factura')}</th></tr></thead>
                <tbody className="divide-y divide-line">{d.stores.map((s: any) => (
                  <tr key={`${s.sellerId}-${s.currency}`}>
                    <td className="px-5 py-3 font-semibold"><Link className="hover:underline" href={`/admin/vendedores/${s.sellerId}`}>{s.store}</Link></td>
                    <td className="text-muted">{s.lines}</td>
                    <td className="text-right tabular-nums">{money(s.subtotal, s.currency)}</td>
                    <td className="pr-5">{s.invoice ? <Link className="font-mono text-brand-700 hover:underline" href={`/admin/finanzas/facturas/${s.invoice.id}`}>{s.invoice.number}</Link>
                      : Number(s.subtotal) > 0 ? <span className="text-xs text-amber-700">{t('Pendiente')}</span> : <span className="text-xs text-muted">{t('Sin factura (neto 0)')}</span>}</td>
                  </tr>
                ))}</tbody></table></div>
            ) : <Empty title={t('Ninguna tienda pagó comisión este mes.')} />}
            {!d.ended && <p className="px-5 pb-5 text-xs text-muted">{t('El mes aún no termina: las facturas se emiten después.')}</p>}
          </Card>
          <Card>
            <CardHeader title={t('Facturas emitidas')} />
            {d.invoices.length ? (
              <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Número')}</th><th>{t('Tienda')}</th><th>{t('Emitida')}</th><th>{t('Estado')}</th><th className="text-right">{t('Total')}</th><th className="pr-5" /></tr></thead>
                <tbody className="divide-y divide-line">{d.invoices.map((i: any) => (
                  <tr key={i.id}>
                    <td className="px-5 py-3"><Link className="font-mono font-semibold text-brand-700 hover:underline" href={`/admin/finanzas/facturas/${i.id}`}>{i.number}</Link></td>
                    <td>{i.store}</td>
                    <td className="text-muted">{fmtDate(i.issuedAt)}{i.emailedAt ? ` · ${t('enviada')}` : ''}</td>
                    <td><Badge tone={i.status === 'VOID' ? 'red' : 'green'}>{i.status === 'VOID' ? t('Anulada') : t('Emitida')}</Badge></td>
                    <td className="text-right font-semibold tabular-nums">{money(i.total, i.currency)}</td>
                    <td className="pr-5 text-right">{i.status === 'ISSUED' && <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" asChild><Link href={`/admin/finanzas/facturas/${i.id}`}><FileText /> {t('PDF')}</Link></Button><Button size="sm" variant="ghost" loading={sending === i.id} onClick={() => sendToSeller(i.id)} data-send-invoice><Send /> {t('Enviar al vendedor')}</Button><Button size="sm" variant="ghost" onClick={() => { setVoiding(i); setReason(''); setReissue(true); }}><Ban /> {t('Anular')}</Button></div>}</td>
                  </tr>
                ))}</tbody></table></div>
            ) : <Empty title={t('Aún no hay facturas de este mes.')} />}
          </Card>
        </div>
      )}
      <Dialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)} title={t('Anular la factura {n}', { n: voiding?.number ?? '' })}
        description={t('La factura anulada se conserva con el motivo. No se puede deshacer.')}
        footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>{t('Cancelar')}</Button><Button variant="dangerSolid" loading={busy} disabled={reason.trim().length < 10} onClick={doVoid}>{t('Anular')}</Button></>}>
        <div className="grid gap-3">
          <Field label={t('Motivo')} required hint={t('Al menos 10 caracteres.')}><Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <label className="flex items-center justify-between gap-3 text-sm"><span>{t('Emitir una nueva factura con los datos actuales')}</span><Switch checked={reissue} onCheckedChange={setReissue} /></label>
        </div>
      </Dialog>
    </>
  );
}
