'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, Eye, FileSignature, Landmark, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';
import { fmtDate, fmtDateTime, money, num } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty, ErrorBox, PageLoader, Segmented, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { FATCA_LABEL, FORM_LABEL, FORM_STATUS, TIN_LABEL, W8BENE_CLASSIFICATION_LABEL, W9_CLASSIFICATION_LABEL } from '@/components/finance/tax-labels';

const REPORT_STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'gray' | 'violet' }> = {
  REPORTABLE: { label: 'Debe informarse', tone: 'red' },
  STATE_REPORTABLE: { label: 'Debe informarse al estado', tone: 'red' },
  NEAR: { label: 'Cerca del límite', tone: 'amber' },
  BELOW: { label: 'Por debajo', tone: 'gray' },
  FOREIGN: { label: 'Extranjero (W-8)', tone: 'violet' },
};

/** Admin → Finanzas → Impuestos: review the stores' W-9 / W-8 forms and track who needs a Form 1099-K. */
export default function AdminTaxPage() {
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Impuestos') }]} title={t('Impuestos de las tiendas')}
        description={t('Formularios W-9 / W-8BEN de cada tienda y seguimiento del formulario 1099-K.')}
        actions={<Button variant="secondary" asChild><Link href="/admin/configuracion/comisiones">{t('Configurar umbrales')}</Link></Button>} />
      <Tabs defaultValue="forms">
        <TabsList><TabsTrigger value="forms">{t('Formularios')}</TabsTrigger><TabsTrigger value="1099k">1099-K</TabsTrigger></TabsList>
        <TabsContent value="forms" className="mt-5"><FormsTab /></TabsContent>
        <TabsContent value="1099k" className="mt-5"><Report1099k /></TabsContent>
      </Tabs>
    </>
  );
}

function FormsTab() {
  const pageSize = useSellerStatsRows().adminListRows;
  const [status, setStatus] = useState('SUBMITTED');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['admin-tax-forms', status], queryFn: () => get(`/admin/tax/forms?status=${status}`) });
  return (
    <Card>
      <CardHeader icon={<FileSignature />} title={t('Formularios fiscales')}
        action={<Segmented value={status} onChange={setStatus} options={['SUBMITTED', 'APPROVED', 'REJECTED', 'EXPIRED', 'MISSING'].map((s) => ({ value: s, label: t(FORM_STATUS[s].label) }))} />} />
      {q.isLoading ? <PageLoader /> : q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !q.data.rows.length ? (
        <Empty title={t('Nada por aquí')} description={status === 'SUBMITTED' ? t('No hay formularios esperando revisión.') : undefined} />
      ) : status === 'MISSING' ? (
        <PagedList<any> key="missing" always items={q.data.rows} pageSize={pageSize} label="tiendas" className="overflow-x-auto">{(rows) => <table className="w-full text-sm"><thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Tienda')}</th><th className="pr-5">{t('Registrada')}</th></tr></thead>
          <tbody className="divide-y divide-line">{rows.map((r) => (
            <tr key={r.sellerId}><td className="px-5 py-2"><Link className="font-semibold text-brand-700" href={`/admin/vendedores/${r.sellerId}`}>{r.store}</Link></td><td className="pr-5">{fmtDate(r.since)}</td></tr>
          ))}</tbody></table>}</PagedList>
      ) : (
        <PagedList<any> always items={q.data.rows} pageSize={pageSize} resetKey={status} label="formularios" className="overflow-x-auto">{(rows) => <table className="w-full text-sm" data-tax-forms><thead className="text-left text-xs text-muted"><tr>
          <th className="px-5 py-2">{t('Tienda')}</th><th>{t('Formulario')}</th><th>{t('Nombre')}</th><th>{t('País')}</th><th>{t('Número fiscal')}</th><th>{t('Firmado')}</th><th className="pr-5" /></tr></thead>
          <tbody className="divide-y divide-line">{rows.map((r) => (
            <tr key={r.id}>
              <td className="px-5 py-2 font-semibold">{r.store}</td>
              <td>{FORM_LABEL[r.formType]}</td>
              <td>{r.name}</td>
              <td>{r.countryCode}</td>
              <td className="font-mono text-xs">{r.tinMasked}</td>
              <td>{fmtDate(r.signedAt)}{r.expiresAt ? <span className="block text-xs text-muted">{t('Vence')} {fmtDate(r.expiresAt)}</span> : null}</td>
              <td className="pr-5 text-right"><Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}><Eye /> {t('Ver')}</Button></td>
            </tr>
          ))}</tbody></table>}</PagedList>
      )}
      {open && <FormDialog id={open} onClose={() => setOpen(null)} onChanged={() => q.refetch()} />}
    </Card>
  );
}

function FormDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const q = useQuery({ queryKey: ['admin-tax-form', id], queryFn: () => get(`/admin/tax/forms/${id}`) });
  const [tin, setTin] = useState<{ tin: string; usTin: string | null } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const act = async (fn: () => Promise<any>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast.success(ok);
      return r;
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const classification = d ? (d.formType === 'W9' ? W9_CLASSIFICATION_LABEL : W8BENE_CLASSIFICATION_LABEL)[d.taxClassification] : null;
  const row = (label: string, value: React.ReactNode) => value ? <div><dt className="text-muted">{label}</dt><dd className="font-medium">{value}</dd></div> : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="lg" title={d ? `${FORM_LABEL[d.formType]} · ${d.store}` : t('Formulario fiscal')}
      footer={d?.status === 'SUBMITTED' ? (
        rejecting ? (
          <><Button variant="secondary" onClick={() => setRejecting(false)}>{t('Cancelar')}</Button>
            <Button variant="danger" loading={busy} disabled={note.trim().length < 10} onClick={() => act(() => post(`/admin/tax/forms/${id}/review`, { decision: 'REJECT', note: note.trim() }), t('Formulario rechazado. La tienda recibió el motivo.')).then((r) => r && (onChanged(), onClose()))}><XCircle /> {t('Rechazar')}</Button></>
        ) : (
          <><Button variant="secondary" onClick={() => setRejecting(true)}><XCircle /> {t('Rechazar')}</Button>
            <Button loading={busy} onClick={() => act(() => post(`/admin/tax/forms/${id}/review`, { decision: 'APPROVE' }), t('Formulario aprobado.')).then((r) => r && (onChanged(), onClose()))}><CheckCircle2 /> {t('Aprobar')}</Button></>
        )
      ) : undefined}>
      {queryFailed(q) ? <QueryError q={q} className="" /> : !d ? <PageLoader /> : (
        <div className="grid gap-4 text-sm">
          <div className="flex flex-wrap gap-2"><Badge tone={FORM_STATUS[d.status]?.tone ?? 'gray'}>{t(FORM_STATUS[d.status]?.label ?? d.status)}</Badge><span className="text-muted">{d.revision}</span></div>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {row(t('Nombre'), d.name)}
            {row(t('Nombre comercial'), d.businessName)}
            {row(t('Clasificación fiscal'), classification ? t(classification) : null)}
            {row(t('Estado FATCA'), d.fatcaStatus ? t(FATCA_LABEL[d.fatcaStatus]) : null)}
            {row(d.formType === 'W9' ? t('País') : d.formType === 'W8BEN' ? t('País de ciudadanía') : t('País de constitución'), d.countryCode)}
            {row(t('Fecha de nacimiento'), d.birthDate)}
            {row(t('Dirección'), [d.address.line1, d.address.line2, d.address.city, d.address.region, d.address.postalCode, d.address.countryCode].filter(Boolean).join(', '))}
            {row(t('Número fiscal'), <span className="font-mono">{t(TIN_LABEL[d.tinType])} {tin ? tin.tin : d.tinMasked}</span>)}
            {row(t('Número de EE. UU.'), d.usTinMasked ? <span className="font-mono">{d.usTinType} {tin?.usTin ?? d.usTinMasked}</span> : null)}
            {row(t('Retención de respaldo'), d.formType === 'W9' ? (d.backupWithholding ? t('Sí, notificado por el IRS') : t('No')) : null)}
            {row(t('Firma'), `${d.signerName}${d.signerCapacity ? ` (${d.signerCapacity})` : ''} · ${fmtDateTime(d.signedAt)}`)}
            {row(t('IP de la firma'), d.signerIp)}
            {row(t('Vence'), d.expiresAt ? fmtDate(d.expiresAt) : null)}
            {row(t('Nota de revisión'), d.reviewNote)}
          </dl>
          {!tin && (
            <div><Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => post(`/admin/tax/forms/${id}/reveal`, {})).then((r) => r && setTin(r))}><Eye /> {t('Mostrar número completo')}</Button>
              <p className="mt-1 text-xs text-muted">{t('Cada consulta queda registrada en la auditoría.')}</p></div>
          )}
          <details><summary className="cursor-pointer text-xs font-semibold text-muted">{t('Certificación firmada')} ({d.certificationVersion})</summary>
            <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl bg-gray-50 p-3 text-xs" lang="en" translate="no">{d.certification}</pre></details>
          {d.history.length > 0 && (
            <div><p className="text-xs font-semibold text-muted">{t('Formularios anteriores')}</p>
              <ul className="mt-1 grid gap-1 text-xs">{d.history.map((h: any) => <li key={h.id}>{FORM_LABEL[h.formType]} · {t(FORM_STATUS[h.status]?.label ?? h.status)} · {fmtDate(h.signedAt)}{h.reviewNote ? ` · ${h.reviewNote}` : ''}</li>)}</ul></div>
          )}
          {rejecting && <Field label={t('Qué debe corregir la tienda')} required hint={t('La tienda recibe este texto por correo.')}><Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
        </div>
      )}
    </Dialog>
  );
}

function Report1099k() {
  const pageSize = useSellerStatsRows().adminListRows;
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(new Date().getMonth() < 3 ? thisYear - 1 : thisYear);
  const [filing, setFiling] = useState<any>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['admin-1099k', year], queryFn: () => get(`/admin/tax/1099k?year=${year}`) });
  const years = Array.from({ length: Math.max(1, thisYear - 2024 + 1) }, (_, i) => thisYear - i);
  const exportCsv = async (withTin: boolean) => {
    if (withTin && !window.confirm(t('El archivo tendrá los números fiscales completos. Guárdalo en un lugar seguro y bórralo después de presentar los formularios. ¿Continuar?'))) return;
    try {
      const d = withTin ? await get(`/admin/tax/1099k?year=${year}&includeTin=true`) : q.data;
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const head = ['store', 'status', 'form', 'payee_name', 'business_name', 'tin_type', withTin ? 'tin' : 'tin_masked', 'address1', 'address2', 'city', 'state', 'postal_code', 'country', 'gross', 'transactions', ...months.map((m) => `gross_${m}`), 'filed_at', 'filed_reference'];
      const lines = d.rows.map((r: any) => [r.store, r.status, r.formType ?? '', r.payeeName ?? '', r.businessName ?? '', r.tinType ?? '', withTin ? r.tin ?? '' : r.tinMasked ?? '',
        r.address?.line1 ?? '', r.address?.line2 ?? '', r.address?.city ?? '', r.address?.region ?? '', r.address?.postalCode ?? '', r.address?.countryCode ?? '', r.gross, r.transactions, ...r.months, r.filedAt ?? '', r.filedReference ?? '']);
      const blob = new Blob(['﻿' + toCsv([head, ...lines])], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `1099k-${year}${withTin ? '-con-numeros' : ''}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const markFiled = async () => {
    setBusy(true);
    try {
      await post(`/admin/tax/1099k/${year}/${filing.sellerId}/filed`, { reference: reference.trim() || undefined });
      toast.success(t('Marcado como presentado.'));
      setFiling(null);
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const unmark = async (sellerId: string, store: string) => {
    if (!window.confirm(t('¿Quitar la marca de «presentado» del formulario {y} de {s}?', { y: year, s: store }))) return;
    try {
      await del(`/admin/tax/1099k/${year}/${sellerId}/filed`);
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  if (q.isLoading) return <PageLoader />;
  if (q.isError || !q.data) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data;
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <Field label={t('Año fiscal')} className="w-40"><Select value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</Select></Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => exportCsv(false)}><Download /> {t('Exportar CSV')}</Button>
          <Button variant="secondary" onClick={() => exportCsv(true)}><Download /> {t('Exportar con números completos')}</Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Deben informarse')} value={num(d.counts.reportable)} icon={<Landmark />} tone={d.counts.reportable ? 'red' : 'brand'} hint={t('Más de {a} y más de {b} transacciones', { a: money(d.thresholds.amount, d.currency), b: num(d.thresholds.transactions) })} />
        <StatCard label={t('Cerca del límite')} value={num(d.counts.near)} icon={<Landmark />} tone={d.counts.near ? 'amber' : 'brand'} hint={t('Desde el {a} % de ambos límites', { a: d.thresholds.warnAtPercent })} />
        <StatCard label={t('Sin formulario válido')} value={num(d.counts.missingForm)} icon={<FileSignature />} tone={d.counts.missingForm ? 'amber' : 'green'} />
        <StatCard label={t('Presentados')} value={num(d.counts.filed)} icon={<CheckCircle2 />} tone="green" />
      </div>
      <Card className="mt-5">
        <CardHeader title={t('Tiendas con pagos en {a}', { a: d.year })} subtitle={t('Monto bruto pagado por los compradores (productos, envío e impuestos), sin descontar reembolsos ni comisiones. Pedidos de prueba excluidos.')} />
        {!d.rows.length ? <Empty title={t('Sin pagos en este año')} /> : (
          <PagedList<any> always items={d.rows} pageSize={pageSize} resetKey={String(year)} label="tiendas" className="overflow-x-auto">{(rows) => <table className="w-full text-sm" data-1099k><thead className="text-left text-xs text-muted"><tr>
            <th className="px-5 py-2">{t('Tienda')}</th><th>{t('Situación')}</th><th>{t('Formulario')}</th><th>{t('Número fiscal')}</th><th className="text-right">{t('Monto bruto')}</th><th className="text-right">{t('Transacciones')}</th><th className="pr-5 text-right">1099-K</th></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((r) => (
              <tr key={r.sellerId}>
                <td className="px-5 py-2"><Link className="font-semibold text-brand-700" href={`/admin/vendedores/${r.sellerId}`}>{r.store}</Link>{r.payeeName ? <span className="block text-xs text-muted">{r.payeeName}</span> : null}</td>
                <td><Badge tone={REPORT_STATUS[r.status].tone}>{t(REPORT_STATUS[r.status].label)}{r.state ? ` · ${r.state}` : ''}</Badge></td>
                <td>{r.formType ? FORM_LABEL[r.formType] : ''} <Badge tone={FORM_STATUS[r.formStatus]?.tone ?? 'gray'}>{t(FORM_STATUS[r.formStatus]?.label ?? r.formStatus)}</Badge></td>
                <td className="font-mono text-xs">{r.tinMasked ?? '—'}</td>
                <td className="text-right">{money(r.gross, d.currency)}</td>
                <td className="text-right">{num(r.transactions)}</td>
                <td className="pr-5 text-right">
                  {r.filedAt ? (
                    <span className="text-xs">{t('Presentado')} {fmtDate(r.filedAt)}{r.filedReference ? ` · ${r.filedReference}` : ''} <button className="text-brand-700 underline" onClick={() => unmark(r.sellerId, r.store)}>{t('Deshacer')}</button></span>
                  ) : (r.status === 'REPORTABLE' || r.status === 'STATE_REPORTABLE') ? (
                    <Button size="sm" variant="secondary" onClick={() => { setReference(''); setFiling(r); }}>{t('Marcar presentado')}</Button>
                  ) : null}
                </td>
              </tr>
            ))}</tbody></table>}</PagedList>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted">{t('Umbral federal configurado: más de {a} y más de {b} transacciones en el año. Algunos estados piden menos; agrégalos en Configuración → Comisiones → Formularios fiscales.', { a: money(d.thresholds.amount, d.currency), b: num(d.thresholds.transactions) })}</p>
      <Dialog open={!!filing} onOpenChange={(o) => !o && setFiling(null)} title={t('Marcar 1099-K como presentado')} description={filing ? `${filing.store} · ${d.year}` : undefined}
        footer={<><Button variant="secondary" onClick={() => setFiling(null)}>{t('Cancelar')}</Button><Button loading={busy} onClick={markFiled}><CheckCircle2 /> {t('Guardar')}</Button></>}>
        <Field label={t('Referencia de la presentación (opcional)')} hint={t('Por ejemplo, el número de envío en IRIS o en tu servicio de presentación.')}><Input value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
