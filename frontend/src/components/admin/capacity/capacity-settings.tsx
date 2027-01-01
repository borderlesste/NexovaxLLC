'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDay } from '@/lib/utils';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

const at = (o: any, path: string) => path.split('.').reduce((v, k) => v?.[k], o);

/** Part of the setting platform.capacity: only its own fields are read, compared and saved (the ones the API already knows). */
function useCapacityForm(all: string[], name: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get('/admin/settings') });
  const saved = q.data?.settings?.['platform.capacity'];
  const has = (p: string) => at(saved, p) !== undefined;
  const paths = all.filter(has);
  const [v, setV] = useState<Record<string, any> | null>(null);
  const [busy, setBusy] = useState(false);
  const key = paths.join();
  useEffect(() => {
    if (saved && key) setV(Object.fromEntries(key.split(',').map((p) => [p, typeof at(saved, p) === 'boolean' ? at(saved, p) : String(at(saved, p) ?? '')])));
  }, [saved, key]);
  const value = (x: any) => (typeof x === 'boolean' ? x : String(x).trim() === '' ? '' : Number(String(x).replace(',', '.')));
  const dirty = !!(v && saved) && paths.some((p) => value(v[p]) !== at(saved, p));
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      const out: any = {};
      for (const p of paths) {
        const [a, b] = p.split('.');
        if (b) out[a] = { ...out[a], [b]: value(v![p]) };
        else out[a] = value(v![p]);
      }
      await put('/admin/settings', { settings: { 'platform.capacity': out } });
      await Promise.all([qc.invalidateQueries({ queryKey: ['admin-settings'] }), qc.invalidateQueries({ queryKey: ['admin-capacity'] })]);
      toast.success(t('Configuración guardada.'));
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty, where: [name], save });
  const set = (p: string, x: any) => setV((cur) => ({ ...cur, [p]: x }));
  return { q, v, set, dirty, busy, save, has, timeZone: q.data?.settings?.['finance.period_close']?.timeZone as string | undefined };
}
type Form = ReturnType<typeof useCapacityForm>;

function Num({ f, path, suffix, className }: { f: Form; path: string; suffix?: string; className?: string }) {
  return <Input inputMode="decimal" className={className} suffix={suffix} value={f.v?.[path] ?? ''} onChange={(e) => f.set(path, e.target.value.replace(/[^\d.,]/g, ''))} />;
}

function Toggle({ f, path, title, hint }: { f: Form; path: string; title: string; hint?: string }) {
  if (!f.has(path)) return null;
  return (
    <div className="flex items-start justify-between gap-4">
      <div><p className="text-sm font-semibold">{title}</p>{hint && <p className="text-xs text-muted">{hint}</p>}</div>
      <Switch checked={!!f.v?.[path]} onCheckedChange={(x) => f.set(path, x)} />
    </div>
  );
}

const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const hour = (h: number) => fmtDay(new Date(2026, 0, 1, h), { hour: 'numeric', minute: '2-digit' });

/** Day and hour of the weekly e-mail, in the panel's time zone. */
function WeeklyWhen({ f }: { f: Form }) {
  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        <Select aria-label={t('Día del resumen semanal')} value={f.v?.weeklyDay ?? ''} onChange={(e) => f.set('weeklyDay', e.target.value)}>{WEEKDAYS.map((w, i) => <option key={w} value={i + 1}>{t(w)}</option>)}</Select>
        <Select aria-label={t('Hora del resumen semanal')} value={f.v?.weeklyHour ?? ''} onChange={(e) => f.set('weeklyHour', e.target.value)}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hour(h)}</option>)}</Select>
      </div>
      {f.timeZone && <p className="mt-1.5 text-xs text-muted">{t('Zona horaria: {a}', { a: f.timeZone.replace(/_/g, ' ') })}</p>}
    </div>
  );
}

/** «Cuándo avisar»: the two percentages, the bell and one switch for each e-mail. */
export function CapacityAlerts() {
  const f = useCapacityForm(['watchPercent', 'increasePercent', 'bellAlerts', 'emailAlerts', 'emailIncrease', 'emailRecovered', 'emailWeekly', 'weeklyDay', 'weeklyHour'], t('Cuándo avisar'));
  return (
    <Card className="flex flex-col">
      <CardHeader title={t('Cuándo avisar')} subtitle={t('Tú decides los límites')} />
      {queryFailed(f.q) ? <QueryError q={f.q} /> : !f.v ? null : (
        <div className="flex flex-1 flex-col gap-4 p-5">
          {([['watchPercent', t('Vigilar desde')], ['increasePercent', t('Necesita aumento desde')]] as const).map(([p, label]) => (
            <label key={p} className="flex items-center justify-between gap-4 text-sm font-semibold">{label}<span className="w-24 shrink-0"><Num f={f} path={p} suffix="%" className="text-right" /></span></label>
          ))}
          <Toggle f={f} path="bellAlerts" title={t('Avisar en la campana')} hint={t('Cuando algo falla, vuelve a funcionar o necesita aumento.')} />
          <div className="border-t border-line pt-4">
            <h4 className="text-sm font-bold">{t('Avisar por correo')}</h4>
            <p className="text-xs text-muted">{t('A todos los administradores.')}</p>
          </div>
          <Toggle f={f} path="emailAlerts" title={t('Cuando algo falla')} hint={t('También si el servidor se reinicia solo.')} />
          <Toggle f={f} path="emailIncrease" title={t('Cuando algo necesita aumento')} hint={t('Con qué hacer y cuánto cuesta, o dónde ver el precio. También si quedan pocos correos del día.')} />
          <Toggle f={f} path="emailRecovered" title={t('Cuando lo que fallaba vuelve a funcionar')} />
          <Toggle f={f} path="emailWeekly" title={t('Resumen semanal')} hint={t('Un solo correo con lo que hay que vigilar, los fallos, los reinicios y los cortes.')} />
          {f.has('weeklyDay') && f.v.emailWeekly === true && <WeeklyWhen f={f} />}
          <Button className="mt-auto self-start" size="sm" onClick={() => f.save()} loading={f.busy} disabled={!f.dirty}>{t('Guardar')}</Button>
        </div>
      )}
    </Card>
  );
}

const LIMITS = ['limits.databaseGb', 'limits.storageGb', 'limits.emailsPerDay', 'limits.emailsPerMonth', 'next.serverMemoryMb', 'next.serverMonthlyUsd', 'next.emailsPerMonth', 'next.emailsMonthlyUsd',
  'peakDays', 'confirmations', 'historyDays', 'repeatEmails', 'outageMinutes', 'growth.secondServerCpuPercent', 'growth.cacheDatabasePercent', 'limits.serverMemoryMb', 'limits.serverCpu', 'photoCacheMb',
  'causes.attackRefused', 'causes.robotPercent', 'causes.busyTimes', 'causes.busyPerMinute', 'enabled'];

/** What each plan includes and costs: changes when a plan does, so it stays folded. */
export function CapacityPlans() {
  const f = useCapacityForm(LIMITS, t('Planes y medición'));
  const group = (title: string, hint: string, fields: React.ReactNode) => (
    <section>
      <h4 className="text-sm font-bold">{title}</h4>
      <p className="mb-3 text-xs text-muted">{hint}</p>
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">{fields}</div>
    </section>
  );
  return (
    <Card className="mt-5">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
          <span><span className="block text-base font-bold">{t('Planes y medición')}</span><span className="block text-xs text-muted">{t('Lo que incluye y cuesta cada plan. Cámbialo aquí cuando cambies de plan.')}</span></span>
          <span className="shrink-0 text-sm font-semibold text-brand-700"><span className="group-open:hidden">{t('Mostrar')}</span><span className="hidden group-open:inline">{t('Ocultar')}</span></span>
        </summary>
        {queryFailed(f.q) ? <QueryError q={f.q} /> : !f.v ? null : (
          <div className="grid gap-6 border-t border-line p-5">
            {group(t('Lo que incluyen tus planes de ahora'), t('0 = sin límite.'), <>
              <Field label="Espacio de la base de datos"><Num f={f} path="limits.databaseGb" suffix="GB" /></Field>
              <Field label="Fotos, videos y archivos"><Num f={f} path="limits.storageGb" suffix="GB" /></Field>
              <Field label="Correos por día"><Num f={f} path="limits.emailsPerDay" /></Field>
              <Field label="Correos por mes"><Num f={f} path="limits.emailsPerMonth" /></Field>
            </>)}
            {group(t('El siguiente plan'), t('Se usa en «Qué hacer» para decirte cuánto cuesta. Confirma el precio con el proveedor antes de comprar.'), <>
              <Field label="Memoria del siguiente servidor"><Num f={f} path="next.serverMemoryMb" suffix="MB" /></Field>
              <Field label="Precio del siguiente servidor" hint="US$ al mes"><Num f={f} path="next.serverMonthlyUsd" /></Field>
              <Field label="Correos por mes del siguiente plan"><Num f={f} path="next.emailsPerMonth" /></Field>
              <Field label="Precio del siguiente plan de correos" hint="US$ al mes"><Num f={f} path="next.emailsMonthlyUsd" /></Field>
            </>)}
            {group(t('Medición'), t('Se comprueba cada 5 minutos. Un cambio cuenta cuando se repite en varias comprobaciones seguidas.'), <>
              <Field label="Días que se miran hacia atrás"><Num f={f} path="peakDays" /></Field>
              <Field label="Comprobaciones seguidas antes de avisar"><Num f={f} path="confirmations" /></Field>
              <Field label="Días que se guarda el historial"><Num f={f} path="historyDays" /></Field>
              {f.has('repeatEmails') && <Field label="Correos por el mismo aviso en un día" hint="Cuenta también los de «Ya funciona». Después, solo la campana."><Num f={f} path="repeatEmails" /></Field>}
              {f.has('outageMinutes') && <Field label="Minutos sin respuesta para contar un corte" hint="Publicar una versión nueva no cuenta."><Num f={f} path="outageMinutes" /></Field>}
              <div className="self-center"><Toggle f={f} path="enabled" title={t('Medir y avisar')} hint={t('Apagado, no se guarda nada nuevo.')} /></div>
            </>)}
            {f.has('causes.attackRefused') && group(t('Motivos'), t('Desde cuándo se dice que lo alto viene de un ataque, de un robot o de muchas visitas.'), <>
              <Field label="Posible ataque desde" hint="Peticiones frenadas en 5 minutos."><Num f={f} path="causes.attackRefused" /></Field>
              <Field label="Un robot desde" hint="Parte de las peticiones que hacen los robots."><Num f={f} path="causes.robotPercent" suffix="%" /></Field>
              <Field label="Muchas visitas desde" hint="Veces lo normal: 3 es el triple."><Num f={f} path="causes.busyTimes" /></Field>
              <Field label="Peticiones por minuto como mínimo" hint="Con menos no se culpa a las visitas ni a un robot."><Num f={f} path="causes.busyPerMinute" /></Field>
            </>)}
            {group(t('Plan de crecimiento'), t('Desde qué uso conviene dar cada paso.'), <>
              <Field label="Segundo servidor con el procesador desde"><Num f={f} path="growth.secondServerCpuPercent" suffix="%" /></Field>
              <Field label="Redis con la base de datos desde"><Num f={f} path="growth.cacheDatabasePercent" suffix="%" /></Field>
            </>)}
            {group(t('Tamaño del servidor'), t('Normalmente se lee del propio servidor. Estos valores se usan solo si no se puede.'), <>
              <Field label="Memoria del servidor"><Num f={f} path="limits.serverMemoryMb" suffix="MB" /></Field>
              <Field label="Procesador" hint="(núcleos)"><Num f={f} path="limits.serverCpu" /></Field>
              {f.has('photoCacheMb') && <Field label="Memoria para fotos ya preparadas" hint="Siempre se usa. Con más, las fotos abren antes y queda menos memoria libre."><Num f={f} path="photoCacheMb" suffix="MB" /></Field>}
            </>)}
            <div><Button onClick={() => f.save()} loading={f.busy} disabled={!f.dirty}>{t('Guardar cambios')}</Button></div>
          </div>
        )}
      </details>
    </Card>
  );
}
