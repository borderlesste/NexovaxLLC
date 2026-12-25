'use client';
import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ClipboardCheck, ExternalLink, FileText, History, Lock, Pencil, Save, Scale, ShieldAlert, Undo2, UserRound, Warehouse, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, fetchBlobUrl, get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { countryName, t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { fmtDate, fmtDateTime, money, num } from '@/lib/utils';
import { HUB_CHANGE_REASONS, HUB_REJECT_REASONS, hubApplicationStatus, hubCheckLabel, hubEventLabel, hubAddressLine, hubFileLabel, hubReasonLabel, hubReasonText, hubStatus } from '@/lib/hubs';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { HubMoneyPanel } from '@/components/hubs/hub-money-admin';
import { HubDataForm } from '@/components/hubs/hub-data-form';
import { WeekHoursList } from '@/components/week-hours';
import { cityLine } from '@/components/shop/geo-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Checkbox, Dialog, Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

type Action = 'APPROVE' | 'CHANGES' | 'REJECT' | 'LIMITS' | 'SUSPEND' | 'REACTIVATE' | 'CLOSE';

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div><dt className="text-muted">{label}</dt><dd className="break-words font-semibold">{children}</dd></div>
);

/** Opened only on request: each view of a file is recorded. */
function DocumentFile({ applicationId, file }: { applicationId: string; file: any }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isImage = file.mime.startsWith('image/');
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const open = async () => {
    setBusy(true);
    try {
      const u = await fetchBlobUrl(`/admin/hubs/applications/${applicationId}/files/${file.id}`);
      setUrl(u);
      if (!isImage) window.open(u, '_blank', 'noopener');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-line p-3" data-hub-file={file.kind}>
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><FileText className="size-4 text-muted" /> {hubFileLabel(file.kind)} <span className="text-xs font-normal text-muted">{(file.size / 1024 / 1024).toFixed(1)} MB</span></p>
      {url && isImage ? <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt={hubFileLabel(file.kind)} className="max-h-[420px] w-full rounded-lg bg-surface object-contain" /></a>
        : <Button variant="secondary" size="sm" onClick={open} loading={busy}><ExternalLink /> {isImage ? t('Ver foto') : t('Abrir PDF')}</Button>}
      {file.purgeAfter && <p className="mt-2 text-xs text-muted">{t('Se borrará el {d}.', { d: fmtDate(file.purgeAfter) })}</p>}
    </div>
  );
}

/** What the system found by itself; it decides nothing. */
function Signals({ s }: { s: any }) {
  const groups = [
    [t('Mismo teléfono en otra cuenta'), s.samePhone], [t('Misma foto o documento en otra cuenta'), s.samePhoto], [t('Misma conexión a internet que otra cuenta'), s.sameIp], [t('Otras solicitudes de esta persona'), s.previous],
  ].filter(([, rows]) => rows.length) as [string, any[]][];
  return (
    <Card data-hub-signals>
      <CardHeader icon={<ShieldAlert />} title={t('Señales para investigar')} subtitle={t('Coincidencias que encontró el sistema. No prueban nada por sí solas.')} />
      <div className="space-y-3 p-5 text-sm">
        {!groups.length && !s.stores.length && <p className="text-muted">{t('Sin coincidencias.')}</p>}
        {groups.map(([label, rows]) => (
          <div key={label}><p className="font-semibold">{label}</p>
            <ul>{rows.map((r) => <li key={r.id}><Link className="text-brand-700 hover:underline" href={`/admin/hubs/${r.id}`}>{r.pointName} · {r.city}</Link> <span className="text-muted">({hubApplicationStatus(r.status)[0]})</span></li>)}</ul></div>
        ))}
        {s.stores.map((x: any) => (
          <p key={x.id}>{t('Tiene una tienda:')} <Link className="font-semibold text-brand-700 hover:underline" href={`/admin/vendedores/${x.id}`}>{x.store}</Link>{x.identityVerified ? <span className="text-muted"> · {t('Identidad verificada')}</span> : null}</p>
        ))}
      </div>
    </Card>
  );
}

function Review({ r, onSaved }: { r: any; onSaved: (d: any) => void }) {
  const [checks, setChecks] = useState<string[]>(() => r.requiredChecks.filter((k: string) => r.checks[k]));
  const [note, setNote] = useState(r.internalNote ?? '');
  const [busy, setBusy] = useState(false);
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      onSaved(await put(`/admin/hubs/applications/${r.id}/review`, { submission: r.submissions, checks, internalNote: note.trim() || undefined }));
      toast.success(t('Comprobaciones guardadas.'));
      done?.();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const dirty = note.trim() !== (r.internalNote ?? '').trim() || r.requiredChecks.some((k: string) => !!r.checks[k] !== checks.includes(k));
  useUnsavedChanges({ dirty, where: [t('Investigación')], save });
  return (
    <Card data-hub-review>
      <CardHeader icon={<ClipboardCheck />} title={t('Investigación')} subtitle={t('Marca lo que ya confirmaste y guárdalo. Hace falta todo para poder aprobar.')} />
      <div className="space-y-3 p-5">
        {r.requiredChecks.map((k: string) => (
          <Checkbox key={k} className="flex items-start" checked={checks.includes(k)} onChange={(on) => setChecks((s) => (on ? [...s, k] : s.filter((x) => x !== k)))} label={hubCheckLabel(k)} />
        ))}
        <Field label={t('Nota interna')} hint={t('(la persona no la ve)')}><Textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Button variant="secondary" onClick={() => save()} loading={busy} data-hub-review-save><Save /> {t('Guardar')}</Button>
      </div>
    </Card>
  );
}

/** Admin → Hubs → one application, and the Hub it became once approved. */
export default function HubApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const { me } = useAuth();
  const key = ['admin-hub-application', id];
  const q = useQuery({ queryKey: key, queryFn: () => get(`/admin/hubs/applications/${id}`) });
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [limits, setLimits] = useState({ maxPackageValue: '', maxHeldValue: '' });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} />;
  const r = q.data;
  const hub = r.hub;
  const saved = (d: any) => {
    qc.setQueryData(key, d);
    for (const k of ['admin-hubs-overview', 'admin-hub-applications', 'admin-hubs', 'admin-attention']) qc.invalidateQueries({ queryKey: [k] });
  };
  const start = (a: Action) => {
    setReason(''); setNote('');
    const l = hub ?? r.proposedLimits;
    setLimits({ maxPackageValue: Number(l.maxPackageValue).toFixed(2), maxHeldValue: Number(l.maxHeldValue).toFixed(2) });
    setAction(a);
  };
  const values = { maxPackageValue: Number(limits.maxPackageValue), maxHeldValue: Number(limits.maxHeldValue) };
  const run = async () => {
    setBusy(true);
    try {
      const text = note.trim() || undefined;
      saved(action === 'APPROVE' ? await post(`/admin/hubs/applications/${id}/decision`, { decision: action, submission: r.submissions, ...values })
        : action === 'CHANGES' || action === 'REJECT' ? await post(`/admin/hubs/applications/${id}/decision`, { decision: action, submission: r.submissions, reason, note: text })
        : action === 'LIMITS' ? await put(`/admin/hubs/${hub.id}/limits`, values)
        : await post(`/admin/hubs/${hub.id}/status`, { action, reason: text }));
      toast.success({ APPROVE: t('Hub aprobado.'), CHANGES: t('Le pedimos la corrección por correo.'), REJECT: t('Solicitud rechazada.'), LIMITS: t('Límites guardados.'), SUSPEND: t('Hub suspendido.'), REACTIVATE: t('Hub reactivado.'), CLOSE: t('Hub cerrado.') }[action!]);
      setAction(null);
    } catch (e) {
      toast.error(errorMessage(e));
      q.refetch();
    } finally { setBusy(false); }
  };
  const saveData = async (v: any) => {
    setBusy(true);
    try {
      saved(await put(`/admin/hubs/${hub.id}/data`, v));
      setEditing(false);
      toast.success(t('Datos guardados.'));
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const own = me?.id === r.applicant.id;
  const pending = r.status === 'PENDING' && !own;
  const checked = r.requiredChecks.every((k: string) => r.checks[k]);
  const [appLabel, appTone] = hubApplicationStatus(r.status);
  const dialog = action && {
    APPROVE: { title: t('Aprobar Hub'), description: t('Empieza con un límite bajo. Podrás subirlo cuando gane confianza. La persona recibe la aprobación y los límites por correo.'), button: t('Aprobar') },
    CHANGES: { title: t('Pedir una corrección'), description: t('La solicitud vuelve a la persona con sus datos y fotos: corrige lo que le digas y la envía otra vez.'), button: t('Pedir corrección') },
    REJECT: { title: t('Rechazar solicitud'), description: t('La persona recibe el motivo por correo. Sus fotos y documentos se borrarán. Podrá enviar una nueva solicitud.'), button: t('Rechazar') },
    LIMITS: { title: t('Cambiar los límites'), description: t('Valen desde ahora para los paquetes nuevos.'), button: t('Guardar') },
    SUSPEND: { title: t('Suspender Hub'), description: t('No se le asignarán paquetes hasta que lo reactives. La persona recibe el motivo por correo.'), button: t('Suspender') },
    REACTIVATE: { title: t('Reactivar Hub'), description: t('Vuelve a estar activo con los mismos límites. La persona recibe un correo.'), button: t('Reactivar') },
    CLOSE: { title: t('Cerrar Hub'), description: t('No se puede deshacer: para volver tendría que enviar una nueva solicitud. La persona recibe el motivo por correo.'), button: t('Cerrar Hub') },
  }[action];
  const withLimits = action === 'APPROVE' || action === 'LIMITS';
  const withReason = action === 'CHANGES' || action === 'REJECT';
  const ready = withLimits ? values.maxPackageValue > 0 && values.maxHeldValue >= values.maxPackageValue
    : withReason ? !!reason && (action === 'REJECT' && reason !== 'OTHER' ? true : !!note.trim())
    : action === 'REACTIVATE' || !!note.trim();
  return (
    <>
      <PageHeader crumbs={[{ label: t('Hubs') }, hub ? { label: t('Hubs aprobados'), href: '/admin/hubs/hubs-aprobados' } : { label: t('Solicitudes'), href: '/admin/hubs/solicitudes' }, { label: r.pointName }]} title={r.pointName}
        description={`${cityLine(r)} · ${t('Enviada el {d}', { d: fmtDateTime(r.submittedAt) })}`}
        actions={pending ? <>
          <Button variant="danger" onClick={() => start('REJECT')} data-hub-reject><X /> {t('Rechazar')}</Button>
          <Button variant="secondary" onClick={() => start('CHANGES')} data-hub-changes><Undo2 /> {t('Pedir corrección')}</Button>
          <Button onClick={() => start('APPROVE')} disabled={!checked || r.applicant.status !== 'ACTIVE'} title={checked ? undefined : t('Completa y guarda las comprobaciones antes de aprobar.')} data-hub-approve><Check /> {t('Aprobar')}</Button>
        </> : undefined} />
      {own && <p className="mb-5 flex gap-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-800"><AlertTriangle className="size-4 shrink-0" /> {t('Es tu propia solicitud: tiene que revisarla otro administrador.')}</p>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          {hub && (
            <Card data-hub-state>
              <CardHeader icon={<Warehouse />} title={`${hub.name} · ${hub.number}`} subtitle={t('Aprobado el {d}', { d: fmtDate(hub.approvedAt) })} action={<Badge tone={hubStatus(hub.status)[1]}>{hubStatus(hub.status)[0]}</Badge>} />
              <div className="space-y-4 p-5 text-sm">
                {hub.statusReason && <p className="rounded-lg bg-surface p-3"><b>{t('Motivo')}:</b> {hub.statusReason}</p>}
                <dl className="grid gap-4 sm:grid-cols-2">
                  <Row label={t('Valor máximo por paquete')}>{money(hub.maxPackageValue, hub.currency)}</Row>
                  <Row label={t('Valor máximo guardado a la vez')}>{money(hub.maxHeldValue, hub.currency)}</Row>
                  <Row label={t('Dirección')}>{hubAddressLine(hub)}{hub.reference && <span className="block font-normal text-muted">{hub.reference}</span>}</Row>
                  <Row label={t('Responsable del punto')}>{hub.contactName}<br /><a className="text-brand-700 hover:underline" href={`tel:${hub.phone}`}>{hub.phone}</a></Row>
                  <Row label={t('Capacidad')}>{hub.load ? t('{a} de {b} paquetes', { a: num(hub.load.packages), b: num(hub.capacityPackages) }) : t('{n} paquetes', { n: num(hub.capacityPackages) })}{!!hub.load?.packages && <span className="block font-normal text-muted">{money(hub.load.value, hub.currency)}</span>}</Row>
                  <div><dt className="text-muted">{t('Horario del punto')}</dt><dd className="max-w-64"><WeekHoursList value={hub.hours} /></dd></div>
                </dl>
                {hub.status !== 'CLOSED' && !own && (
                  <div className="flex flex-wrap gap-2">
                    {hub.load && <Button size="sm" variant="secondary" onClick={() => setEditing(true)} data-hub-edit><Pencil /> {t('Editar datos')}</Button>}
                    <Button size="sm" variant="secondary" onClick={() => start('LIMITS')} data-hub-limits>{t('Cambiar los límites')}</Button>
                    {hub.status === 'ACTIVE' ? <Button size="sm" variant="danger" onClick={() => start('SUSPEND')}>{t('Suspender')}</Button> : <Button size="sm" onClick={() => start('REACTIVATE')}>{t('Reactivar')}</Button>}
                    <Button size="sm" variant="ghost" onClick={() => start('CLOSE')}>{t('Cerrar Hub')}</Button>
                  </div>
                )}
              </div>
            </Card>
          )}
          {hub && <HubMoneyPanel hub={hub} own={own} />}
          <Card>
            <CardHeader icon={<Warehouse />} title={t('Datos declarados')} action={<Badge tone={appTone}>{appLabel}</Badge>} />
            <dl className="grid gap-4 p-5 text-sm sm:grid-cols-2">
              <Row label={t('Dirección')}>{r.addressLine}, {r.sector}<br /><span className="font-normal text-muted">{cityLine(r)}</span>{r.reference && <><br /><span className="font-normal text-muted">{r.reference}</span></>}
                <br /><a className="text-xs font-semibold text-brand-700 hover:underline" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([r.addressLine, r.sector, r.city, r.region, countryName(r.countryCode)].filter(Boolean).join(', '))}`}>{t('Buscar en el mapa')}</a></Row>
              <Row label={t('Responsable del punto')}>{r.contactName}<br /><a className="text-brand-700 hover:underline" href={`tel:${r.phone}`}>{r.phone}</a></Row>
              <Row label={t('Capacidad')}>{t('{n} paquetes', { n: num(r.capacityPackages) })}</Row>
              <div><dt className="text-muted">{t('Horario del punto')}</dt><dd className="max-w-64"><WeekHoursList value={r.hours} /></dd></div>
              {r.reviewedAt && <Row label={t('Revisión')}>{t('Revisada el {d} por {who}', { d: fmtDateTime(r.reviewedAt), who: r.reviewer ?? '—' })}{hubReasonText(r.reason, r.note) && <><br /><span className="font-normal">{hubReasonText(r.reason, r.note)}</span></>}</Row>}
            </dl>
          </Card>
          <Card>
            <CardHeader icon={<Lock />} title={t('Fotos y documentos')} subtitle={t('Solo los administradores los ven. Cada archivo que abras queda registrado.')} />
            <div className="grid gap-3 p-5 md:grid-cols-2">
              {r.files.length ? r.files.map((f: any) => <DocumentFile key={f.id} applicationId={r.id} file={f} />) : <div className="md:col-span-2"><Empty icon={<FileText />} title={t('Sin archivos')} description={r.filesDeleted ? t('Ya se borraron.') : undefined} /></div>}
            </div>
          </Card>
          <Card data-hub-declarations>
            <CardHeader icon={<Scale />} title={t('Declaración aceptada')} subtitle={t('El texto exacto que aceptó, en su idioma. No se puede modificar.')} />
            <ul className="divide-y divide-line text-sm">
              {r.declarations.map((d: any) => (
                <li key={d.submission} className="space-y-1 px-5 py-4">
                  <p>«{d.text}»</p>
                  <p className="text-xs text-muted">{t('Envío n.º {n}', { n: d.submission })} · {fmtDateTime(d.acceptedAt)} · {d.locale.toUpperCase()}{d.ip ? ` · IP ${d.ip}` : ''}</p>
                  <p className="break-all text-[11px] text-muted">SHA-256 {d.hash}</p>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <div className="space-y-5">
          {pending ? <Review key={r.submissions} r={r} onSaved={saved} /> : r.internalNote && <Card className="p-5 text-sm"><b>{t('Nota interna')}</b><p className="whitespace-pre-line text-muted">{r.internalNote}</p></Card>}
          <Card>
            <CardHeader icon={<UserRound />} title={t('Cuenta')} />
            <dl className="space-y-3 p-5 text-sm">
              <Row label={t('Nombre')}>{r.applicant.name}</Row>
              <Row label={t('Correo')}>{r.applicant.email} <span className="font-normal text-muted">· {r.applicant.emailVerified ? t('Confirmado') : t('Sin confirmar')}</span></Row>
              <Row label={t('Cuenta creada')}>{fmtDate(r.applicant.since)}</Row>
              {r.applicant.status !== 'ACTIVE' && <p className="rounded-lg bg-red-50 p-3 text-red-700">{t('La cuenta de esta persona no está activa.')}</p>}
            </dl>
          </Card>
          <Signals s={r.signals} />
          <Card>
            <CardHeader icon={<History />} title={t('Historial')} subtitle={t('Quién abrió cada archivo y cada decisión.')} />
            <ul className="max-h-80 divide-y divide-line overflow-y-auto text-sm">
              {r.events.map((e: any, i: number) => (
                <li key={i} className="flex justify-between gap-3 px-5 py-2">
                  <span>{hubEventLabel(e.action, e.details)}{e.action === 'MONEY' && e.details?.amount ? <span className="text-muted"> · {money(e.details.amount, r.currency)}</span> : null}{e.details?.maxPackageValue ? <span className="text-muted"> · {money(e.details.maxPackageValue, r.currency)} / {money(e.details.maxHeldValue, r.currency)}</span> : null}{e.actor ? <span className="text-muted"> · {e.actor}</span> : null}</span>
                  <span className="shrink-0 text-xs text-muted">{fmtDateTime(e.at)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      {editing && hub && (
        <Dialog open onOpenChange={setEditing} size="lg" title={t('Editar datos')} description={t('El cambio vale para los pedidos nuevos. La dirección no se puede cambiar mientras el Hub tenga paquetes.')}>
          <HubDataForm hub={hub} full busy={busy} onSave={saveData} />
        </Dialog>
      )}
      <Dialog open={!!dialog} onOpenChange={(o) => !o && setAction(null)} title={dialog?.title ?? ''} description={dialog?.description}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('Cancelar')}</Button>
          <Button variant={['REJECT', 'SUSPEND', 'CLOSE'].includes(action ?? '') ? 'dangerSolid' : 'primary'} onClick={run} loading={busy} disabled={!ready} data-hub-confirm>{dialog?.button}</Button></>}>
        <div className="space-y-4">
          {withLimits && (
            <>
              <Field label={t('Valor máximo por paquete')} hint={`(${r.currency})`} required><Input rule="money" value={limits.maxPackageValue} onChange={(e) => setLimits((s) => ({ ...s, maxPackageValue: e.target.value }))} /></Field>
              <Field label={t('Valor máximo guardado a la vez')} hint={`(${r.currency})`} required><Input rule="money" value={limits.maxHeldValue} onChange={(e) => setLimits((s) => ({ ...s, maxHeldValue: e.target.value }))} /></Field>
            </>
          )}
          {withReason && (
            <Field label={t('Motivo')} required>
              <Select value={reason} onChange={(e) => setReason(e.target.value)} data-hub-reason>
                <option value="">{t('Elige un motivo')}</option>
                {(action === 'CHANGES' ? HUB_CHANGE_REASONS : HUB_REJECT_REASONS).map((c) => <option key={c} value={c}>{hubReasonLabel(c)}</option>)}
              </Select>
            </Field>
          )}
          {!withLimits && action !== 'REACTIVATE' && (
            <Field label={action === 'CHANGES' ? t('Qué tiene que corregir') : action === 'REJECT' ? t('Detalle para la persona') : t('Motivo')} required={action !== 'REJECT' || reason === 'OTHER'}>
              <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('La persona leerá este texto tal como lo escribas.')} />
            </Field>
          )}
          {action === 'REACTIVATE' && <p className="text-sm text-muted">{hub?.name} · {hub?.number}</p>}
        </div>
      </Dialog>
    </>
  );
}
