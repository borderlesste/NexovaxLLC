'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, FileText, Package, Warehouse } from 'lucide-react';
import { get } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { fmtDateTime, money, num } from '@/lib/utils';
import { hubApplicationStatus, hubAttentionLabel, hubDay, hubPackageStatus, hubReasonText, hubSizeLabel, hubStatus } from '@/lib/hubs';
import { Badge } from '@/components/ui/badge';
import { Empty, PageLoader, Pills } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';
import { QueryError, queryFailed } from '@/components/ui/query-error';

const APPLICATIONS = ['PENDING', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
const HUBS = ['ACTIVE', 'SUSPENDED', 'CLOSED'];

/** Admin → Hubs → Solicitudes: applications to run a pickup point. */
export function HubApplications() {
  const pageSize = useSellerStatsRows().adminListRows;
  const [status, setStatus] = useState('PENDING');
  const q = useQuery({ queryKey: ['admin-hub-applications', status], queryFn: () => get<any[]>(`/admin/hubs/applications?status=${status}`) });
  return (
    <>
      <div className="px-5 pt-4"><Pills value={status} onChange={setStatus} options={APPLICATIONS.map((s) => ({ value: s, label: hubApplicationStatus(s)[0] }))} /></div>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.length ? (
        <PagedList always items={q.data} pageSize={pageSize} resetKey={status} label="solicitudes">{(rows) => <ul className="mt-4 divide-y divide-line border-t border-line">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/admin/hubs/${r.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface">
                <Warehouse className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-[70%] flex-1 sm:min-w-0">
                  <p className="font-bold">{r.pointName} <span className="font-normal text-muted">· {r.city}, {countryName(r.countryCode)}</span></p>
                  <p className="text-sm text-muted">{r.applicant} · <FileText className="inline size-3.5" /> {r.files}{r.submissions > 1 ? ` · ${t('Envío n.º {n}', { n: r.submissions })}` : ''}</p>
                  {['CHANGES_REQUESTED', 'REJECTED'].includes(r.status) && <p className="text-xs text-red-600">{hubReasonText(r.reason, r.note)}</p>}
                </div>
                <div className="pl-8 text-xs text-muted sm:pl-0 sm:text-right">
                  <p>{t('Enviada el {d}', { d: fmtDateTime(r.submittedAt) })}</p>
                  {r.reviewedAt && <p>{t('Revisada el {d} por {who}', { d: fmtDateTime(r.reviewedAt), who: r.reviewer ?? '—' })}</p>}
                </div>
                <ChevronRight className="size-4 text-muted max-sm:hidden" />
              </Link>
            </li>
          ))}
        </ul>}</PagedList>
      ) : <Empty icon={<Warehouse />} title={status === 'PENDING' ? t('No hay solicitudes pendientes') : t('No hay solicitudes')} />}
    </>
  );
}

/** Admin → Hubs → Hubs aprobados. */
export function ApprovedHubs() {
  const pageSize = useSellerStatsRows().adminListRows;
  const [status, setStatus] = useState('ACTIVE');
  const q = useQuery({ queryKey: ['admin-hubs', status], queryFn: () => get<any[]>(`/admin/hubs?status=${status}`) });
  return (
    <>
      <div className="px-5 pt-4"><Pills value={status} onChange={setStatus} options={HUBS.map((s) => ({ value: s, label: hubStatus(s)[0] }))} /></div>
      {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : q.data?.length ? (
        <PagedList always items={q.data} pageSize={pageSize} resetKey={status} label="Hubs">{(rows) => <ul className="mt-4 divide-y divide-line border-t border-line">
          {rows.map((h) => (
            <li key={h.id}>
              <Link href={`/admin/hubs/${h.applicationId}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface">
                <Warehouse className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-[70%] flex-1 sm:min-w-0">
                  <p className="font-bold">{h.name} <span className="font-normal text-muted">· {h.number}</span></p>
                  <p className="text-sm text-muted">{h.city}, {countryName(h.countryCode)} · {h.contactName} · {h.phone}</p>
                </div>
                <div className="pl-8 text-xs text-muted sm:pl-0 sm:text-right">
                  <p>{t('Por paquete: {a}', { a: money(h.maxPackageValue, h.currency) })}</p>
                  <p>{t('Guardado a la vez: {a}', { a: money(h.maxHeldValue, h.currency) })}</p>
                  <p>{t('{n} paquetes', { n: num(h.capacityPackages) })}</p>
                </div>
                <Badge tone={hubStatus(h.status)[1]}>{hubStatus(h.status)[0]}</Badge>
                <ChevronRight className="size-4 text-muted max-sm:hidden" />
              </Link>
            </li>
          ))}
        </ul>}</PagedList>
      ) : <Empty icon={<Warehouse />} title={t('No hay Hubs en este estado')} />}
    </>
  );
}

type Filter = 'ATTENTION' | 'COMING' | 'STORED' | 'DONE';

/** Admin → Hubs → Paquetes: boxes on their way, stored or finished; the ones that need the team come first. */
export function HubPackages() {
  const pageSize = useSellerStatsRows().adminListRows;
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
        <PagedList<any> always items={q.data.packages} pageSize={pageSize} resetKey={filter} label="paquetes">{(rows) => <ul className="mt-4 divide-y divide-line border-t border-line">
          {rows.map((k: any) => (
            <li key={k.id}>
              <Link href={`/admin/hubs/paquetes/${k.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 hover:bg-surface" data-hub-package-row>
                <Package className="size-5 shrink-0 text-brand-600" />
                <div className="min-w-[70%] flex-1 sm:min-w-0">
                  <p className="font-bold"><span className="font-mono tracking-wider">{k.boxCode}</span> <span className="font-normal text-muted">· {k.hub.name}</span></p>
                  <p className="text-sm text-muted">{k.orderNumber} · {k.store} · {k.recipient} · {hubSizeLabel(k.size)}</p>
                  {k.reasons.length > 0 && <p className="flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3.5" /> {k.reasons.map(hubAttentionLabel).join(' · ')}</p>}
                </div>
                <div className="pl-8 text-xs text-muted sm:pl-0 sm:text-right">
                  <p>{money(k.value, k.currency)}</p>
                  {k.closedAt ? <p>{fmtDateTime(k.closedAt)}</p> : k.status === 'AT_HUB' ? <p>{t('Hasta el {d}', { d: hubDay(k.deadline, k.hub.countryCode) })}</p> : k.sentAt ? <p>{t('Enviado el {d}', { d: fmtDateTime(k.sentAt) })}</p> : null}
                </div>
                <Badge tone={hubPackageStatus(k.status)[1]}>{hubPackageStatus(k.status)[0]}</Badge>
                <ChevronRight className="size-4 text-muted max-sm:hidden" />
              </Link>
            </li>
          ))}
        </ul>}</PagedList>
      ) : <Empty icon={<Package />} title={filter === 'ATTENTION' ? t('Ningún paquete necesita revisión') : t('No hay paquetes')} />}
    </>
  );
}
