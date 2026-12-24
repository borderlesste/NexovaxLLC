'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Database, FileText, Warehouse } from 'lucide-react';
import { ApiError, get } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { fmtDateTime, money, num } from '@/lib/utils';
import { hubApplicationStatus, hubReasonText, hubStatus } from '@/lib/hubs';
import { HubSettings } from '@/components/hubs/hub-settings';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Empty, PageLoader, Pills, Segmented } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

type Tab = 'applications' | 'hubs' | 'settings';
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

/** Admin → Hubs (administrators only): applications to run a pickup point, approved Hubs and the rules of the program. */
export default function AdminHubsPage() {
  const [tab, setTab] = useState<Tab>('applications');
  const q = useQuery({ queryKey: ['admin-hubs-overview'], queryFn: () => get('/admin/hubs/overview') });
  const d = q.data;
  const oldApi = q.error instanceof ApiError && q.error.status === 404;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Hubs') }]} title={t('Hubs')} description={t('Puntos que reciben, guardan y entregan paquetes dentro de su país. En esta etapa solo se registran y aprueban: todavía no reciben paquetes.')} />
      {q.isLoading ? <PageLoader /> : oldApi || d?.ready === false ? (
        <Card data-hubs-not-ready><Empty icon={<Database />} title={t('Falta un paso para activar los Hubs')} description={oldApi
          ? t('La API todavía no tiene esta sección. Ejecuta la migración de los Hubs en Supabase y luego haz el Manual Deploy en Render.')
          : t('Ejecuta en Supabase la migración 20261224030000 (Hubs) y recarga esta página en un minuto.')} /></Card>
      ) : queryFailed(q) ? <QueryError q={q} /> : (
        <>
          {!d.program.applicationCountries.length && tab !== 'settings' && (
            <p className="mb-5 rounded-xl border border-line bg-white p-4 text-sm text-muted" data-hubs-closed>{t('Las solicitudes están cerradas: nadie puede enviarlas hasta que marques un país en Ajustes.')}</p>
          )}
          <Card className={tab === 'settings' ? 'mb-5' : undefined}>
            <Segmented className="px-3" value={tab} onChange={setTab} options={[
              { value: 'applications', label: t('Solicitudes'), count: d.counts.pending },
              { value: 'hubs', label: t('Hubs aprobados'), count: d.counts.active },
              { value: 'settings', label: t('Ajustes') },
            ]} />
            {tab === 'applications' ? <Applications /> : tab === 'hubs' ? <Hubs /> : null}
          </Card>
          {tab === 'settings' && <HubSettings overview={d} />}
        </>
      )}
    </>
  );
}
