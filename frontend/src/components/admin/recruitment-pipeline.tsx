'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CheckCircle2, Circle, MessageCircle, Pencil, Plus, Search, Store, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get, post, put } from '@/lib/api';
import { cn, money } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Checkbox, Dialog, Empty, PageLoader, Pills } from '@/components/ui/misc';
import { PagedArea, PagedList, usePagedQuery } from '@/components/ui/paged-list';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { useSellerStatsRows } from '@/lib/config';

type Lang = 'es' | 'en' | 'fr' | 'ht' | 'pt';
type Channel = { id: string; name: string; active: boolean };
type Template = { id: string; title: string; texts: Record<Lang, string> };
type Kit = { channels: Channel[]; templates: Template[]; followUpDays: number; followUpTemplateId: string | null; activeMinProducts: number; plan: unknown[] };
type Live = { currency: string; commissionRate: number | null; payoutMinimum: string | null; holdDays: number };
export type PipelineData = { kit: Kit; live: Live; links: Record<string, string | null> };

type Prospect = {
  id: string; name: string; email: string | null; phone: string | null; handle: string | null; locale: string | null; channelId: string | null;
  sells: string | null; notes: string | null; status: string; stage: string; nextStep: string | null; nextStepAt: string | null;
  store: { id: string; name: string; slug: string; products: number } | null;
};
type Task = { id: string; title: string; description: string | null; dueDate: string; channelId: string | null; templateId: string | null; doneAt: string | null; doneBy: string | null };

const MANUAL = ['CONTACTED', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED'] as const;
const STAGE_LABEL: Record<string, string> = {
  CONTACTED: 'Contactado', REPLIED: 'Respondió', INTERESTED: 'Interesado', NOT_INTERESTED: 'No interesado',
  STORE_OPENED: 'Abrió tienda', PRODUCTS: 'Con productos', PAYOUT: 'Con método de cobro', FIRST_SALE: 'Primera venta',
};
const STAGE_TONE: Record<string, 'gray' | 'blue' | 'violet' | 'red' | 'amber' | 'green'> = {
  CONTACTED: 'gray', REPLIED: 'blue', INTERESTED: 'violet', NOT_INTERESTED: 'red', STORE_OPENED: 'amber', PRODUCTS: 'amber', PAYOUT: 'blue', FIRST_SALE: 'green',
};
const ORDER = ['CONTACTED', 'REPLIED', 'INTERESTED', 'STORE_OPENED', 'PRODUCTS', 'PAYOUT', 'FIRST_SALE', 'NOT_INTERESTED'];
const LANGS: { value: Lang; label: string }[] = [
  { value: 'es', label: 'Español' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }, { value: 'ht', label: 'Kreyòl' }, { value: 'pt', label: 'Português' },
];
const today = () => new Date().toLocaleDateString('en-CA');
const pct = (r: number | null) => (r == null ? '—' : `${Number((r * 100).toFixed(2))} %`);
const fill = (text: string, live: Live, link: string) => text
  .replaceAll('{comision}', pct(live.commissionRate))
  .replaceAll('{retiro_minimo}', live.payoutMinimum != null ? money(live.payoutMinimum, live.currency) : '—')
  .replaceAll('{dias_retencion}', String(live.holdDays))
  .replaceAll('{enlace}', link);

/** wa.me link to the prospect with the follow-up template in their language (Spanish if that language has no text). */
function followUpLink(p: Prospect, data: PipelineData) {
  if (!p.phone) return null;
  const tp = data.kit.templates.find((x) => x.id === data.kit.followUpTemplateId);
  const lang = (p.locale as Lang) || 'es';
  const raw = tp ? tp.texts[lang] || tp.texts.es : '';
  const link = (p.channelId && data.links[p.channelId]) || Object.values(data.links).find(Boolean) || '';
  const text = raw ? fill(raw, data.live, link) : '';
  return `https://wa.me/${p.phone.replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

const emptyProspect = (days: number) => ({
  name: '', email: '', phone: '', handle: '', locale: 'es', channelId: '', sells: '', notes: '', status: 'CONTACTED', nextStep: '',
  nextStepAt: new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA'),
});

function ProspectDialog({ data, editing, onClose, onSaved }: { data: PipelineData; editing: Prospect | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const isNew = editing === 'new';
  const p = editing && editing !== 'new' ? editing : null;
  const [f, setF] = useState(() => (p
    ? { name: p.name, email: p.email ?? '', phone: p.phone ?? '', handle: p.handle ?? '', locale: p.locale ?? 'es', channelId: p.channelId ?? '', sells: p.sells ?? '', notes: p.notes ?? '', status: p.status, nextStep: p.nextStep ?? '', nextStepAt: p.nextStepAt ?? '' }
    : emptyProspect(data.kit.followUpDays)));
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, email: f.email || null, phone: f.phone || null, handle: f.handle || null, channelId: f.channelId || null, sells: f.sells || null, notes: f.notes || null, nextStep: f.nextStep || null, nextStepAt: f.nextStepAt || null };
      if (isNew) await post('/admin/recruitment/prospects', body); else await put(`/admin/recruitment/prospects/${p!.id}`, body);
      toast.success(t('Prospecto guardado.'));
      onSaved();
      onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!editing} onOpenChange={(o) => !o && onClose()} size="lg" title={isNew ? t('Nuevo prospecto') : t('Editar prospecto')}
      description={t('Cuando abra su tienda con este correo o teléfono, su estado avanzará solo.')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={save} loading={busy}>{t('Guardar')}</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('Nombre')} required><Input value={f.name} maxLength={120} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label={t('Qué vende')}><Input value={f.sells} maxLength={200} onChange={(e) => set('sells', e.target.value)} /></Field>
        <Field label={t('Teléfono / WhatsApp')} hint={t('Con el código del país, por ejemplo +1 809 555 1234.')}><Input value={f.phone} maxLength={40} onChange={(e) => set('phone', e.target.value)} /></Field>
        <Field label={t('Correo')}><Input type="email" value={f.email} maxLength={254} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label={t('Usuario en redes')}><Input value={f.handle} maxLength={120} placeholder="@" onChange={(e) => set('handle', e.target.value)} /></Field>
        <Field label={t('Idioma')}><Select value={f.locale} onChange={(e) => set('locale', e.target.value)}>{LANGS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</Select></Field>
        <Field label={t('Canal')}><Select value={f.channelId} onChange={(e) => set('channelId', e.target.value)}><option value="">—</option>{data.kit.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label={t('Estado')} hint={p?.store ? t('Ya tiene tienda: el estado lo marca su actividad.') : undefined}>
          <Select value={f.status} disabled={!!p?.store} onChange={(e) => set('status', e.target.value)}>{MANUAL.map((s) => <option key={s} value={s}>{t(STAGE_LABEL[s])}</option>)}</Select>
        </Field>
        <Field label={t('Próximo paso')}><Input value={f.nextStep} maxLength={200} onChange={(e) => set('nextStep', e.target.value)} /></Field>
        <Field label={t('Fecha del próximo paso')}><Input type="date" value={f.nextStepAt} onChange={(e) => set('nextStepAt', e.target.value)} /></Field>
        <Field label={t('Notas')} className="sm:col-span-2"><Textarea rows={3} maxLength={2000} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

export function Prospects({ data }: { data: PipelineData }) {
  const qc = useQueryClient();
  const [stage, setStage] = useState('');
  const [channel, setChannel] = useState('');
  const [search, setSearch] = useState('');
  const [due, setDue] = useState(false);
  const [editing, setEditing] = useState<Prospect | 'new' | null>(null);
  const qs = new URLSearchParams({ ...(stage && { stage }), ...(channel && { channel }), ...(search.trim() && { search: search.trim() }), ...(due && { due: '1' }) }).toString();
  const { q, pager } = usePagedQuery(['admin-recruitment-prospects', qs], (page) => get(`/admin/recruitment/prospects?page=${page}${qs && `&${qs}`}`), { pageSize: 50 });
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-recruitment-prospects'] });
  const counts: Record<string, number> = q.data?.counts ?? {};
  const items: Prospect[] = q.data?.items ?? [];
  const chName = (id: string | null) => data.kit.channels.find((c) => c.id === id)?.name ?? '—';
  const remove = async (p: Prospect) => {
    if (!window.confirm(t('¿Eliminar a {a} de los prospectos?', { a: p.name }))) return;
    try { await del(`/admin/recruitment/prospects/${p.id}`); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label={t('En conversación')} value={(counts.CONTACTED ?? 0) + (counts.REPLIED ?? 0) + (counts.INTERESTED ?? 0)} />
        <StatCard label={t('Abrieron tienda')} value={(counts.STORE_OPENED ?? 0) + (counts.PRODUCTS ?? 0) + (counts.PAYOUT ?? 0) + (counts.FIRST_SALE ?? 0)} tone="amber" />
        <StatCard label={t('Primera venta')} value={counts.FIRST_SALE ?? 0} tone="green" />
        <StatCard label={t('Pendientes hoy')} value={q.data?.due ?? 0} tone={q.data?.due ? 'red' : 'brand'} hint={t('Seguimientos con fecha de hoy o anterior.')} />
      </div>
      <Card className="mt-5">
        <CardHeader title={t('Prospectos')} subtitle={t('El estado avanza solo cuando abren su tienda ({n}+ productos = «Con productos»), agregan un método de cobro o venden.', { n: data.kit.activeMinProducts })}
          action={<Button size="sm" onClick={() => setEditing('new')}><UserPlus /> {t('Nuevo prospecto')}</Button>} />
        <div className="flex flex-wrap items-end gap-3 border-b border-line px-5 py-3">
          <Input className="w-60" icon={<Search />} value={search} placeholder={t('Buscar nombre, teléfono, tienda…')} onChange={(e) => setSearch(e.target.value)} />
          <Select className="w-48" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">{t('Todos los estados')}</option>
            {ORDER.map((s) => <option key={s} value={s}>{t(STAGE_LABEL[s])} ({counts[s] ?? 0})</option>)}
          </Select>
          <Select className="w-44" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">{t('Todos los canales')}</option>
            {data.kit.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Checkbox checked={due} onChange={setDue} label={t('Solo pendientes hoy')} />
        </div>
        {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : items.length ? (
          <PagedArea always pager={pager} label="prospectos" className={cn('overflow-x-auto transition-opacity', q.isPlaceholderData && 'opacity-60')}><table className="w-full text-sm">
            <thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Nombre')}</th><th>{t('Estado')}</th><th>{t('Canal')}</th><th>{t('Próximo paso')}</th><th>{t('Tienda')}</th><th className="pr-5" /></tr></thead>
            <tbody className="divide-y divide-line">
              {items.map((p) => {
                const wa = followUpLink(p, data);
                const late = p.nextStepAt && p.nextStepAt <= today() && !['FIRST_SALE', 'NOT_INTERESTED'].includes(p.stage);
                return (
                  <tr key={p.id} className="align-top">
                    <td className="px-5 py-2"><b>{p.name}</b><span className="block text-xs text-muted">{[p.sells, p.phone, p.email, p.handle].filter(Boolean).join(' · ')}</span></td>
                    <td className="py-2"><Badge tone={STAGE_TONE[p.stage]}>{t(STAGE_LABEL[p.stage] ?? p.stage)}</Badge></td>
                    <td className="py-2 text-muted">{chName(p.channelId)}</td>
                    <td className="py-2">{p.nextStep || (p.nextStepAt ? t('Seguimiento') : '—')}{p.nextStepAt && <span className={`block text-xs ${late ? 'font-semibold text-red-600' : 'text-muted'}`}>{p.nextStepAt}</span>}</td>
                    <td className="py-2">{p.store ? <Link className="flex items-center gap-1.5 text-brand-700 hover:underline" href={`/admin/vendedores/${p.store.id}`}><Store className="size-4" />{p.store.name}<span className="text-xs text-muted">({t('{n} productos', { n: p.store.products })})</span></Link> : <span className="text-muted">—</span>}</td>
                    <td className="whitespace-nowrap py-2 pr-5 text-right">
                      {wa && <Button size="sm" variant="ghost" asChild aria-label="WhatsApp"><a href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle /></a></Button>}
                      <Button size="sm" variant="ghost" aria-label={t('Editar')} onClick={() => setEditing(p)}><Pencil /></Button>
                      <Button size="sm" variant="ghost" aria-label={t('Eliminar')} onClick={() => remove(p)}><Trash2 /></Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></PagedArea>
        ) : <Empty title={t('No hay prospectos')} description={t('Agrega a las personas que contactas para darles seguimiento.')} />}
      </Card>
      <p className="mt-3 text-xs text-muted">{t('Los prospectos marcados «No interesado» que no abrieron tienda se borran solos tras los días indicados en Ajustes.')}</p>
      {editing && <ProspectDialog key={editing === 'new' ? 'new' : editing.id} data={data} editing={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </>
  );
}

export function Tasks({ data, onOpenMessages }: { data: PipelineData; onOpenMessages: () => void }) {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().adminListRows;
  const [showDone, setShowDone] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [start, setStart] = useState(today());
  const [adding, setAdding] = useState(false);
  const [nt, setNt] = useState({ title: '', dueDate: today(), description: '' });
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['admin-recruitment-tasks', showDone], queryFn: () => get(`/admin/recruitment/tasks${showDone ? '?done=1' : ''}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-recruitment-tasks'] });
  const items: Task[] = q.data?.items ?? [];
  const c = q.data?.counts ?? { open: 0, overdue: 0, done: 0 };
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); if (ok) toast.success(ok); refresh(); return true; } catch (e) { toast.error(errorMessage(e)); return false; } finally { setBusy(false); }
  };
  const loadPlan = async () => { if (await run(() => post('/admin/recruitment/tasks/plan', { start }), t('Plan cargado como tareas.'))) setPlanOpen(false); };
  const addTask = async () => { if (await run(() => post('/admin/recruitment/tasks', { title: nt.title, dueDate: nt.dueDate, description: nt.description || null }))) { setAdding(false); setNt({ title: '', dueDate: today(), description: '' }); } };
  const chName = (id: string | null) => data.kit.channels.find((x) => x.id === id)?.name;
  const tpName = (id: string | null) => data.kit.templates.find((x) => x.id === id)?.title;
  return (
    <>
      <div className="grid grid-cols-3 gap-4">
        <StatCard label={t('Por hacer')} value={c.open} />
        <StatCard label={t('Atrasadas')} value={c.overdue} tone={c.overdue ? 'red' : 'brand'} />
        <StatCard label={t('Hechas')} value={c.done} tone="green" />
      </div>
      <Card className="mt-5">
        <CardHeader title={t('Tareas de captación')} subtitle={t('Carga el plan de días (se edita en Ajustes) o agrega tareas sueltas.')}
          action={<span className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setPlanOpen(true)}><CalendarPlus /> {t('Cargar plan')}</Button>
            <Button size="sm" onClick={() => setAdding(true)}><Plus /> {t('Agregar tarea')}</Button>
          </span>} />
        <div className="border-b border-line px-5 py-3"><Pills value={showDone ? 'all' : 'open'} onChange={(v) => setShowDone(v === 'all')} options={[{ value: 'open', label: t('Por hacer') }, { value: 'all', label: t('Todas') }]} /></div>
        {q.isLoading ? <PageLoader /> : queryFailed(q) ? <QueryError q={q} /> : items.length ? (
          <PagedList always items={items} pageSize={pageSize} resetKey={String(showDone)} label="tareas">{(rows) => <ul className="divide-y divide-line">
            {rows.map((x) => {
              const late = !x.doneAt && x.dueDate < today();
              return (
                <li key={x.id} className="flex items-start gap-3 px-5 py-3">
                  <button type="button" className="mt-0.5 text-brand-600" aria-label={x.doneAt ? t('Marcar como pendiente') : t('Marcar como hecha')} disabled={busy}
                    onClick={() => run(() => put(`/admin/recruitment/tasks/${x.id}`, { done: !x.doneAt }))}>
                    {x.doneAt ? <CheckCircle2 className="size-5" /> : <Circle className="size-5" />}
                  </button>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className={x.doneAt ? 'text-muted line-through' : 'font-semibold'}>{x.title}</p>
                    {x.description && <p className="mt-0.5 whitespace-pre-line text-muted">{x.description}</p>}
                    <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
                      <span className={late ? 'font-semibold text-red-600' : 'text-muted'}>{late ? t('Atrasada: {a}', { a: x.dueDate }) : x.dueDate}</span>
                      {chName(x.channelId) && <span className="text-muted">{t('Canal')}: {chName(x.channelId)}</span>}
                      {tpName(x.templateId) && <button type="button" className="text-brand-700 hover:underline" onClick={onOpenMessages}>{t('Mensaje')}: {tpName(x.templateId)}</button>}
                      {x.doneAt && x.doneBy && <span className="text-muted">{t('Hecha por {a}', { a: x.doneBy })}</span>}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" aria-label={t('Eliminar')} onClick={() => window.confirm(t('¿Eliminar esta tarea?')) && run(() => del(`/admin/recruitment/tasks/${x.id}`))}><Trash2 /></Button>
                </li>
              );
            })}
          </ul>}</PagedList>
        ) : <Empty title={t('No hay tareas pendientes')} description={t('Carga el plan para tener el calendario de captación día a día.')} />}
      </Card>
      <Dialog open={planOpen} onOpenChange={setPlanOpen} title={t('Cargar plan')} description={t('Se crean {n} tareas: el día 1 del plan es la fecha de inicio.', { n: data.kit.plan.length })}
        footer={<><Button variant="secondary" onClick={() => setPlanOpen(false)}>{t('Cancelar')}</Button><Button onClick={loadPlan} loading={busy}>{t('Cargar plan')}</Button></>}>
        <Field label={t('Fecha de inicio')}><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding} title={t('Agregar tarea')}
        footer={<><Button variant="secondary" onClick={() => setAdding(false)}>{t('Cancelar')}</Button><Button onClick={addTask} loading={busy}>{t('Guardar')}</Button></>}>
        <div className="grid gap-4">
          <Field label={t('Título')} required><Input value={nt.title} maxLength={200} onChange={(e) => setNt({ ...nt, title: e.target.value })} /></Field>
          <Field label={t('Fecha')}><Input type="date" value={nt.dueDate} onChange={(e) => setNt({ ...nt, dueDate: e.target.value })} /></Field>
          <Field label={t('Descripción')}><Textarea rows={3} maxLength={1000} value={nt.description} onChange={(e) => setNt({ ...nt, description: e.target.value })} /></Field>
        </div>
      </Dialog>
    </>
  );
}
