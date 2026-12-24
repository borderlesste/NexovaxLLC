'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ChevronRight, Clock, Undo2, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, del, errorMessage, get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDate, money, num } from '@/lib/utils';
import { hubReasonText, hubStatus } from '@/lib/hubs';
import { HubForm } from '@/components/hubs/hub-form';
import { HubMoneyLink } from '@/components/hubs/hub-money';
import { WeekHoursList } from '@/components/week-hours';
import { cityLine } from '@/components/shop/geo-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div><dt className="text-muted">{label}</dt><dd className="break-words font-semibold">{children}</dd></div>
);

/** Data of the point, the same for an application and for an approved Hub. */
function PointData({ p }: { p: any }) {
  return (
    <>
      <Row label={t('Dirección')}>{p.addressLine}, {p.sector}<br /><span className="font-normal text-muted">{cityLine(p)}{p.reference ? ` · ${p.reference}` : ''}</span></Row>
      <Row label={t('Responsable del punto')}>{p.contactName}<br /><span className="font-normal text-muted">{p.phone}</span></Row>
      <Row label={t('Capacidad')}>{t('{n} paquetes', { n: num(p.capacityPackages) })}</Row>
      <div><dt className="text-muted">{t('Horario del punto')}</dt><dd className="max-w-64"><WeekHoursList value={p.hours} /></dd></div>
    </>
  );
}

function HubCard({ hub }: { hub: any }) {
  const [label, tone] = hubStatus(hub.status);
  // Fails while the API or its tables are older than the site: then there are no packages to show yet.
  const panel = useQuery({ queryKey: ['my-hub-packages'], queryFn: () => get('/me/hub/packages'), retry: false }).data;
  const pending = panel ? panel.coming.length + panel.stored.length + panel.returning.length : 0;
  return (
    <Card data-hub-card>
      <CardHeader icon={<Warehouse />} title={`${hub.name} · ${hub.number}`} subtitle={t('Aprobado el {d}', { d: fmtDate(hub.approvedAt) })} action={<Badge tone={tone}>{label}</Badge>} />
      <div className="space-y-4 p-5 text-sm">
        {hub.status === 'SUSPENDED' && <p className="rounded-lg bg-amber-50 p-3 text-amber-800"><b>{t('Tu Hub está suspendido: no se le asignarán paquetes.')}</b> {hub.statusReason}</p>}
        {hub.status === 'ACTIVE' && !panel?.receiving && <p className="rounded-lg bg-emerald-50 p-3 text-emerald-800">{t('Tu punto está aprobado. Todavía no recibirás paquetes: te avisaremos cuando empiece la operación en tu zona.')}</p>}
        <dl className="grid gap-4 sm:grid-cols-2">
          <PointData p={hub} />
          <Row label={t('Valor máximo por paquete')}>{money(hub.maxPackageValue, hub.currency)}</Row>
          <Row label={t('Valor máximo guardado a la vez')}>{money(hub.maxHeldValue, hub.currency)}</Row>
        </dl>
        {panel ? (
          <div className="flex flex-wrap gap-2"><Button asChild><Link href="/cuenta/hub/paquetes" data-hub-open>{pending ? t('Paquetes de tu Hub ({n})', { n: pending }) : t('Paquetes y datos de tu punto')} <ChevronRight /></Link></Button><HubMoneyLink /></div>
        ) : <p className="text-xs text-muted">{t('Para cambiar algún dato, escríbenos desde Mis reportes.')}</p>}
      </div>
    </Card>
  );
}

/** Mi cuenta → Punto Hub: apply to run a pickup point, answer the corrections asked for and see the result. */
export default function MyHubPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['my-hub'], queryFn: () => get('/me/hub'), retry: false });
  const [again, setAgain] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <PageLoader />;
  // 404: the site is newer than the API.
  if (q.isError && !q.data && !(q.error instanceof ApiError && q.error.status === 404)) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data;
  const app = d?.application;
  const hub = d?.hub;
  const sent = (r: any) => { qc.setQueryData(['my-hub'], r); setAgain(false); window.scrollTo({ top: 0 }); };
  const cancel = async () => {
    setBusy(true);
    try {
      sent(await del('/me/hub/application'));
      setWithdraw(false);
      toast.success(t('Solicitud retirada. Borramos tus fotos y documentos.'));
    } catch (e) { toast.error(errorMessage(e)); q.refetch(); } finally { setBusy(false); }
  };
  const working = hub && hub.status !== 'CLOSED';
  const correcting = app?.status === 'CHANGES_REQUESTED';
  const pending = app?.status === 'PENDING';
  const rejected = !working && app?.status === 'REJECTED';
  const canApply = d?.open && !working && !pending && !correcting;
  return (
    <div className="space-y-5" data-my-hub>
      <div>
        <h1 className="text-3xl font-extrabold">{t('Punto Hub')}</h1>
        <p className="text-muted">{t('Un Hub es un negocio de confianza que recibe, guarda y entrega paquetes de NexovaX a sus vecinos, siempre dentro del mismo país.')}</p>
      </div>
      {working && <HubCard hub={hub} />}
      {!working && hub?.status === 'CLOSED' && <div className="space-y-3 rounded-xl bg-surface p-4 text-sm"><p><b>{t('Tu Hub {a} está cerrado.', { a: hub.number })}</b> {hub.statusReason}</p><HubMoneyLink /></div>}
      {pending && (
        <Card data-hub-pending>
          <CardHeader icon={<Clock />} title={app.pointName} subtitle={t('Enviada el {d}', { d: fmtDate(app.submittedAt) })} action={<Badge tone="amber">{t('En revisión')}</Badge>} />
          <div className="space-y-4 p-5 text-sm">
            <p className="rounded-lg bg-amber-50 p-3 text-amber-800">{t('Nuestro equipo está comprobando los datos y puede llamarte al {p}. Te avisaremos por correo cuando haya una decisión.', { p: app.phone })}</p>
            <dl className="grid gap-4 sm:grid-cols-2"><PointData p={app} /></dl>
            <Button variant="secondary" onClick={() => setWithdraw(true)}><Undo2 /> {t('Retirar solicitud')}</Button>
          </div>
        </Card>
      )}
      {correcting && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900" data-hub-correct>
          <AlertCircle className="size-5 shrink-0" />
          <div className="min-w-0 flex-1"><p className="font-bold">{t('Tu solicitud necesita una corrección')}</p><p>{hubReasonText(app.reason, app.note)}</p><p className="mt-1">{t('Corrige lo que haga falta y vuelve a enviarla. Tus fotos siguen aquí.')}</p></div>
          <Button size="sm" variant="secondary" onClick={() => setWithdraw(true)}><Undo2 /> {t('Retirar solicitud')}</Button>
        </div>
      )}
      {rejected && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800" data-hub-rejected>
          <p className="font-bold">{t('Tu solicitud no fue aprobada ({d}).', { d: fmtDate(app.reviewedAt) })}</p>
          <p>{hubReasonText(app.reason, app.note)}</p>
          {canApply && !again && <Button className="mt-3" variant="secondary" onClick={() => setAgain(true)}>{t('Enviar una nueva solicitud')}</Button>}
        </div>
      )}
      {(correcting || (canApply && (!rejected || again))) && <HubForm key={`${app?.id}:${app?.status}`} data={d} onSent={sent} onStale={() => q.refetch()} />}
      {!working && !pending && !correcting && !d?.open && <Card><Empty icon={<Warehouse />} title={t('Ahora mismo no se aceptan solicitudes de Hub')} description={t('Cuando abramos nuevas zonas podrás solicitarlo desde aquí.')} /></Card>}
      <Dialog open={withdraw} onOpenChange={setWithdraw} size="sm" title={t('¿Retirar la solicitud?')} description={t('Borraremos las fotos y los documentos que enviaste. Podrás solicitarlo de nuevo mientras sigan abiertas las solicitudes.')}
        footer={<><Button variant="secondary" onClick={() => setWithdraw(false)}>{t('Volver')}</Button><Button variant="dangerSolid" onClick={cancel} loading={busy}>{t('Retirar solicitud')}</Button></>}>
        <p className="text-sm text-muted">{app?.pointName}</p>
      </Dialog>
    </div>
  );
}
