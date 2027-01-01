'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FolderTree, Pencil, Plus, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { useSellerStatsRows } from '@/lib/config';
import { del, errorMessage, get, put } from '@/lib/api';
import { fmtDate } from '@/lib/utils';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Badge } from '@/components/ui/badge';
import { Checkbox, Dialog, Empty } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { Field, Input, Select } from '@/components/ui/input';

type Version = { id: string; rate: number; from: string; until: string | null; note: string | null; by: string | null; state: 'CURRENT' | 'SCHEDULED' | 'ENDED' | 'REPLACED' };
type Cat = { id: string; parentId: string | null; name: string; path: string; depth: number; status: string; effectiveRate: number | null; rateFrom: 'CATEGORY' | 'PARENT' | 'GLOBAL'; rateSourceId: string | null };
type Rule = { categoryId: string; path: string; includeDescendants: boolean; current: Version | null; scheduled: Version | null; history: Version[] };
type Data = { globalRate: number | null; categories: Cat[]; rules: Rule[] };

/** yyyy-mm-dd in the local time zone, as the date fields read and write it. */
const localDay = (d: string | number | Date) => new Date(d).toLocaleDateString('en-CA');
const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const pct = (r: number | null | undefined) => (r == null ? '—' : `${Number((r * 100).toFixed(2))} %`);
const STATE: Record<string, [string, 'green' | 'amber' | 'gray']> = { CURRENT: ['Vigente', 'green'], SCHEDULED: ['Programada', 'amber'], ENDED: ['Terminada', 'gray'], REPLACED: ['Reemplazada', 'gray'] };
const FROM: Record<Cat['rateFrom'], string> = { CATEGORY: 'su propia comisión', PARENT: 'la de su categoría superior', GLOBAL: 'la comisión general' };

/**
 * Admin → Comisiones y payouts: platform commission by category. A rate set on a category covers its
 * subcategories too (unless unticked); the closest category with its own rate wins. A store's own rate
 * (Admin → Vendedores) still beats any category rate. Every change is a new version kept in the history.
 */
export function CategoryCommissionsCard() {
  const q = useQuery<Data>({ queryKey: ['admin-category-commissions'], queryFn: () => get('/admin/category-commissions') });
  const pageSize = useSellerStatsRows().adminListRows;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ categoryId: '', rate: '', until: '', note: '', includeDescendants: true });
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const cats = useMemo(() => q.data?.categories ?? [], [q.data]);
  const byId = useMemo(() => new Map(cats.map((c) => [c.id, c])), [cats]);
  const shown = useMemo(() => {
    const s = plain(filter.trim());
    return s ? cats.filter((c) => plain(c.path).includes(s) || c.id === f.categoryId) : cats;
  }, [cats, filter, f.categoryId]);
  if (queryFailed(q)) return <Card className="mt-5"><QueryError q={q} /></Card>;
  if (!q.data) return null;
  const d = q.data;
  const edit = (rule?: Rule) => {
    const c = rule?.current ?? rule?.scheduled;
    setF({
      categoryId: rule?.categoryId ?? '',
      rate: c ? String(Number((c.rate * 100).toFixed(2))) : '',
      until: c?.until ? localDay(c.until) : '',
      note: c?.note ?? '',
      includeDescendants: rule ? rule.includeDescendants : true,
    });
    setFilter('');
    setOpen(true);
  };
  const save = async () => {
    setBusy('save');
    try {
      // The chosen end date is inclusive: the rate lasts until the end of that day (local time).
      const until = f.until ? new Date(`${f.until}T23:59:59`).toISOString() : undefined;
      await put(`/admin/category-commissions/${f.categoryId}`, { rate: Number(f.rate.replace(',', '.')) / 100, until, note: f.note.trim() || undefined, includeDescendants: f.includeDescendants });
      toast.success(t('Comisión de la categoría guardada.'));
      setOpen(false);
      q.refetch();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const end = async (categoryId: string) => {
    setBusy(categoryId);
    try {
      await del(`/admin/category-commissions/${categoryId}`);
      toast.success(t('La categoría vuelve a la comisión superior o general.'));
      q.refetch();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const sel = f.categoryId ? byId.get(f.categoryId) : null;
  const rateOk = !!f.categoryId && f.rate.trim() !== '' && Number(f.rate.replace(',', '.')) >= 0 && Number(f.rate.replace(',', '.')) <= 50;
  const active = d.rules.filter((r) => r.current || r.scheduled);
  const covered = (r: Rule) => (r.includeDescendants ? cats.filter((c) => c.rateSourceId === r.categoryId && c.id !== r.categoryId).length : 0);
  return (
    <Card className="mt-5" data-category-commissions>
      <CardHeader icon={<FolderTree />} title={t('Comisiones por categoría')}
        subtitle={t('Orden de prioridad: comisión del producto › comisión propia de la tienda › categoría › general ({a}).', { a: pct(d.globalRate) })}
        action={<Button size="sm" onClick={() => edit()}><Plus /> {t('Agregar categoría')}</Button>} />
      {active.length ? (
        <PagedList always items={active} pageSize={pageSize} label="categorías" className="overflow-x-auto">{(rows) => <table className="w-full text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!">
          <thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Categoría')}</th><th>{t('Comisión')}</th><th>{t('Subcategorías')}</th><th>{t('Hasta')}</th><th>{t('Nota')}</th><th className="pr-5" /></tr></thead>
          <tbody className="divide-y divide-line">{rows.map((r) => {
            const v = r.current ?? r.scheduled!;
            return (
              <tr key={r.categoryId}>
                <td className="px-5 py-2 font-semibold">{r.path}{!r.current && <Badge tone="amber" className="ml-2">{t('Programada')}</Badge>}</td>
                <td className="font-semibold text-brand-700">{pct(v.rate)}</td>
                <td className="text-muted">{r.includeDescendants ? t('Incluidas ({a})', { a: covered(r) }) : t('No incluidas')}</td>
                <td className="text-muted">{v.until ? fmtDate(v.until) : '—'}</td>
                <td className="text-muted">{v.note ?? '—'}</td>
                <td className="pr-5 text-right"><span className="inline-flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => edit(r)}><Pencil /> {t('Cambiar')}</Button>
                  {r.current && <Button size="sm" variant="ghost" loading={busy === r.categoryId} onClick={() => end(r.categoryId)}><Undo2 /> {t('Terminar')}</Button>}
                </span></td>
              </tr>
            );
          })}</tbody></table>}</PagedList>
      ) : <Empty title={t('Todas las categorías pagan la comisión general')} description={t('Agrega una categoría para cobrarle una comisión distinta.')} />}
      {d.rules.some((r) => r.history.length) && (
        <details className="border-t border-line px-5 py-3 text-sm">
          <summary className="cursor-pointer text-xs font-semibold text-muted">{t('Historial de cambios')}</summary>
          <PagedList always items={d.rules.flatMap((r) => r.history.map((h) => ({ ...h, path: r.path })))} pageSize={pageSize} label="cambios" className="overflow-x-auto">{(rows) => <table className="mt-2 w-full text-sm"><thead className="text-left text-xs text-muted"><tr><th className="py-1">{t('Categoría')}</th><th>{t('Comisión')}</th><th>{t('Desde')}</th><th>{t('Hasta')}</th><th>{t('Por')}</th><th>{t('Estado')}</th></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((h) => (
              <tr key={h.id}><td className="py-1">{h.path}</td><td>{pct(h.rate)}</td><td className="text-muted">{fmtDate(h.from)}</td><td className="text-muted">{h.until ? fmtDate(h.until) : '—'}</td><td className="text-muted">{h.by ?? '—'}</td><td><Badge tone={STATE[h.state][1]}>{t(STATE[h.state][0])}</Badge></td></tr>
            ))}</tbody></table>}</PagedList>
        </details>
      )}
      <Dialog open={open} onOpenChange={setOpen} title={t('Comisión de la categoría')} description={t('Se aplica a las ventas desde ahora. Al llegar la fecha de fin, la categoría vuelve sola a la comisión superior o general.')}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('Cancelar')}</Button><Button onClick={save} loading={busy === 'save'} disabled={!rateOk}>{t('Guardar')}</Button></>}>
        <div className="grid gap-3">
          <Field label={t('Categoría')} required>
            <Input placeholder={t('Buscar categoría...')} value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Select className="mt-2" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
              <option value="">{t('Elige una categoría')}</option>
              {shown.map((c) => <option key={c.id} value={c.id}>{c.path} · {pct(c.effectiveRate)}</option>)}
            </Select>
          </Field>
          {sel && <p className="text-xs text-muted">{t('Hoy paga {a}: {b}.', { a: pct(sel.effectiveRate), b: t(FROM[sel.rateFrom]) })}</p>}
          <Field label={t('Comisión (%)')} required hint={t('Entre 0 y 50. La general es {a}.', { a: pct(d.globalRate) })}>
            <Input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="10" suffix="%" />
          </Field>
          <Checkbox checked={f.includeDescendants} onChange={(v) => setF({ ...f, includeDescendants: v })} label={t('Aplicar también a sus subcategorías (salvo las que tengan su propia comisión)')} />
          <Field label={t('Hasta (opcional)')} hint={t('Incluye ese día. Déjalo vacío para que no termine.')}>
            <Input type="date" value={f.until} min={localDay(Date.now() + 86_400_000)} onChange={(e) => setF({ ...f, until: e.target.value })} />
          </Field>
          <Field label={t('Nota interna (opcional)')} hint={t('Por ejemplo, el motivo o la campaña.')}>
            <Input value={f.note} maxLength={120} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}
