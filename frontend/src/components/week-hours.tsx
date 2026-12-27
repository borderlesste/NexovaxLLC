'use client';
import { t } from '@/lib/i18n';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/misc';

export type HoursRange = { day: number; open: string; close: string };
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const dayName = (d: number) => [t('Domingo'), t('Lunes'), t('Martes'), t('Miércoles'), t('Jueves'), t('Viernes'), t('Sábado')][d];

/** Opening hours by day of the week, one range per day (0 = Sunday). */
export function WeekHours({ value, onChange }: { value: HoursRange[]; onChange: (v: HoursRange[]) => void }) {
  const setDay = (d: number, r: HoursRange | null) => onChange([...value.filter((h) => h.day !== d), ...(r ? [r] : [])]);
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {DAYS.map((d) => {
        const r = value.find((h) => h.day === d);
        return (
          <li key={d} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm" data-day={d}>
            <Checkbox className="w-32" checked={!!r} onChange={(v) => setDay(d, v ? { day: d, open: '09:00', close: '18:00' } : null)} label={dayName(d)} />
            {r ? (
              <span className="flex items-center gap-2">
                <Input type="time" value={r.open} onChange={(e) => setDay(d, { ...r, open: e.target.value })} className="h-9 w-32 px-2" aria-label={t('Abre')} />
                <span className="text-muted">–</span>
                <Input type="time" value={r.close} onChange={(e) => setDay(d, { ...r, close: e.target.value })} className="h-9 w-32 px-2" aria-label={t('Cierra')} />
              </span>
            ) : <span className="text-muted">{t('Cerrado')}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** The same hours to read. */
export function WeekHoursList({ value }: { value: HoursRange[] }) {
  return (
    <ul className="space-y-0.5">
      {DAYS.map((d) => {
        const ranges = value.filter((h) => h.day === d);
        return ranges.length ? <li key={d} className="flex justify-between gap-4"><span>{dayName(d)}</span><span className="tabular-nums">{ranges.map((r) => `${r.open}–${r.close}`).join(' · ')}</span></li> : null;
      })}
    </ul>
  );
}
