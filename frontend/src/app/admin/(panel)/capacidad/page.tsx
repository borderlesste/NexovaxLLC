'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpCircle, CheckCircle2, CircleSlash, ExternalLink, Eye, HelpCircle, RefreshCw, XCircle } from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn, fmtDateTime, relative } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { CapacityChart } from '@/components/admin/capacity/capacity-chart';
import { CapacityAlerts, CapacityPlans } from '@/components/admin/capacity/capacity-settings';
import {
  amount, causeLabel, duration, notUse, pct, RESOURCE, resourceAdvice, SERVICE, serviceAdvice, STATE, subjectLabel, usage, type Advice, type CapacityEvent, type CapacityReport, type CapacityState, type Resource,
} from '@/components/admin/capacity/capacity-labels';

const ICON: Record<CapacityState, any> = { FAILING: XCircle, INCREASE: ArrowUpCircle, WATCH: Eye, OK: CheckCircle2, OFF: CircleSlash, UNKNOWN: HelpCircle };
const SOFT: Record<CapacityState, string> = {
  FAILING: 'bg-red-50 text-red-600', INCREASE: 'bg-red-50 text-red-600', WATCH: 'bg-amber-50 text-amber-700', OK: 'bg-emerald-50 text-emerald-700', OFF: 'bg-gray-100 text-gray-500', UNKNOWN: 'bg-gray-100 text-gray-500',
};
const BAR: Record<CapacityState, [track: string, fill: string]> = {
  FAILING: ['bg-red-100', 'bg-red-600'], INCREASE: ['bg-red-100', 'bg-red-600'], WATCH: ['bg-amber-100', 'bg-amber-600'], OK: ['bg-emerald-100', 'bg-emerald-600'], OFF: ['bg-gray-100', 'bg-gray-300'], UNKNOWN: ['bg-gray-100', 'bg-gray-300'],
};
const URGENCY: CapacityState[] = ['FAILING', 'INCREASE', 'WATCH'];

/** `calm`: at its limit, but paying for more is not the answer. */
function StateBadge({ state, service, calm }: { state: CapacityState; service?: boolean; calm?: boolean }) {
  const Icon = ICON[state];
  return <Badge tone={STATE[state].tone} className={state === 'FAILING' ? 'bg-red-600 text-white ring-red-600' : undefined}><Icon className="size-3.5" />{calm ? t('Al límite') : t(service ? STATE[state].service : STATE[state].label)}</Badge>;
}

function Meter({ percent, state }: { percent: number | null; state: CapacityState }) {
  const [track, fill] = BAR[state];
  return <div className={cn('my-2 h-2 overflow-hidden rounded-full', track)} aria-hidden>{percent !== null && <div className={cn('h-full rounded-full', fill)} style={{ width: `${Math.min(100, Math.max(percent, 1.5))}%` }} />}</div>;
}

/** Main figure of a resource: the highest value of the last days when that is what decides its state. */
function figure(r: Resource, days: number): { percent: number | null; what: string; detail: string } {
  if (r.used === null) return { percent: null, what: '', detail: t('No se pudo medir') };
  if (r.peak && r.limit !== null) return { percent: r.peak.percent, what: t('máximo de los últimos {n} días', { n: days }), detail: r.code === 'CPU' ? t('Ahora {a}', { a: pct(r.percent) }) : r.code === 'EMAILS_DAY' ? t('Hoy: {a}', { a: usage(r) }) : t('Ahora {a}: {b}', { a: pct(r.percent), b: usage(r) }) };
  const live = r.code === 'MEMORY' || r.code === 'CPU' || r.code === 'DB_CONNECTIONS';
  return { percent: r.percent, what: r.limit === null ? '' : live ? t('en este momento') : r.code === 'EMAILS_MONTH' ? t('del límite de este mes') : t('de lo incluido'), detail: r.code === 'CPU' ? '' : usage(r) };
}

function ResourceItem({ r, days }: { r: Resource; days: number }) {
  const L = RESOURCE[r.code];
  const f = figure(r, days);
  return (
    <div data-resource={r.code} className="border-t border-line px-5 py-4 first:border-t-0 sm:rounded-[14px] sm:border sm:bg-white sm:shadow-sm sm:first:border-t">
      <div className="flex items-center justify-between gap-3 sm:mb-3">
        <span className="hidden size-10 place-items-center rounded-xl bg-brand-50 text-brand-600 sm:grid"><L.icon className="size-5" /></span>
        <p className="text-sm font-semibold sm:hidden">{t(L.label)}</p>
        <StateBadge state={r.state} calm={notUse(r)} />
      </div>
      <p className="hidden text-sm font-semibold sm:block">{t(L.label)}</p>
      <p className="text-xl font-extrabold tracking-tight sm:text-2xl">{r.limit === null && r.used !== null ? amount(r.code, r.used) : pct(f.percent)} <span className="text-xs font-medium tracking-normal text-muted sm:block">{f.what}</span></p>
      <Meter percent={f.percent} state={r.state} />
      <p className="flex items-end justify-between gap-3 text-xs text-muted"><span>{f.detail}</span><span className="shrink-0 rounded-md border border-line px-1.5 text-[11px]">{L.provider}</span></p>
    </div>
  );
}

/** Some languages write the hour as «04:19 p.m.»: at the end of a sentence that leaves two dots. */
const oneDot = (s: string) => s.replace(/\.\.(?=\s|$)/g, '.');

function Attention({ state, name, advice, since, service, calm }: { state: CapacityState; name: string; advice: Advice; since?: string | null; service?: boolean; calm?: boolean }) {
  const Icon = ICON[state];
  const external = advice.link?.href.startsWith('http');
  return (
    <li className={cn('flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4 sm:flex-nowrap', state === 'FAILING' && 'bg-red-50/60')}>
      <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', SOFT[state])}><Icon className="size-5" /></span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="mb-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[15px] font-bold">{name}<StateBadge state={state} service={service} calm={calm} /></p>
        <p className="text-slate-600">{oneDot(`${advice.text}${since ? ` ${t('Desde el {d}.', { d: fmtDateTime(since) })}` : ''}`)}</p>
        {advice.why && <p className="mt-1"><b>{t('Por qué:')}</b> {advice.why}</p>}
        <p className="mt-1"><b>{t('Qué hacer:')}</b> {advice.todo}</p>
      </div>
      {advice.link && state !== 'WATCH' && (
        <Button asChild variant={state === 'FAILING' ? 'dangerSolid' : 'primary'} className="w-full sm:w-auto sm:self-center">
          {external ? <a href={advice.link.href} target="_blank" rel="noreferrer">{advice.link.label} <ExternalLink /></a> : <Link href={advice.link.href}>{advice.link.label}</Link>}
        </Button>
      )}
    </li>
  );
}

function eventText(e: CapacityEvent): { title: string; detail?: string } {
  const why = e.cause ? t('Motivo: {a}', { a: causeLabel(e.cause) }) : '';
  if (e.kind === 'OUTAGE') return { title: t('Corte: el servidor o la base de datos no respondieron'), detail: t('Hasta {a}', { a: duration(e.minutes ?? 0) }) };
  if (e.kind === 'START') {
    if (e.reason === 'RESTART') return { title: t('El servidor se reinició solo'), detail: [e.percent === null ? '' : t('La memoria estaba al {n} %', { n: e.percent }), why].filter(Boolean).join(' · ') || undefined };
    return { title: e.reason === 'DEPLOY' ? t('Se publicó una versión nueva') : e.reason === 'FIRST' ? t('Empezó la medición') : t('El servidor arrancó de nuevo') };
  }
  const a = subjectLabel(e.subject);
  const detail = [e.percent === null ? '' : t('Uso más alto: {n} %', { n: e.percent }), why].filter(Boolean).join(' · ') || undefined;
  if (e.to === 'FAILING') return { title: t('{a}: empezó a fallar', { a }), detail };
  if (e.from === 'FAILING') return { title: t('{a}: volvió a funcionar', { a }) };
  const s = STATE[e.to ?? 'OK'];
  return { title: t('{a} pasó a «{b}»', { a, b: t(SERVICE[e.subject] ? s.service : s.label) }), detail };
}

function History({ events }: { events: CapacityEvent[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, 5);
  return (
    <Card>
      <CardHeader title={t('Historial')} subtitle={t('Fallos y cambios de estado')} />
      {!events.length ? <p className="p-5 text-sm text-muted">{t('Todavía no hubo fallos ni cambios de estado.')}</p> : (
        <ul className="divide-y divide-line px-5 py-1">{shown.map((e) => {
          const x = eventText(e);
          return (
            <li key={e.id} className="py-3 text-sm">
              <p className={cn('font-semibold', (e.to === 'FAILING' || e.reason === 'RESTART' || e.kind === 'OUTAGE') && 'text-red-700')}>{x.title}</p>
              <p className="text-xs text-muted">{fmtDateTime(e.at)}{x.detail ? ` · ${x.detail}` : ''}</p>
            </li>
          );
        })}</ul>
      )}
      {events.length > 5 && <button onClick={() => setAll(!all)} className="w-full border-t border-line py-3 text-sm font-semibold text-brand-700 hover:bg-surface">{all ? t('Ver menos') : t('Ver todo')}</button>}
    </Card>
  );
}

function Growth({ c }: { c: CapacityReport }) {
  const g = c.growth;
  const steps = [
    { title: t('Más memoria'), now: g.memory, when: c.resources.some((r) => r.code === 'MEMORY' && notUse(r)) ? t('Todavía no: primero haz lo que dice «Qué necesita atención».') : t('Cuando la memoria llegue al {n} %', { n: c.thresholds.increasePercent }) },
    { title: t('Segundo servidor'), now: g.secondServer, when: `${t('Con el procesador sobre {n} % de media en un día.', { n: g.secondServerCpuPercent })}${g.cpuDayPercent === null ? '' : ` ${t('Hoy va en {a}.', { a: pct(g.cpuDayPercent) })}`}` },
    { title: 'Redis', now: g.cache, when: t('Con dos servidores y las conexiones de la base de datos sobre {n} %', { n: g.cacheDatabasePercent }) },
  ];
  return (
    <Card>
      <CardHeader title={t('Plan de crecimiento')} subtitle={t('El orden para gastar solo cuando haga falta')} />
      <ol className="grid gap-4 p-5">{steps.map((s, i) => (
        <li key={s.title} className="flex gap-3 text-sm">
          <span className={cn('grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold', s.now ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600')}>{i + 1}</span>
          <div><p className="font-semibold">{s.title}</p><p className={cn('text-xs', s.now ? 'font-semibold text-brand-700' : 'text-muted')}>{s.now ? t('Recomendado ahora') : s.when}</p></div>
        </li>
      ))}</ol>
    </Card>
  );
}

/**
 * Admin → Capacidad: what fails, what is healthy and what needs more resources, with what to do in plain words.
 * The API measures every 5 minutes and warns the administrators; this page only shows and advises.
 */
export default function CapacityPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-capacity'], queryFn: () => get<CapacityReport>('/admin/capacity'), refetchInterval: 60_000 });
  const [busy, setBusy] = useState(false);
  const c = q.data;
  const rerun = async () => {
    setBusy(true);
    try {
      qc.setQueryData(['admin-capacity'], await post('/admin/capacity/run', {}));
      toast.success(t('Verificación actualizada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const attention = !c ? [] : [
    ...c.services.map((s) => ({ key: s.code, state: s.state, name: subjectLabel(s.code), advice: () => serviceAdvice(s, c), since: s.since, service: true, calm: false })),
    ...c.resources.map((r) => ({ key: r.code, state: r.state, name: subjectLabel(r.code), advice: () => resourceAdvice(r, c), since: null, service: false, calm: notUse(r) })),
  ].filter((x) => URGENCY.includes(x.state)).sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state));
  const full = (c?.resources ?? []).filter((r) => r.state === 'INCREASE');
  const tiles: [CapacityState, number, string][] = !c ? [] : [['FAILING', c.counts.failing, t('Fallando')], ['INCREASE', c.counts.increase, full.length && full.every(notUse) ? t('Al límite') : t('Necesita aumento')], ['WATCH', c.counts.watch, t('Vigilar')], ['OK', c.counts.ok, t('En buen estado')]];
  return (
    <>
      <PageHeader crumbs={[{ label: t('Administración') }, { label: t('Capacidad') }]} title={t('Capacidad')} description={t('Qué falla, qué está bien y qué necesita más recursos.')}
        actionsClassName="items-center" actions={<>{c && <span className="text-xs text-muted">{t('Comprobado: {a}', { a: relative(c.checkedAt).toLowerCase() })}</span>}<Button variant="secondary" onClick={rerun} loading={busy}><RefreshCw /> {t('Comprobar de nuevo')}</Button></>} />
      {q.isLoading ? <PageLoader /> : queryFailed(q) || !c ? <QueryError q={q} className="" /> : (
        <>
          {(!c.ready || !c.enabled) && (
            <p className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"><AlertTriangle className="mt-0.5 size-5 shrink-0" />
              {!c.ready ? t('Falta ejecutar en Supabase la migración 20261227210000. Hasta entonces se ven los valores de ahora, sin historial ni avisos.') : t('La medición está apagada en «Planes y medición»: se ven los valores de ahora, sin historial nuevo ni avisos.')}</p>
          )}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">{tiles.map(([s, n, label]) => {
            const Icon = ICON[s];
            return (
              <Card key={s} className="flex items-center gap-3 p-3 sm:p-4">
                <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', n ? SOFT[s] : 'bg-slate-100 text-slate-500')}><Icon className="size-5" /></span>
                <div className="min-w-0"><p className="text-2xl font-extrabold leading-tight">{n}</p><p className="text-xs font-medium leading-tight text-muted sm:text-sm">{label}</p></div>
              </Card>
            );
          })}</div>

          <Card className="mt-5 overflow-hidden">
            <CardHeader title={t('Qué necesita atención')} subtitle={attention.length ? t('Lo más urgente primero') : undefined} />
            {attention.length ? <ul className="divide-y divide-line">{attention.map((x) => <Attention key={x.key} state={x.state} name={x.name} advice={x.advice()} since={x.since} service={x.service} calm={x.calm} />)}</ul> : (
              <p className="flex items-center gap-3 p-5 text-sm"><CheckCircle2 className="size-6 shrink-0 text-emerald-600" />{t('Todo en buen estado. No tienes que hacer nada.')}</p>
            )}
          </Card>

          <h2 className="mb-3 mt-7 text-lg font-bold">{t('Recursos')}</h2>
          <div className="card overflow-hidden sm:grid sm:grid-cols-2 sm:gap-4 sm:overflow-visible sm:border-0 sm:bg-transparent sm:shadow-none xl:grid-cols-4">{c.resources.map((r) => <ResourceItem key={r.code} r={r} days={c.thresholds.peakDays} />)}</div>

          <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <CapacityChart resources={c.resources} />
            <Card>
              <CardHeader title={t('Servicios')} subtitle={t('Si la tienda puede trabajar ahora mismo')} />
              <ul className="divide-y divide-line py-1">{c.services.map((s) => {
                const L = SERVICE[s.code];
                return (
                  <li key={s.code} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600"><L.icon className="size-4" /></span>
                    <span className="min-w-0 flex-1 font-semibold">{t(L.label)}</span>
                    <StateBadge state={s.state} service />
                  </li>
                );
              })}</ul>
            </Card>
          </div>

          <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
            <History events={c.events} />
            <CapacityAlerts />
            <Growth c={c} />
          </div>
          <CapacityPlans />
        </>
      )}
    </>
  );
}
