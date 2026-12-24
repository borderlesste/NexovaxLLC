'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Database, FileText, Package, Warehouse } from 'lucide-react';
import { ApiError, get } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { fmtDateTime, money, num } from '@/lib/utils';
import { hubApplicationStatus, hubAttentionLabel, hubDay, hubPackageStatus, hubReasonText, hubSizeLabel, hubStatus } from '@/lib/hubs';
import { HubDeliverySettings } from '@/components/hubs/hub-delivery-settings';
import { HubPayments } from '@/components/hubs/hub-money-admin';
import { HubMoneySettings } from '@/components/hubs/hub-money-settings';
import { HubPilot } from '@/components/hubs/hub-pilot';
import { HubSettings } from '@/components/hubs/hub-settings';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Empty, PageLoader, Pills, Segmented } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

const TABS = ['applications', 'hubs', 'packages', 'money', 'pilot', 'settings'] as const;
type Tab = (typeof TABS)[number];
const APPLICATIONS = ['PENDING', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
const HUBS = ['ACTIVE', 'SUSPENDED', 'CLOSED'];

function Applications() {
  const [status, setStatus] = useState('PENDING');
  const q = useQuery({ queryKey: ['admin-hub-applications', status], queryFn: () => get<any[]>(`/admin/hubs/applications?status=${status}`) });
  return (
    <>
      <div className="px-5 pt-4"><Pills value={status} onChange={setStatus} options={APPLICATIONS.map((s) => ({ value: s, label: hubApplicationStatus(s)[0] }))} /></div>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.length ? (
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {q.data.map((r) => (
            <li key={r.id}>
              <Link href={`/admin/hubs/${r.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface">
                <Warehouse className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{r.pointName} <span className="font-normal text-muted">· {r.city}, {countryName(r.countryCode)}</span></p>
                  <p className="text-sm text-muted">{r.applicant} · <FileText className="inline size-3.5" /> {r.files}{r.submissions > 1 ? ` · ${t('Envío n.º {n}', { n: r.submissions })}` : ''}</p>
                  {['CHANGES_REQUESTED', 'REJECTED'].includes(r.status) && <p className="text-xs text-red-600">{hubReasonText(r.reason, r.note)}</p>}
                </div>
                <div className="text-right text-xs text-muted">
                  <p>{t('Enviada el {d}', { d: fmtDateTime(r.submittedAt) })}</p>
                  {r.reviewedAt && <p>{t('Revisada el {d} por {who}', { d: fmtDateTime(r.reviewedAt), who: r.reviewer ?? '—' })}</p>}
                </div>
                <ChevronRight className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      ) : <Empty icon={<Warehouse />} title={status === 'PENDING' ? t('No hay solicitudes pendientes') : t('No hay solicitudes')} />}
    </>
  );
}

function Hubs() {
  const [status, setStatus] = useState('ACTIVE');
  const q = useQuery({ queryKey: ['admin-hubs', status], queryFn: () => get<any[]>(`/admin/hubs?status=${status}`) });
  return (
    <>
      <div className="px-5 pt-4"><Pills value={status} onChange={setStatus} options={HUBS.map((s) => ({ value: s, label: hubStatus(s)[0] }))} /></div>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.length ? (
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {q.data.map((h) => (
            <li key={h.id}>
              <Link href={`/admin/hubs/${h.applicationId}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface">
                <Warehouse className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{h.name} <span className="font-normal text-muted">· {h.number}</span></p>
                  <p className="text-sm text-muted">{h.city}, {countryName(h.countryCode)} · {h.contactName} · {h.phone}</p>
                </div>
                <div className="text-right text-xs text-muted">
                  <p>{t('Por paquete: {a}', { a: money(h.maxPackageValue, h.currency) })}</p>
                  <p>{t('Guardado a la vez: {a}', { a: money(h.maxHeldValue, h.currency) })}</p>
                  <p>{t('{n} paquetes', { n: num(h.capacityPackages) })}</p>
                </div>
                <Badge tone={hubStatus(h.status)[1]}>{hubStatus(h.status)[0]}</Badge>
                <ChevronRight className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      ) : <Empty icon={<Warehouse />} title={t('No hay Hubs en este estado')} />}
    </>
  );
}

type Filter = 'ATTENTION' | 'COMING' | 'STORED' | 'DONE';

/** Boxes on their way, stored or finished; the ones that need the team come first. */
function Packages() {
  const [filter, setFilter] = useState<Filter>('ATTENTION');
  const q = useQuery({ queryKey: ['admin-hub-packages', filter], queryFn: () => get(`/admin/hub-packages?filter=${filter}`) });
  const n = q.data?.counts ?? {};
  const label = (text: string, count?: number) => (count ? `${text} (${num(count)})` : text);
  return (
    <>
      <div className="px-5 pt-4"><Pills<Filter> value={filter} onChange={setFilter} options={[
        { value: 'ATTENTION', label: label(t('Por revisar'), n.ATTENTION) }, { value: 'COMING', label: label(t('En camino'), n.COMING) }, { value: 'STORED', label: label(t('En los Hubs'), n.STORED) }, { value: 'DONE', label: t('Terminados') },
      ]} /></div>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data.packages.length ? (
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {q.data.packages.map((k: any) => (
            <li key={k.id}>
              <Link href={`/admin/hubs/paquetes/${k.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface" data-hub-package-row>
                <Package className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-0 flex-1">
                  <p className="font-bold"><span className="font-mono tracking-wider">{k.boxCode}</span> <span className="font-normal text-muted">· {k.hub.name}</span></p>
                  <p className="text-sm text-muted">{k.orderNumber} · {k.store} · {k.recipient} · {hubSizeLabel(k.size)}</p>
                  {k.reasons.length > 0 && <p className="flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3.5" /> {k.reasons.map(hubAttentionLabel).join(' · ')}</p>}
                </div>
                <div className="text-right text-xs text-muted">
                  <p>{money(k.value, k.currency)}</p>
                  {k.closedAt ? <p>{fmtDateTime(k.closedAt)}</p> : k.status === 'AT_HUB' ? <p>{t('Hasta el {d}', { d: hubDay(k.deadline, k.hub.countryCode) })}</p> : k.sentAt ? <p>{t('Enviado el {d}', { d: fmtDateTime(k.sentAt) })}</p> : null}
                </div>
                <Badge tone={hubPackageStatus(k.status)[1]}>{hubPackageStatus(k.status)[0]}</Badge>
                <ChevronRight className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      ) : <Empty icon={<Package />} title={filter === 'ATTENTION' ? t('Ningún paquete necesita revisión') : t('No hay paquetes')} />}
    </>
  );
}

/** Admin → Hubs (administrators only): applications to run a pickup point, approved Hubs and the rules of the program. */
export default function AdminHubsPage() {
  const wanted = useSearchParams().get('tab') as Tab;
  const [tab, setTab] = useState<Tab>(TABS.includes(wanted) ? wanted : 'applications');
  const q = useQuery({ queryKey: ['admin-hubs-overview'], queryFn: () => get('/admin/hubs/overview') });
  const d = q.data;
  // Missing until the API and its migration know the packages.
  const packages = d?.delivery?.ready === true;
  const moneyReady = d?.delivery?.money?.ready === true;
  // The API that knows the pilot sends its settings.
  const pilotReady = moneyReady && Array.isArray(d.delivery.settings.prepareCountries);
  const oldApi = q.error instanceof ApiError && q.error.status === 404;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Hubs') }]} title={t('Hubs')} description={t('Puntos que reciben, guardan y entregan paquetes dentro de su país.')} />
      {q.isLoading ? <PageLoader /> : oldApi || d?.ready === false ? (
        <Card data-hubs-not-ready><Empty icon={<Database />} title={t('Falta un paso para activar los Hubs')} description={oldApi
          ? t('La API todavía no tiene esta sección. Ejecuta la migración de los Hubs en Supabase y luego haz el Manual Deploy en Render.')
          : t('Ejecuta en Supabase la migración 20261224030000 (Hubs) y recarga esta página en un minuto.')} /></Card>
      ) : queryFailed(q) ? <QueryError q={q} /> : (
        <>
          {!d.program.applicationCountries.length && tab !== 'settings' && (
            <p className="mb-5 rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hubs-closed>{t('Las solicitudes están cerradas: nadie puede enviarlas hasta que marques un país en Ajustes.')}</p>
          )}
          <Card className={tab === 'settings' || tab === 'pilot' ? 'mb-5' : undefined}>
            <Segmented className="px-3" value={tab} onChange={setTab} options={[
              { value: 'applications', label: t('Solicitudes'), count: d.counts.pending },
              { value: 'hubs', label: t('Hubs aprobados'), count: d.counts.active },
              ...(packages ? [{ value: 'packages' as const, label: t('Paquetes'), count: d.delivery.attention }] : []),
              ...(moneyReady ? [{ value: 'money' as const, label: t('Pagos') }] : []),
              ...(pilotReady ? [{ value: 'pilot' as const, label: t('Piloto') }] : []),
              { value: 'settings', label: t('Ajustes') },
            ]} />
            {tab === 'applications' ? <Applications /> : tab === 'hubs' ? <Hubs /> : tab === 'packages' && packages ? <Packages /> : tab === 'money' && moneyReady ? <HubPayments /> : null}
          </Card>
          {tab === 'pilot' && pilotReady && <HubPilot overview={d} />}
          {tab === 'settings' && (
            <div className="space-y-5">
              <HubSettings overview={d} />
              {d.delivery && !packages && <p className="rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hub-delivery-not-ready>{t('Para preparar la entrega de paquetes, ejecuta en Supabase la migración 20261224050000 y recarga esta página en un minuto.')}</p>}
              {packages && d.delivery.money && (moneyReady ? <HubMoneySettings overview={d} />
                : <p className="rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hub-money-not-ready>{t('Para preparar los pagos a los Hubs, ejecuta en Supabase la migración 20261224070000 y recarga esta página en un minuto.')}</p>)}
              {packages && <HubDeliverySettings overview={d} />}
            </div>
          )}
        </>
      )}
    </>
  );
}
