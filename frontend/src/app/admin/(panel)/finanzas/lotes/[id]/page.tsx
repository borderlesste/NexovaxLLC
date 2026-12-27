'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Ban, CheckCircle2, Download, FileText, FileX, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDate, money } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Checkbox, Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { BATCH_STATUS, EXCLUDED_REASON, EXPORT_FILE_STATUS, FILE_FORMAT_SHORT, ITEM_STATUS, methodLabel, SETUP_FIELD } from '@/components/admin/payout-batch-labels';

/**
 * One payout batch: download the files for the bank / PayPal (audited), mark the uploaded files as sent (only
 * their payouts go to processing) and, once the bank answers, mark it paid listing the rejected ones.
 * The first download issues the files: later downloads give the same files, and while they are out no payout
 * can be taken out nor the batch cancelled until they are voided (stating they were not uploaded).
 */
export default function AdminPayoutBatchPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['admin-payout-batch', id], queryFn: () => get(`/admin/payout-batches/${id}`) });
  const open = q.data && ['OPEN', 'SENT'].includes(q.data.status);
  const fq = useQuery({ queryKey: ['admin-payout-batch-files', id], queryFn: () => get(`/admin/payout-batches/${id}/files`), enabled: !!open });
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'send' | 'settle' | 'cancel' | 'void' | null>(null);
  const [sendFiles, setSendFiles] = useState<string[]>([]);
  const [voidFile, setVoidFile] = useState<string | null>(null);
  const [notUploaded, setNotUploaded] = useState(false);
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [failedChecked, setFailedChecked] = useState(false);
  const b = q.data;
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      setDialog(null);
      q.refetch();
      fq.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  // One file per account country and format (NACHA / ISO 20022 pain.001 / CSV), built and audited by the API.
  const download = () => run('file', async () => {
    const r = await post(`/admin/payout-batches/${id}/file`, {});
    for (const f of r.files as { filename: string; mime: string; content: string }[]) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([f.content], { type: f.mime }));
      a.download = f.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    }
  }, t('Archivos descargados.'));
  const fc = fq.data;
  // Files already issued for this batch (null until the first download).
  const ex = b?.export as null | { id: string; revision: number; status: string; files: any[] };
  const pendingFiles = (ex?.files ?? []).filter((f: any) => f.status === 'PENDING');
  const anySubmitted = (ex?.files ?? []).some((f: any) => f.status === 'SUBMITTED');
  const reasonOf = (payoutId: string) => fc?.excluded?.find((e: any) => e.payoutId === payoutId);
  const included = (b?.items ?? []).filter((i: any) => i.status === 'INCLUDED');
  const failedList = Object.entries(failed).map(([payoutId, r]) => ({ payoutId, reason: r.trim() }));
  const failedOk = failedList.every((f) => f.reason.length >= 3) && (!failedList.length || failedChecked);
  // Stores with an open dispute wait inside the batch: they are not marked paid until it is resolved.
  const waiting = included.filter((i: any) => i.disputed && !(i.payoutId in failed));
  const paidCount = included.length - failedList.length - waiting.length;
  const [label, tone] = (b ? BATCH_STATUS[b.status] : undefined) ?? [b?.status ?? '', 'gray' as const];
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Finanzas'), href: '/admin/finanzas' }, { label: t('Pagos por lote'), href: '/admin/finanzas/lotes' }, { label: b?.number ?? '…' }]}
        title={b ? t('Lote {n}', { n: b.number }) : t('Lote de pagos')}
        description={b ? `${methodLabel(b.method)} · ${b.currency} · ${t('Creado el {d}', { d: fmtDate(b.createdAt) })}` : undefined}
        actions={b && ['OPEN', 'SENT'].includes(b.status) ? (
          <>
            <Button variant="secondary" onClick={download} loading={busy === 'file'}><Download /> {fc?.files?.length > 1 ? t('Descargar {n} archivos', { n: fc.files.length }) : t('Descargar archivo')}</Button>
            {b.status === 'OPEN' && <Button onClick={() => { setReference(''); setSendFiles(pendingFiles.map((f: any) => f.id)); setDialog('send'); }} disabled={!ex || !pendingFiles.length}
              title={!ex ? t('Descarga primero los archivos y súbelos al banco.') : undefined}><Send /> {t('Marcar como enviado')}</Button>}
            {b.status === 'SENT' && <Button onClick={() => { setReference(b.bankReference ?? ''); setFailed({}); setFailedChecked(false); setDialog('settle'); }}><CheckCircle2 /> {t('Registrar resultado del banco')}</Button>}
            {b.status === 'OPEN' && ex && pendingFiles.length > 0 && !anySubmitted && <Button variant="ghost" onClick={() => { setReason(''); setNotUploaded(false); setVoidFile(null); setDialog('void'); }}><FileX /> {t('Anular archivos')}</Button>}
            {b.status === 'OPEN' && !ex && <Button variant="ghost" onClick={() => { setReason(''); setDialog('cancel'); }}><Ban /> {t('Cancelar lote')}</Button>}
          </>
        ) : undefined} />
      {q.isLoading ? <PageLoader /> : q.error || !b ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="grid gap-5">
          {open && fc && (
            <Card data-payout-files>
              <CardHeader icon={<FileText />} title={t('Archivos para el banco')}
                subtitle={ex ? t('Archivos emitidos (versión {r}). Cada descarga devuelve exactamente estos archivos. Marca como enviado solo los que subiste al banco.', { r: ex.revision })
                  : fc.ready ? t('Todos los retiros entran en un archivo. Se descarga uno por cada país de las cuentas.')
                  : t('Hay retiros que no entran en ningún archivo. Corrige sus datos o quítalos del lote: hasta entonces no se pueden descargar los archivos.')} />
              {ex ? (
                <ul className="grid gap-2 px-5 pb-4 text-sm" data-export-files>
                  {ex.files.map((f: any) => {
                    const [fl, ft] = EXPORT_FILE_STATUS[f.status] ?? [f.status, 'gray' as const];
                    return (
                      <li key={f.id} className={`flex flex-wrap items-center gap-2 ${f.status === 'VOIDED' ? 'opacity-60' : ''}`}>
                        <Badge tone="blue">{t(FILE_FORMAT_SHORT[f.format] ?? f.format)}</Badge>
                        <span className="font-mono text-xs">{f.filename}</span>
                        <span className="text-muted">· {t('{n} retiros', { n: f.count })} · {money(f.total, b.currency)}</span>
                        <Badge tone={ft}>{t(fl)}</Badge>
                        <span className="text-xs text-muted" title={f.sha256}>SHA-256 {String(f.sha256).slice(0, 12)}…{f.bankFileId ? ` · ID ${f.bankFileId}` : ''}</span>
                        {f.status === 'PENDING' && anySubmitted && (
                          <Button size="sm" variant="ghost" onClick={() => { setReason(''); setNotUploaded(false); setVoidFile(f.id); setDialog('void'); }}><FileX /> {t('Anular este archivo')}</Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
              <ul className="grid gap-2 px-5 pb-4 text-sm">
                {fc.files.map((f: any) => (
                  <li key={`${f.format}:${f.country}`} className="flex flex-wrap items-center gap-2">
                    <Badge tone="blue">{t(FILE_FORMAT_SHORT[f.format] ?? f.format)}</Badge>
                    <span>{f.country ? t('Cuentas de {c}', { c: f.country }) : methodLabel(b.method)}</span>
                    <span className="text-muted">· {t('{n} retiros', { n: f.count })} · {money(f.total, b.currency)}</span>
                  </li>
                ))}
                {fc.errors.map((e: any) => (
                  <li key={`${e.format}:${e.country}`} className="flex items-start gap-2 text-red-600">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                    <span>{t('{f} para {c}: faltan datos de tu empresa en Admin → Pagos por lote ({m}). {n} retiros esperan.', {
                      f: t(FILE_FORMAT_SHORT[e.format] ?? e.format), c: e.country ?? methodLabel(b.method), m: e.missing.map((x: string) => t(SETUP_FIELD[x] ?? x)).join(', '), n: e.payouts })}</span>
                  </li>
                ))}
              </ul>
              )}
            </Card>
          )}
          <Card>
            <CardHeader title={<span className="flex items-center gap-2">{money(b.total, b.currency)} <Badge tone={tone}>{t(label)}</Badge>{b.oversize && <Badge tone="amber">{t('Supera el monto máximo')}</Badge>}</span>}
              subtitle={b.status === 'OPEN' ? t('1. Descarga los archivos y súbelos a tu banco o a PayPal. 2. Marca el lote como enviado. 3. Cuando el banco confirme, registra el resultado.')
                : b.status === 'SENT' ? t('Enviado el {d}. Cuando el banco confirme, registra el resultado: los retiros no marcados como rechazados quedan pagados.', { d: fmtDate(b.sentAt) })
                : b.status === 'COMPLETED' ? t('Completado el {d}.', { d: fmtDate(b.completedAt) })
                : t('Cancelado el {d}: {r}', { d: fmtDate(b.cancelledAt), r: b.cancelReason ?? '' })} />
            {b.fileDownloadedAt && <p className="px-5 pb-3 text-xs text-muted">{t('Archivo descargado por última vez el {d}.', { d: fmtDate(b.fileDownloadedAt) })}{b.bankReference ? ` · ${t('Referencia bancaria')}: ${b.bankReference}` : ''}</p>}
            {b.items.length ? (
              <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Retiro')}</th><th>{t('Tienda')}</th><th>{t('Destino')}</th><th>{t('Estado')}</th><th className="text-right">{t('Monto')}</th><th className="pr-5" /></tr></thead>
                <tbody className="divide-y divide-line">{b.items.map((i: any) => {
                  const [il, it] = ITEM_STATUS[i.status] ?? [i.status, 'gray' as const];
                  return (
                    <tr key={i.payoutId} className={i.status === 'REMOVED' ? 'opacity-60' : undefined}>
                      <td className="px-5 py-3 font-mono">{i.number}</td>
                      <td><Link className="font-semibold hover:underline" href={`/admin/vendedores/${i.sellerId}`}>{i.seller}</Link></td>
                      <td className="text-muted">{i.accountLabel}{i.accountLast4 ? ` **** ${i.accountLast4}` : ''}{i.accountCountry ? ` · ${i.accountCountry}` : ''}</td>
                      <td><Badge tone={it}>{t(il)}</Badge>{i.failureReason && <span className="block text-xs text-red-600">{i.failureReason}</span>}
                        {i.status === 'INCLUDED' && reasonOf(i.payoutId) && <span className="block text-xs text-red-600">{t('Fuera del archivo')}: {t(EXCLUDED_REASON[reasonOf(i.payoutId).reason] ?? reasonOf(i.payoutId).reason)}</span>}
                        {b.status === 'SENT' && i.disputed && <span className="block text-xs text-amber-700">{t('Bloqueado: la tienda tiene una disputa abierta')}</span>}</td>
                      <td className="text-right tabular-nums">{money(i.amount, b.currency)}</td>
                      <td className="pr-5 text-right">{b.status === 'OPEN' && !ex && i.status === 'INCLUDED' && (
                        <Button size="sm" variant="ghost" loading={busy === i.payoutId} aria-label={t('Quitar del lote')}
                          onClick={() => run(i.payoutId, () => post(`/admin/payout-batches/${id}/items/${i.payoutId}/remove`, {}), t('Retiro quitado del lote.'))}><X /></Button>
                      )}</td>
                    </tr>
                  );
                })}</tbody></table></div>
            ) : <Empty title={t('El lote no tiene retiros.')} />}
          </Card>
        </div>
      )}
      <Dialog open={dialog === 'send'} onOpenChange={(o) => !o && setDialog(null)} title={t('Marcar el lote como enviado')}
        description={t('Marca solo los archivos que ya subiste al banco o a PayPal. Sus retiros pasan a «En proceso»; el lote queda enviado cuando todos sus archivos lo estén.')}
        footer={<><Button variant="secondary" onClick={() => setDialog(null)}>{t('Cancelar')}</Button><Button loading={busy === 'send'} disabled={!sendFiles.length}
          onClick={() => run('send', () => post(`/admin/payout-batches/${id}/send`, { exportId: ex?.id, fileIds: sendFiles, ...(reference.trim() ? { bankReference: reference.trim() } : {}) }), t('Archivos marcados como enviados.'))}>{t('Confirmar')}</Button></>}>
        <div className="grid gap-3">
          <ul className="grid gap-2">{pendingFiles.map((f: any) => (
            <li key={f.id} className="rounded-xl border border-line p-3 text-sm">
              <Checkbox checked={sendFiles.includes(f.id)} label={`${f.filename} · ${t('{n} retiros', { n: f.count })} · ${money(f.total, b?.currency)}`}
                onChange={(v) => setSendFiles((x) => (v ? [...x, f.id] : x.filter((y) => y !== f.id)))} />
            </li>
          ))}</ul>
          <Field label={t('Referencia bancaria')} hint={t('Opcional: número del archivo o del lote en tu banco.')}><Input rule="reference" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        </div>
      </Dialog>
      <Dialog open={dialog === 'void'} onOpenChange={(o) => !o && setDialog(null)} title={voidFile ? t('Anular este archivo') : t('Anular los archivos descargados')}
        description={voidFile ? t('Úsalo solo si este archivo NO se subió al banco. Sus retiros salen del lote y vuelven a la lista de pendientes.')
          : t('Úsalo solo si NINGÚN archivo se subió al banco. Los retiros siguen en el lote: podrás corregir, quitar retiros, cancelar o descargar archivos nuevos.')}
        footer={<><Button variant="secondary" onClick={() => setDialog(null)}>{t('Volver')}</Button><Button variant="dangerSolid" loading={busy === 'void'} disabled={reason.trim().length < 10 || !notUploaded}
          onClick={() => run('void', () => post(`/admin/payout-batches/${id}/exports/${ex?.id}/void`, { reason: reason.trim(), notUploaded: true, ...(voidFile ? { fileId: voidFile } : {}) }), t('Archivos anulados.'))}>{t('Anular')}</Button></>}>
        <div className="grid gap-3">
          <Field label={t('Motivo')} required hint={t('Al menos 10 caracteres.')}><Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Checkbox checked={notUploaded} onChange={setNotUploaded} label={t('Confirmo que no subí este archivo al banco ni lo voy a subir.')} />
        </div>
      </Dialog>
      <Dialog open={dialog === 'settle'} onOpenChange={(o) => !o && setDialog(null)} size="lg" title={t('Registrar el resultado del banco')}
        description={t('Marca solo los retiros que el banco rechazó, con el motivo: su dinero vuelve al saldo de la tienda. Los demás quedan pagados y cada tienda recibe un aviso.')}
        footer={<><Button variant="secondary" onClick={() => setDialog(null)}>{t('Cancelar')}</Button><Button loading={busy === 'settle'} disabled={!failedOk || paidCount + failedList.length === 0}
          onClick={() => run('settle', () => post(`/admin/payout-batches/${id}/settle`, { ...(reference.trim() ? { bankReference: reference.trim() } : {}), failed: failedList, ...(failedList.length ? { failedConfirmed: true } : {}) }), waiting.length ? t('Resultado registrado. Retiros aún bloqueados por una disputa: {n}. El lote sigue abierto hasta registrarlos.', { n: waiting.length }) : t('Resultado registrado.'))}>
          {t('Confirmar: {p} pagados, {f} rechazados', { p: paidCount, f: failedList.length })}</Button></>}>
        <div className="grid gap-3">
          {waiting.length > 0 && (
            <div className="grid gap-1 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
              <p className="font-semibold">{t('Estos retiros quedan bloqueados y no se marcan como pagados, porque su tienda tiene una disputa, contracargo o reembolso abierto:')}</p>
              <ul className="list-disc pl-5">{waiting.map((i: any) => <li key={i.payoutId}>{i.number} · {i.seller} · {money(i.amount, b?.currency)}</li>)}</ul>
              <p>{t('Los demás se registran ahora. No hagas otra transferencia a esas tiendas: cuando la disputa se resuelva, vuelve a este lote y registra su resultado.')}{' '}
                <Link href="/admin/incidencias-pago" className="font-semibold underline">{t('Ver las disputas')}</Link></p>
            </div>
          )}
          <Field label={t('Referencia bancaria')}><Input rule="reference" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <ul className="grid gap-2">{included.map((i: any) => (
            <li key={i.payoutId} className="rounded-xl border border-line p-3 text-sm">
              <Checkbox checked={i.payoutId in failed} label={`${t('Rechazado')}: ${i.number} · ${i.seller} · ${money(i.amount, b?.currency)}`}
                onChange={(v) => { setFailedChecked(false); setFailed((f) => { const n = { ...f }; if (v) n[i.payoutId] = ''; else delete n[i.payoutId]; return n; }); }} />
              {i.payoutId in failed && <Input className="mt-2" placeholder={t('Motivo del rechazo')} maxLength={300} value={failed[i.payoutId]} onChange={(e) => setFailed((f) => ({ ...f, [i.payoutId]: e.target.value }))} />}
            </li>
          ))}</ul>
          {failedList.length > 0 && (
            <div className="grid gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
              <p>{t('Si una transferencia rechazada sí salió, la tienda cobraría dos veces. Revisa el movimiento en el banco antes de confirmar.')}</p>
              <Checkbox checked={failedChecked} onChange={setFailedChecked} label={t('Revisé la cuenta de la empresa: las transferencias rechazadas no salieron o el banco devolvió el dinero.')} />
            </div>
          )}
        </div>
      </Dialog>
      <Dialog open={dialog === 'cancel'} onOpenChange={(o) => !o && setDialog(null)} title={t('Cancelar el lote')}
        description={t('Los retiros vuelven a la lista de pendientes y podrás incluirlos en otro lote.')}
        footer={<><Button variant="secondary" onClick={() => setDialog(null)}>{t('Volver')}</Button><Button variant="dangerSolid" loading={busy === 'cancel'} disabled={reason.trim().length < 10}
          onClick={() => run('cancel', () => post(`/admin/payout-batches/${id}/cancel`, { reason: reason.trim() }), t('Lote cancelado.'))}>{t('Cancelar lote')}</Button></>}>
        <Field label={t('Motivo')} required hint={t('Al menos 10 caracteres.')}><Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
