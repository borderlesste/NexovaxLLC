'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChartLine } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDateTime, fmtDay, fmtTime, num } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { Empty, Pills, Spinner } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { amount, RESOURCE, type Resource, type ResourceCode } from './capacity-labels';

const TABS: ResourceCode[] = ['MEMORY', 'CPU', 'DB_CONNECTIONS', 'EMAILS_DAY', 'DB_SIZE', 'STORAGE'];
const BRAND = '#0a6cf5';
const RED = '#dc2626';

/** Use of one resource over time against its limit, with a mark where the server restarted by itself. */
export function CapacityChart({ resources }: { resources: Resource[] }) {
  const [metric, setMetric] = useState<ResourceCode>('MEMORY');
  const [days, setDays] = useState<'1' | '7' | '30'>('7');
  const q = useQuery({
    queryKey: ['admin-capacity-history', metric, days],
    queryFn: () => get<{ points: { at: string; used: number }[]; restarts: string[] }>(`/admin/capacity/history?metric=${metric}&days=${days}`),
    refetchInterval: 5 * 60_000,
  });
  const limit = resources.find((r) => r.code === metric)?.limit ?? null;
  // The processor is shown as a percentage of what the server has.
  const cpu = metric === 'CPU';
  const scale = (v: number) => (cpu ? (limit ? (v / limit) * 100 : 0) : v);
  const top = limit === null ? null : scale(limit);
  const label = (v: number) => (cpu ? `${num(Math.round(v))} %` : amount(metric, v));
  const rows = (q.data?.points ?? []).map((p) => ({ at: new Date(p.at).getTime(), v: scale(p.used) }));
  const high = Math.max(top ?? 0, ...rows.map((r) => r.v), 0.001);
  const restarts = metric === 'MEMORY' || cpu ? (q.data?.restarts ?? []).map((r) => new Date(r).getTime()) : [];
  // One tick per day at midnight, or the time when there is less than a day and a half to show.
  const [from, to] = [rows[0]?.at ?? 0, rows.at(-1)?.at ?? 0];
  const byDay = to - from > 36 * 3600_000;
  const midnights: number[] = [];
  if (byDay) for (const d = new Date(new Date(from).setHours(24, 0, 0, 0)); d.getTime() <= to; d.setDate(d.getDate() + 1)) midnights.push(d.getTime());
  const step = Math.ceil(midnights.length / 7);
  const tick = (v: number) => (byDay ? fmtDay(new Date(v)) : fmtTime(new Date(v)));
  // The word «Reinicio» goes on the side of the line that has room.
  const lastRestart = restarts.at(-1) ?? 0;
  const left = to > from && (lastRestart - from) / (to - from) > 0.65;
  return (
    <Card>
      <CardHeader title={t('Uso en el tiempo')} subtitle={days === '1' ? t('El valor más alto de cada cuarto de hora') : days === '7' ? t('El valor más alto de cada hora') : t('El valor más alto de cada 4 horas')}
        action={<Pills value={days} onChange={setDays} options={[{ value: '1', label: '24 h' }, { value: '7', label: t('7 días') }, { value: '30', label: t('30 días') }]} />} />
      <div className="p-5">
        <Pills value={metric} onChange={setMetric} options={TABS.map((x) => ({ value: x, label: t(RESOURCE[x].short) }))} />
        <div className="mt-4 h-[260px] xl:h-[300px]">
          {queryFailed(q) ? <QueryError q={q} className="" /> : q.isLoading ? <div className="grid h-full place-items-center"><Spinner /></div> : rows.length < 2 ? (
            <Empty icon={<ChartLine />} title={t('Todavía no hay mediciones')} description={t('El servidor se mide cada 5 minutos y el espacio y los correos, cada hora. La gráfica aparece con las primeras.')} />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="g-capacity" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={BRAND} stopOpacity={0.18} /><stop offset="100%" stopColor={BRAND} stopOpacity={0.02} /></linearGradient>
                </defs>
                <CartesianGrid stroke="#e9eef6" vertical={false} />
                <XAxis dataKey="at" type="number" scale="time" domain={['dataMin', 'dataMax']} ticks={byDay ? midnights.filter((_, i) => i % step === 0) : undefined} tickFormatter={tick} tickLine={false} axisLine={false} minTickGap={48} />
                <YAxis domain={[0, high * 1.02]} ticks={[0, 0.25, 0.5, 0.75, 1].map((f) => f * high)} tickFormatter={label} tickLine={false} axisLine={false} width={68} />
                <Tooltip formatter={(v: any) => [label(Number(v)), t(RESOURCE[metric].short)]} labelFormatter={(v: any) => fmtDateTime(new Date(Number(v)))} contentStyle={{ borderRadius: 12, border: '1px solid #e3e8f0' }} />
                <Area type="linear" dataKey="v" stroke={BRAND} strokeWidth={2} fill="url(#g-capacity)" dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
                {top !== null && <ReferenceLine y={top} stroke="#5f6b7d" strokeWidth={1.5} strokeDasharray="6 4" label={{ value: t('Límite: {a}', { a: label(top) }), position: 'insideTopRight', dy: -18, fontSize: 11, fontWeight: 600, fill: '#334155' }} />}
                {restarts.map((r, i) => <ReferenceLine key={r} x={r} stroke={RED} strokeWidth={1.5} label={i === restarts.length - 1 ? { value: t('Reinicio'), position: left ? 'insideBottomRight' : 'insideTopLeft', dy: left ? -4 : 4, fontSize: 11, fontWeight: 600, fill: RED } : undefined} />)}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </Card>
  );
}
