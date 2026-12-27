'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShieldCheck, Unlock } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get, post, put } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDate, money } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Dialog } from '@/components/ui/misc';

export const RESERVE_REASON: Record<string, string> = {
  NEW: 'Tienda nueva',
  ALL: 'Se aplica a todas las tiendas',
  NOT_NEW: 'Ya no es tienda nueva',
  OFF: 'Reserva desactivada en Configuración',
  EXEMPT: 'Exenta por el equipo',
  CUSTOM: 'Reserva propia fijada por el equipo',
};

/**
 * Rolling reserve of one store (Admin → Vendedores → tienda): money held now, why the rule applies,
 * a team exception (exempt or own % and days, only for new releases) and early release of the held money.
 */
export function SellerReserveCard({ sellerId, onChanged }: { sellerId: string; onChanged?: () => void }) {
  const q = useQuery({ queryKey: ['admin-seller-reserve', sellerId], queryFn: () => get(`/admin/sellers/${sellerId}/reserve`) });
  const [dlg, setDlg] = useState<'override' | 'release' | null>(null);
  const [f, setF] = useState({ mode: 'EXEMPT', percent: '', holdDays: '', note: '' });
  const [busy, setBusy] = useState(false);
  if (queryFailed(q)) return <Card className="mt-5"><QueryError q={q} /></Card>;
  if (q.isLoading || !q.data) return null;
  const d = q.data;
  const cur = d.currency;
  const r = d.rule;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(t(ok));
      setDlg(null);
      q.refetch();
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const openOverride = () => {
    setF({ mode: r.override?.mode ?? 'EXEMPT', percent: String(r.override?.percent ?? r.percent ?? ''), holdDays: String(r.override?.holdDays ?? r.holdDays ?? ''), note: r.override?.note ?? '' });
    setDlg('override');
  };
  const invalid = f.note.trim().length < 5 || (f.mode === 'CUSTOM' && (!(Number(f.percent) > 0) || Number(f.percent) > 50 || !(Number(f.holdDays) >= 1) || Number(f.holdDays) > 365));
  return (
    <Card className="mt-5" data-seller-reserve>
      <CardHeader icon={<ShieldCheck />} title={t('Reserva de seguridad')}
        subtitle={r.applies ? t('Retiene {p} % de cada venta liberada durante {d} días.', { p: r.percent, d: r.holdDays }) : t('No se retiene dinero de las nuevas ventas de esta tienda.')}
        action={<span className="flex flex-wrap gap-1">
          <Button size="sm" variant="secondary" onClick={openOverride}>{t('Excepción')}</Button>
          {Number(d.held) > 0 && <Button size="sm" onClick={() => { setF({ ...f, note: '' }); setDlg('release'); }}><Unlock /> {t('Liberar ahora')}</Button>}
        </span>} />
      <div className="grid gap-3 p-5 sm:grid-cols-3">
        <div className="rounded-xl bg-amber-50 p-4"><p className="text-xs font-semibold text-amber-800">{t('Retenido')}</p><p className="mt-1 text-xl font-extrabold">{money(d.held, cur)}</p></div>
        <div className="rounded-xl bg-emerald-50 p-4"><p className="text-xs font-semibold text-emerald-700">{t('Puede retirar')}</p><p className="mt-1 text-xl font-extrabold">{money(d.withdrawable, cur)}</p></div>
        <div className="rounded-xl bg-surface p-4"><p className="text-xs font-semibold text-muted">{t('Próxima liberación')}</p><p className="mt-1 text-xl font-extrabold">{d.nextRelease ? money(d.nextRelease.amount, cur) : '—'}</p>{d.nextRelease && <p className="text-xs text-muted">{fmtDate(d.nextRelease.at)}</p>}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-5 pb-5 text-xs text-muted">
        <Badge tone={r.applies ? 'amber' : 'green'}>{t(RESERVE_REASON[r.reason] ?? r.reason)}</Badge>
        <span>{t('Antigüedad: {d} días · Ventas liberadas: {n}', { d: r.newStore.ageDays, n: r.newStore.releases })}</span>
        {r.override && <span>· {t('Excepción')}: {r.override.note}</span>}
      </div>
      <Dialog open={dlg === 'override'} onOpenChange={(o) => !o && setDlg(null)} title={t('Excepción de reserva para esta tienda')}
        description={t('Vale para las ventas que se liberen desde ahora. Lo ya retenido sigue hasta su fecha o hasta que lo liberes.')}
        footer={<>
          {r.override && <Button variant="secondary" loading={busy} onClick={() => run(() => del(`/admin/sellers/${sellerId}/reserve-override`), 'La tienda vuelve a la regla general.')}>{t('Quitar excepción')}</Button>}
          <Button loading={busy} disabled={invalid} onClick={() => run(() => put(`/admin/sellers/${sellerId}/reserve-override`, { mode: f.mode, percent: f.mode === 'CUSTOM' ? Number(f.percent) : undefined, holdDays: f.mode === 'CUSTOM' ? Number(f.holdDays) : undefined, note: f.note.trim() }), 'Excepción guardada.')}>{t('Guardar')}</Button>
        </>}>
        <div className="grid gap-3">
          <Field label={t('Tipo')}>
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
              <option value="EXEMPT">{t('Exenta: no retener nada')}</option>
              <option value="CUSTOM">{t('Reserva propia (% y días)')}</option>
            </Select>
          </Field>
          {f.mode === 'CUSTOM' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Porcentaje retenido (%)')} hint={t('Mayor que 0 y hasta 50.')}><Input inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
              <Field label={t('Días de retención')} hint={t('Entre 1 y 365.')}><Input inputMode="numeric" value={f.holdDays} onChange={(e) => setF({ ...f, holdDays: e.target.value.replace(/\D/g, '') })} /></Field>
            </div>
          )}
          <Field label={t('Motivo')} required hint={t('Queda en la auditoría.')}><Textarea rows={2} maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
      </Dialog>
      <Dialog open={dlg === 'release'} onOpenChange={(o) => !o && setDlg(null)} title={t('Liberar el dinero retenido')}
        description={t('{a} pasarán a poder retirarse ahora mismo.', { a: money(d.held, cur) })}
        footer={<><Button variant="secondary" onClick={() => setDlg(null)}>{t('Cancelar')}</Button>
          <Button loading={busy} disabled={f.note.trim().length < 5} onClick={() => run(() => post(`/admin/sellers/${sellerId}/reserve/release`, { note: f.note.trim() }), 'Reserva liberada.')}>{t('Liberar')}</Button></>}>
        <Field label={t('Motivo')} required hint={t('Queda en la auditoría.')}><Textarea rows={2} maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </Dialog>
    </Card>
  );
}
