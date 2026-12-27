'use client';
import Link from 'next/link';
import { use, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarPlus, History, KeyRound, Package, PackageCheck, PackageX, Undo2, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDateTime, money } from '@/lib/utils';
import { hubAddressLine, hubAttentionLabel, hubDay, hubPackageEventLabel, hubPackageStatus, hubSizeLabel } from '@/lib/hubs';
import { HubPackageMoney } from '@/components/hubs/hub-money-admin';
import { HubPhotoButton } from '@/components/hubs/hub-photo';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { WeekHoursList } from '@/components/week-hours';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Dialog, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

type Action = 'UNLOCK' | 'DELIVER' | 'EXTEND' | 'SEND_BACK' | 'CONFIRM_RETURN' | 'LOST';

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div><dt className="text-muted">{label}</dt><dd className="break-words font-semibold">{children}</dd></div>
);
const roleName = (r: string) => ({ SYSTEM: t('Sistema'), ADMIN: t('Administración'), SELLER: t('Tienda'), HUB: t('Hub') })[r] ?? r;

/** Admin → Hubs → one package: everything that happened to it and what only the team can do. */
export default function HubPackagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const key = ['admin-hub-package', id];
  const q = useQuery({ queryKey: key, queryFn: () => get(`/admin/hub-packages/${id}`) });
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [days, setDays] = useState('');
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return <QueryError q={q} />;
  const k = q.data;
  const [label, tone] = hubPackageStatus(k.status);
  const can = (a: Action) =>
    ({ UNLOCK: k.locked, DELIVER: k.status === 'AT_HUB', EXTEND: ['AT_HUB', 'TO_RETURN'].includes(k.status), SEND_BACK: k.status === 'AT_HUB', CONFIRM_RETURN: k.status === 'TO_RETURN', LOST: ['SENT', 'AT_HUB', 'TO_RETURN'].includes(k.status) })[a];
  const actions: [Action, string, React.ReactNode, string][] = [
    ['UNLOCK', t('Desbloquear'), <KeyRound key="i" />, t('Se crea un código nuevo, que aparece en el pedido de quien debe recogerlo, y los intentos vuelven a cero. Antes, habla con el Hub y con esa persona.')],
    ['EXTEND', k.status === 'TO_RETURN' ? t('Volver a esperar al comprador') : t('Ampliar el plazo'), <CalendarPlus key="i" />, t('El plazo se cuenta desde hoy. Si el paquete ya iba a volver a la tienda, el comprador recibe un código nuevo.')],
    ['DELIVER', t('Confirmar la entrega sin código'), <PackageCheck key="i" />, t('Solo si comprobaste que el comprador ya tiene el paquete. El pedido queda como entregado y no se puede deshacer.')],
    ['SEND_BACK', t('Devolver a la tienda'), <Undo2 key="i" />, t('El código del comprador deja de servir y la tienda recibe uno para recogerlo en el Hub.')],
    ['CONFIRM_RETURN', t('Confirmar que la tienda lo recogió'), <Undo2 key="i" />, t('Úsalo si la tienda ya tiene el paquete y no se pudo registrar con su código.')],
    ['LOST', t('Marcar como perdido'), <PackageX key="i" />, k.money === undefined || k.money === null ? t('No se puede deshacer. No reembolsa al comprador: ese pago hay que resolverlo aparte.') : t('No se puede deshacer. Después devuélvele el dinero al comprador desde esta misma página.')],
  ];
  const chosen = actions.find(([a]) => a === action);
  const refreshLists = () => { for (const x of ['admin-hub-packages', 'admin-hubs-overview', 'admin-hub-money', 'admin-attention', 'admin-order']) void qc.invalidateQueries({ queryKey: [x] }); };
  const run = async () => {
    setBusy(true);
    try {
      qc.setQueryData(key, await post(`/admin/hub-packages/${id}/action`, { action, note: note.trim() || undefined, ...(action === 'EXTEND' ? { days: Number(days) } : {}) }));
      refreshLists();
      toast.success(t('Paquete actualizado.'));
      setAction(null);
    } catch (e) {
      toast.error(errorMessage(e));
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };
  const start = (a: Action) => { setNote(''); setDays(String(k.storageDays)); setAction(a); };
  const ready = (action === 'UNLOCK' || !!note.trim()) && (action !== 'EXTEND' || Number(days) > 0);
  const available = actions.filter(([a]) => can(a));
  return (
    <>
      <PageHeader crumbs={[{ label: t('Hubs') }, { label: t('Paquetes'), href: '/admin/hubs/paquetes' }, { label: k.boxCode }]} title={t('Paquete {code}', { code: k.boxCode })} description={`${k.store} · ${k.hub.name}`} actions={<Badge tone={tone}>{label}</Badge>} />
      {k.reasons.length > 0 && <p className="mb-5 flex gap-2 rounded-xl bg-amber-50 p-4 text-sm font-semibold text-amber-800"><AlertTriangle className="size-4 shrink-0" /> {k.reasons.map(hubAttentionLabel).join(' · ')}</p>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card>
            <CardHeader icon={<Package />} title={t('Datos del paquete')} />
            <dl className="grid gap-4 p-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <Row label={t('Pedido')}><Link href={`/admin/pedidos/${k.orderId}`} className="text-brand-700 hover:underline">{k.orderNumber}</Link></Row>
              <Row label={t('Quien lo recibe')}>{k.recipient}</Row>
              <Row label={t('Tienda')}>{k.store}</Row>
              <Row label={t('Tamaño')}>{hubSizeLabel(k.size)}{k.size !== k.declaredSize && <span className="block text-xs font-normal text-amber-700">{t('La tienda declaró {size}.', { size: hubSizeLabel(k.declaredSize).toLowerCase() })}</span>}</Row>
              <Row label={t('Valor de los productos')}>{money(k.value, k.currency)}</Row>
              <Row label={t('Tarifa del Hub')}>{money(k.fee, k.currency)}</Row>
              <Row label={t('Enviado')}>{fmtDateTime(k.sentAt)}</Row>
              <Row label={t('Recibido en el Hub')}>{fmtDateTime(k.receivedAt)}</Row>
              <Row label={t('Plazo para retirarlo')}>{hubDay(k.deadline, k.place.countryCode)}</Row>
              {k.closedAt && <Row label={t('Terminado')}>{fmtDateTime(k.closedAt)}</Row>}
              {k.attempts > 0 && <Row label={t('Códigos incorrectos')}>{k.attempts}</Row>}
            </dl>
            {(k.conditionNote || k.note) && (
              <div className="space-y-2 px-5 pb-5 text-sm">
                {k.conditionNote && <p className="rounded-lg bg-amber-50 p-3 text-amber-800"><b>{t('El Hub anotó un daño en la caja:')}</b> {k.conditionNote}</p>}
                {k.note && <p className="rounded-lg bg-surface p-3"><b>{t('Nota interna')}:</b> {k.note}</p>}
              </div>
            )}
            {k.files.length > 0 && <div className="flex flex-wrap gap-2 border-t border-line px-5 py-4">{k.files.map((f: any) => <HubPhotoButton key={f.id} path={`/admin/hub-packages/${id}/files/${f.id}`} kind={f.kind} at={f.at} />)}</div>}
          </Card>
          <Card>
            <CardHeader icon={<History />} title={t('Historial')} subtitle={t('Cada paso, con quién lo hizo y cuándo. No se puede modificar.')} />
            <ul className="divide-y divide-line text-sm" data-hub-package-events>
              {k.events.map((e: any, i: number) => (
                <li key={i} className="flex justify-between gap-3 px-5 py-2.5">
                  <span>{hubPackageEventLabel(e.action)}{e.details?.attempt ? ` (${e.details.attempt})` : ''}{e.details?.days ? ` · ${t('{n} días', { n: e.details.days })}` : ''} <span className="text-muted">· {[roleName(e.role), e.actor].filter(Boolean).join(' · ')}</span>{e.details?.note && <span className="block text-xs text-muted">«{e.details.note}»</span>}</span>
                  <span className="shrink-0 text-xs text-muted">{fmtDateTime(e.at)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <div className="space-y-5">
          <Card data-hub-package-actions>
            <CardHeader icon={<PackageCheck />} title={t('Resolver')} subtitle={t('Todo lo que hagas queda en el registro con tu nombre.')} />
            <div className="grid gap-2 p-5">
              {available.map(([a, text, icon]) => <Button key={a} variant={a === 'LOST' ? 'danger' : a === 'UNLOCK' ? 'primary' : 'secondary'} onClick={() => start(a)} data-hub-action={a}>{icon} {text}</Button>)}
              {!available.length && <p className="text-sm text-muted">{t('No hay nada que resolver en este paquete.')}</p>}
            </div>
          </Card>
          {k.money && <HubPackageMoney k={k} onChanged={(d) => { if (d) qc.setQueryData(key, d); else void q.refetch(); refreshLists(); }} />}
          <Card>
            <CardHeader icon={<Warehouse />} title={`${k.hub.name} · ${k.hub.number}`} />
            <dl className="space-y-3 p-5 text-sm">
              <Row label={t('Dirección')}>{hubAddressLine(k.place)}{k.place.reference && <span className="block font-normal text-muted">{k.place.reference}</span>}</Row>
              <Row label={t('Responsable del punto')}>{k.place.contactName}<br /><a className="text-brand-700 hover:underline" href={`tel:${k.place.phone}`}>{k.place.phone}</a></Row>
              <div><dt className="text-muted">{t('Horario del punto')}</dt><dd className="max-w-64"><WeekHoursList value={k.place.hours} /></dd></div>
            </dl>
          </Card>
        </div>
      </div>
      <Dialog open={!!chosen} onOpenChange={(o) => !o && setAction(null)} title={chosen?.[1] ?? ''} description={chosen?.[3]}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('Cancelar')}</Button><Button variant={action === 'LOST' ? 'dangerSolid' : 'primary'} onClick={run} loading={busy} disabled={!ready} data-hub-action-confirm>{t('Confirmar')}</Button></>}>
        <div className="space-y-4">
          {action === 'EXTEND' && <Field label={t('Días desde hoy')} required><Input rule="integer" value={days} onChange={(e) => setDays(e.target.value)} /></Field>}
          <Field label={t('Motivo')} required={action !== 'UNLOCK'} hint={t('(solo lo ve el equipo)')}><Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
      </Dialog>
    </>
  );
}
