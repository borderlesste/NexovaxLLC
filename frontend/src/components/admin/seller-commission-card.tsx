'use client';
import { useState } from 'react';
import { Percent, Pencil, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { del, errorMessage, put } from '@/lib/api';
import { fmtDate } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/misc';
import { Field, Input } from '@/components/ui/input';

export type SellerCommission = {
  globalRate: number | null;
  effectiveRate: number | null;
  current: { rate: number; from: string; until: string | null; note: string | null } | null;
  history: { id: string; rate: number; from: string; until: string | null; note: string | null; by: string | null; state: 'CURRENT' | 'SCHEDULED' | 'ENDED' | 'REPLACED' }[];
};

const pct = (r: number | null | undefined) => (r == null ? '—' : `${Number((r * 100).toFixed(2))} %`);
const STATE: Record<string, [string, 'green' | 'amber' | 'gray']> = {
  CURRENT: ['Vigente', 'green'],
  SCHEDULED: ['Programada', 'amber'],
  ENDED: ['Terminada', 'gray'],
  REPLACED: ['Reemplazada', 'gray'],
};

/** Admin → Vendedores → tienda: the store's own commission (e.g. founding seller), with an optional end date. */
export function SellerCommissionCard({ sellerId, data, onChanged }: { sellerId: string; data: SellerCommission; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ rate: '', until: '', note: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const edit = () => {
    const c = data.current;
    setF({ rate: c ? String(Number((c.rate * 100).toFixed(2))) : '', until: c?.until ? new Date(c.until).toISOString().slice(0, 10) : '', note: c?.note ?? '' });
    setOpen(true);
  };
  const save = async () => {
    setBusy('save');
    try {
      // The chosen end date is inclusive: the own rate lasts until the end of that day (local time).
      const until = f.until ? new Date(`${f.until}T23:59:59`).toISOString() : undefined;
      await put(`/admin/sellers/${sellerId}/commission`, { rate: Number(f.rate.replace(',', '.')) / 100, until, note: f.note.trim() || undefined });
      toast.success(t('Comisión de la tienda guardada.'));
      setOpen(false);
      onChanged();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const end = async () => {
    setBusy('end');
    try {
      await del(`/admin/sellers/${sellerId}/commission`);
      toast.success(t('La tienda vuelve a la comisión general.'));
      onChanged();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const c = data.current;
  const rateOk = f.rate.trim() !== '' && Number(f.rate.replace(',', '.')) >= 0 && Number(f.rate.replace(',', '.')) <= 50;
  return (
    <Card className="mt-5">
      <CardHeader icon={<Percent />} title={t('Comisión de la tienda')}
        subtitle={c ? t('Comisión propia de esta tienda. La general es {a}.', { a: pct(data.globalRate) }) : t('Paga la comisión general ({a}).', { a: pct(data.globalRate) })}
        action={<span className="flex gap-2">
          {c && <Button size="sm" variant="secondary" onClick={end} loading={busy === 'end'}><Undo2 /> {t('Volver a la general')}</Button>}
          <Button size="sm" onClick={edit}><Pencil /> {c ? t('Cambiar') : t('Poner comisión propia')}</Button>
        </span>} />
      <div className="p-5 text-sm">
        <p className="text-3xl font-extrabold text-brand-700">{pct(data.effectiveRate)}</p>
        {c && <p className="mt-1 text-muted">{c.until ? t('Hasta el {d}; después paga la comisión general.', { d: fmtDate(c.until) }) : t('Sin fecha de fin.')}{c.note ? ` · ${c.note}` : ''}</p>}
      </div>
      {data.history.length > 0 && (
        <div className="overflow-x-auto border-t border-line"><table className="w-full text-sm">
          <thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Comisión')}</th><th>{t('Desde')}</th><th>{t('Hasta')}</th><th>{t('Nota')}</th><th>{t('Por')}</th><th className="pr-5">{t('Estado')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {data.history.map((h) => (
              <tr key={h.id}><td className="px-5 py-2 font-semibold">{pct(h.rate)}</td><td className="text-muted">{fmtDate(h.from)}</td><td className="text-muted">{h.until ? fmtDate(h.until) : '—'}</td>
                <td className="text-muted">{h.note ?? '—'}</td><td className="text-muted">{h.by ?? '—'}</td><td className="pr-5"><Badge tone={STATE[h.state][1]}>{t(STATE[h.state][0])}</Badge></td></tr>
            ))}
          </tbody>
        </table></div>
      )}
      <Dialog open={open} onOpenChange={setOpen} title={t('Comisión propia de la tienda')} description={t('Se aplica a las ventas desde ahora y sustituye a la comisión general. Al llegar la fecha de fin, la tienda vuelve sola a la general.')}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('Cancelar')}</Button><Button onClick={save} loading={busy === 'save'} disabled={!rateOk}>{t('Guardar')}</Button></>}>
        <div className="grid gap-3">
          <Field label={t('Comisión (%)')} required hint={t('Entre 0 y 50. La general es {a}.', { a: pct(data.globalRate) })}>
            <Input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="10" suffix="%" />
          </Field>
          <Field label={t('Hasta (opcional)')} hint={t('Incluye ese día. Déjalo vacío para que no termine.')}>
            <Input type="date" value={f.until} min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, until: e.target.value })} />
          </Field>
          <Field label={t('Nota interna (opcional)')} hint={t('Por ejemplo, el motivo o la campaña.')}>
            <Input value={f.note} maxLength={120} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}
