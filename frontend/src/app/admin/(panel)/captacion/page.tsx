'use client';
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Link2, MessageCircle, Plus, QrCode, Save, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { money } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { leaveSafely, useUnsavedChanges } from '@/lib/unsaved-changes';
import { templateGaps } from '@/lib/language-gaps';
import { useLanguageCheck } from '@/components/admin/language-gaps';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, Empty, ErrorBox, PageLoader, Pills, Switch } from '@/components/ui/misc';
import { Prospects, Tasks } from '@/components/admin/recruitment-pipeline';

type Lang = 'es' | 'en' | 'fr' | 'ht' | 'pt';
type Channel = { id: string; name: string; source: string; medium: string; active: boolean };
type Template = { id: string; title: string; channelIds: string[]; texts: Record<Lang, string> };
type PlanStep = { day: number; title: string; description: string; channelId: string | null; templateId: string | null };
type Kit = {
  landingPath: string; campaign: string; attributionDays: number; activeMinProducts: number; channels: Channel[]; templates: Template[];
  followUpDays: number; followUpTemplateId: string | null; discardedRetentionDays: number; plan: PlanStep[];
};
type Live = { baseUrl: string; currency: string; commissionRate: number | null; payoutMinimum: string | null; holdDays: number };
type KitResponse = { kit: Kit; live: Live; links: Record<string, string | null> };

const LANGS: { value: Lang; label: string }[] = [
  { value: 'es', label: 'Español' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }, { value: 'ht', label: 'Kreyòl' }, { value: 'pt', label: 'Português' },
];
const pct = (r: number | null) => (r == null ? '—' : `${Number((r * 100).toFixed(2))} %`);

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t('Copiado.'));
  } catch {
    toast.error(t('No se pudo copiar.'));
  }
}

/** Fills the placeholders with the live values and the chosen channel's link. */
function fill(text: string, live: Live, link: string) {
  return text
    .replaceAll('{comision}', pct(live.commissionRate))
    .replaceAll('{retiro_minimo}', live.payoutMinimum != null ? money(live.payoutMinimum, live.currency) : '—')
    .replaceAll('{dias_retencion}', String(live.holdDays))
    .replaceAll('{enlace}', link);
}

function QrDialog({ link, name, onClose }: { link: string | null; name: string; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (link) QRCode.toDataURL(link, { width: 640, margin: 2 }).then(setSrc).catch(() => setSrc(null));
  }, [link]);
  return (
    <Dialog open={!!link} onOpenChange={(o) => !o && onClose()} title={t('Código QR: {a}', { a: name })} description={link ?? ''}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cerrar')}</Button>{src && <Button asChild><a href={src} download={`qr-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`}><Download /> {t('Descargar PNG')}</a></Button>}</>}>
      {src ? <img src={src} alt={t('Código QR')} className="mx-auto size-64" /> : <PageLoader />}
    </Dialog>
  );
}

function Messages({ data }: { data: KitResponse }) {
  const active = data.kit.channels.filter((c) => c.active);
  const [lang, setLang] = useState<Lang>('es');
  const [channel, setChannel] = useState(active[0]?.id ?? '');
  const link = data.links[channel] ?? '';
  const list = data.kit.templates.filter((tp) => !tp.channelIds.length || tp.channelIds.includes(channel));
  return (
    <>
      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-4">
          <Field label={t('Canal')} className="w-56"><Select value={channel} onChange={(e) => setChannel(e.target.value)}>{active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <div><p className="mb-1.5 text-sm font-semibold">{t('Idioma')}</p><Pills value={lang} onChange={setLang} options={LANGS} /></div>
        </div>
        <p className="mt-3 text-xs text-muted">{t('Los mensajes usan los valores de hoy: comisión {a}, retiro mínimo {b} y {c} días de retención. El enlace lleva el canal elegido para medir de dónde llegan las tiendas.', { a: pct(data.live.commissionRate), b: data.live.payoutMinimum != null ? money(data.live.payoutMinimum, data.live.currency) : '—', c: data.live.holdDays })}</p>
      </Card>
      {list.length ? list.map((tp) => {
        const raw = tp.texts[lang];
        const text = raw ? fill(raw, data.live, link) : '';
        return (
          <Card key={tp.id} className="mt-4">
            <CardHeader title={tp.title} action={raw ? <span className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => copy(text)}><Copy /> {t('Copiar')}</Button>
              <Button size="sm" variant="secondary" asChild><a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><MessageCircle /> WhatsApp</a></Button>
            </span> : undefined} />
            {raw ? <p className="whitespace-pre-line p-5 text-sm">{text}</p> : <p className="p-5 text-sm text-muted">{t('Esta plantilla no tiene texto en este idioma. Agrégalo en Ajustes.')}</p>}
          </Card>
        );
      }) : <Card className="mt-4"><Empty title={t('No hay plantillas para este canal')} /></Card>}
    </>
  );
}

function Links({ data }: { data: KitResponse }) {
  const [qr, setQr] = useState<{ link: string; name: string } | null>(null);
  const active = data.kit.channels.filter((c) => c.active);
  return (
    <Card>
      <CardHeader icon={<Link2 />} title={t('Enlaces por canal')} subtitle={t('Usa siempre el enlace del canal donde lo compartes. Campaña: {a}', { a: data.kit.campaign })} />
      {!data.live.baseUrl && <p className="px-5 pt-4 text-sm text-amber-700">{t('Falta la URL del sitio en Configuración → General.')}</p>}
      {active.length ? (
        <ul className="divide-y divide-line">
          {active.map((c) => { const link = data.links[c.id]; return (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
              <b className="w-44">{c.name}</b>
              <Input readOnly value={link ?? ''} className="min-w-0 flex-1" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" variant="secondary" disabled={!link} onClick={() => link && copy(link)}><Copy /> {t('Copiar')}</Button>
              <Button size="sm" variant="secondary" disabled={!link} onClick={() => link && setQr({ link, name: c.name })}><QrCode /> QR</Button>
            </li>
          ); })}
        </ul>
      ) : <Empty title={t('No hay canales activos')} />}
      <QrDialog link={qr?.link ?? null} name={qr?.name ?? ''} onClose={() => setQr(null)} />
    </Card>
  );
}

function Report({ kit }: { kit: Kit }) {
  const [days, setDays] = useState<'30' | '90' | '365'>('30');
  const from = useMemo(() => new Date(Date.now() - Number(days) * 86_400_000).toISOString(), [days]);
  const q = useQuery({ queryKey: ['admin-recruitment-report', days], queryFn: () => get(`/admin/recruitment/report?from=${encodeURIComponent(from)}`) });
  const rows: any[] = q.data?.rows ?? [];
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} %` : '—');
  return (
    <>
      <div className="mb-4 flex justify-end"><Pills value={days} onChange={setDays} options={[{ value: '30', label: t('30 días') }, { value: '90', label: t('90 días') }, { value: '365', label: t('12 meses') }]} /></div>
      {q.isLoading ? <PageLoader /> : q.isError ? <ErrorBox message={errorMessage(q.error)} /> : (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label={t('Tiendas abiertas')} value={sum('opened')} />
            <StatCard label={t('Activas')} value={sum('active')} hint={t('Con {n} productos publicados o más', { n: kit.activeMinProducts })} />
            <StatCard label={t('Con método de cobro')} value={sum('payout')} />
            <StatCard label={t('Con ventas')} value={sum('sold')} />
          </div>
          <Card className="mt-5">
            <CardHeader title={t('Tiendas captadas por canal')} subtitle={t('Según el enlace con el que la persona llegó por primera vez, si se registró dentro de {n} días.', { n: kit.attributionDays })} />
            {rows.length ? (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead className="text-left text-xs text-muted"><tr><th className="px-5 py-2">{t('Canal')}</th><th>{t('Campaña')}</th><th>{t('Abiertas')}</th><th>{t('Activas')}</th><th>{t('Con método de cobro')}</th><th>{t('Con ventas')}</th><th className="pr-5">{t('Activas / abiertas')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r, i) => (
                    <tr key={i}><td className="px-5 py-2 font-semibold">{r.source ? (r.channel ?? `${r.source}${r.medium ? ` / ${r.medium}` : ''}`) : <span className="text-muted">{t('Sin origen')}</span>}</td>
                      <td className="text-muted">{r.campaign ?? '—'}</td><td>{r.opened}</td><td>{r.active}</td><td>{r.payout}</td><td>{r.sold}</td><td className="pr-5">{rate(r.active, r.opened)}</td></tr>
                  ))}
                </tbody>
              </table></div>
            ) : <Empty title={t('No se abrieron tiendas en este periodo')} />}
          </Card>
          <p className="mt-3 text-xs text-muted">{t('«Sin origen»: tiendas que llegaron sin enlace de campaña, o cuyo navegador no guardó la campaña (sin permiso de cookies de análisis, en otra pestaña o en otro dispositivo).')}</p>
        </>
      )}
    </>
  );
}

const newId = (p: string) => `${p}${Date.now().toString(36)}`;

function Settings({ data, onSaved }: { data: KitResponse; onSaved: () => void }) {
  const [k, setK] = useState<Kit>(data.kit);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const languages = useLanguageCheck();
  useEffect(() => setK(data.kit), [data.kit]);
  const setCh = (i: number, p: Partial<Channel>) => setK({ ...k, channels: k.channels.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const setStep = (i: number, p: Partial<PlanStep>) => setK({ ...k, plan: k.plan.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setTp = (i: number, p: Partial<Template>) => setK({ ...k, templates: k.templates.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const save = (done?: () => void) => languages.check(templateGaps(k.templates), () => commit(done));
  useUnsavedChanges({ dirty: JSON.stringify(k) !== JSON.stringify(data.kit), where: [t('Captación de vendedores')], save });
  const commit = async (done?: () => void) => {
    setBusy(true);
    try {
      await put('/admin/recruitment', { kit: k });
      toast.success(t('Captación guardada.'));
      onSaved();
      done?.();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <>
      {languages.dialog}
      <Card>
        <CardHeader title={t('General')} action={<Button onClick={() => save()} loading={busy}><Save /> {t('Guardar')}</Button>} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 xl:grid-cols-4">
          <Field label={t('Página de destino')} hint={t('Ruta del sitio a la que llevan los enlaces.')}><Input value={k.landingPath} onChange={(e) => setK({ ...k, landingPath: e.target.value })} /></Field>
          <Field label={t('Campaña (utm_campaign)')}><Input value={k.campaign} onChange={(e) => setK({ ...k, campaign: e.target.value })} /></Field>
          <Field label={t('Días para atribuir')} hint={t('Entre la primera visita y el registro (1 a 180).')}><Input type="number" min={1} max={180} value={k.attributionDays} onChange={(e) => setK({ ...k, attributionDays: Number(e.target.value) })} /></Field>
          <Field label={t('Productos para «activa»')} hint={t('Productos publicados que necesita una tienda para contar como activa.')}><Input type="number" min={1} max={50} value={k.activeMinProducts} onChange={(e) => setK({ ...k, activeMinProducts: Number(e.target.value) })} /></Field>
        </div>
      </Card>
      <Card className="mt-5">
        <CardHeader title={t('Seguimiento de prospectos')} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-3">
          <Field label={t('Días hasta el seguimiento')} hint={t('Fecha que se propone al agregar un prospecto (1 a 60).')}><Input type="number" min={1} max={60} value={k.followUpDays} onChange={(e) => setK({ ...k, followUpDays: Number(e.target.value) })} /></Field>
          <Field label={t('Mensaje de seguimiento')} hint={t('Plantilla que abre el botón de WhatsApp de cada prospecto, en su idioma.')}>
            <Select value={k.followUpTemplateId ?? ''} onChange={(e) => setK({ ...k, followUpTemplateId: e.target.value || null })}><option value="">—</option>{k.templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.title || tp.id}</option>)}</Select>
          </Field>
          <Field label={t('Borrar descartados tras (días)')} hint={t('Prospectos «No interesado» sin tienda, sin cambios en ese tiempo (7 a 730).')}><Input type="number" min={7} max={730} value={k.discardedRetentionDays} onChange={(e) => setK({ ...k, discardedRetentionDays: Number(e.target.value) })} /></Field>
        </div>
      </Card>
      <Card className="mt-5">
        <CardHeader title={t('Plan de captación')} subtitle={t('Pasos que se crean como tareas al usar «Cargar plan». El día 1 es la fecha de inicio que elijas.')}
          action={<Button size="sm" variant="secondary" onClick={() => setK({ ...k, plan: [...k.plan, { day: (k.plan.at(-1)?.day ?? 0) + 1, title: '', description: '', channelId: null, templateId: null }] })}><Plus /> {t('Agregar paso')}</Button>} />
        <ul className="divide-y divide-line">
          {k.plan.map((st, i) => (
            <li key={i} className="grid grid-cols-1 gap-2 px-5 py-3 md:grid-cols-[5rem_1fr_10rem_12rem_auto]">
              <Input type="number" min={1} max={365} aria-label={t('Día')} value={st.day} onChange={(e) => setStep(i, { day: Number(e.target.value) })} />
              <div className="grid gap-2">
                <Input value={st.title} maxLength={200} placeholder={t('Título')} onChange={(e) => setStep(i, { title: e.target.value })} />
                <Textarea rows={2} maxLength={1000} value={st.description} placeholder={t('Descripción')} onChange={(e) => setStep(i, { description: e.target.value })} />
              </div>
              <Select aria-label={t('Canal')} value={st.channelId ?? ''} onChange={(e) => setStep(i, { channelId: e.target.value || null })}><option value="">{t('Sin canal')}</option>{k.channels.map((c) => <option key={c.id} value={c.id}>{c.name || c.source}</option>)}</Select>
              <Select aria-label={t('Mensaje')} value={st.templateId ?? ''} onChange={(e) => setStep(i, { templateId: e.target.value || null })}><option value="">{t('Sin mensaje')}</option>{k.templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.title || tp.id}</option>)}</Select>
              <Button size="sm" variant="ghost" aria-label={t('Eliminar')} onClick={() => setK({ ...k, plan: k.plan.filter((_, j) => j !== i) })}><Trash2 /></Button>
            </li>
          ))}
        </ul>
        {!k.plan.length && <Empty title={t('El plan no tiene pasos')} />}
      </Card>
      <Card className="mt-5">
        <CardHeader title={t('Canales')} subtitle={t('La fuente y el medio van en el enlace (utm_source y utm_medium).')} action={<Button size="sm" variant="secondary" onClick={() => setK({ ...k, channels: [...k.channels, { id: newId('c'), name: '', source: '', medium: 'social', active: true }] })}><Plus /> {t('Agregar canal')}</Button>} />
        <ul className="divide-y divide-line">
          {k.channels.map((c, i) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <Input className="w-48" value={c.name} placeholder={t('Nombre')} onChange={(e) => setCh(i, { name: e.target.value })} />
              <Input className="w-40" value={c.source} placeholder="utm_source" onChange={(e) => setCh(i, { source: e.target.value })} />
              <Input className="w-36" value={c.medium} placeholder="utm_medium" onChange={(e) => setCh(i, { medium: e.target.value })} />
              <label className="flex items-center gap-2 text-sm"><Switch checked={c.active} onCheckedChange={(v) => setCh(i, { active: v })} /> {t('Activo')}</label>
              <Button size="sm" variant="ghost" aria-label={t('Eliminar')} onClick={() => setK({ ...k, channels: k.channels.filter((_, j) => j !== i), templates: k.templates.map((x) => ({ ...x, channelIds: x.channelIds.filter((id) => id !== c.id) })), plan: k.plan.map((x) => (x.channelId === c.id ? { ...x, channelId: null } : x)) })}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="mt-5">
        <CardHeader title={t('Plantillas de mensajes')} subtitle={t('Usa {comision}, {retiro_minimo}, {dias_retencion} y {enlace}: se llenan con los valores reales. Sin canales marcados, la plantilla sirve para todos.')}
          action={<Button size="sm" variant="secondary" onClick={() => { const id = newId('t'); setK({ ...k, templates: [...k.templates, { id, title: '', channelIds: [], texts: { es: '', en: '', fr: '', ht: '', pt: '' } }] }); setOpen(id); }}><Plus /> {t('Agregar plantilla')}</Button>} />
        <ul className="divide-y divide-line">
          {k.templates.map((tp, i) => (
            <li key={tp.id} className="px-5 py-3">
              <div className="flex items-center gap-3">
                <button type="button" className="flex-1 text-left font-semibold" onClick={() => setOpen(open === tp.id ? null : tp.id)}>{tp.title || t('(sin título)')}</button>
                <span className="text-xs text-muted">{LANGS.filter((l) => tp.texts[l.value]).map((l) => l.value.toUpperCase()).join(' · ')}</span>
                <Button size="sm" variant="ghost" aria-label={t('Eliminar')} onClick={() => setK({ ...k, templates: k.templates.filter((_, j) => j !== i), followUpTemplateId: k.followUpTemplateId === tp.id ? null : k.followUpTemplateId, plan: k.plan.map((x) => (x.templateId === tp.id ? { ...x, templateId: null } : x)) })}><Trash2 /></Button>
              </div>
              {open === tp.id && (
                <div className="mt-3 grid gap-3">
                  <Field label={t('Título')}><Input value={tp.title} maxLength={80} onChange={(e) => setTp(i, { title: e.target.value })} /></Field>
                  <div className="flex flex-wrap gap-3 text-sm">{k.channels.map((c) => (
                    <label key={c.id} className="flex items-center gap-1.5"><input type="checkbox" checked={tp.channelIds.includes(c.id)} onChange={(e) => setTp(i, { channelIds: e.target.checked ? [...tp.channelIds, c.id] : tp.channelIds.filter((x) => x !== c.id) })} /> {c.name || c.source}</label>
                  ))}</div>
                  {LANGS.map((l) => (
                    <Field key={l.value} label={l.label} required={l.value === 'es'}><Textarea rows={4} maxLength={3000} value={tp.texts[l.value]} onChange={(e) => setTp(i, { texts: { ...tp.texts, [l.value]: e.target.value } })} /></Field>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <div className="mt-5 flex justify-end"><Button onClick={() => save()} loading={busy}><Save /> {t('Guardar')}</Button></div>
    </>
  );
}

/** Admin → Captación de vendedores: messages ready to copy, tracked links with QR, and the recruited-stores report. */
export default function RecruitmentPage() {
  const qc = useQueryClient();
  const q = useQuery<KitResponse>({ queryKey: ['admin-recruitment'], queryFn: () => get('/admin/recruitment') });
  const [tab, setTab] = useState<'prospects' | 'tasks' | 'messages' | 'links' | 'report' | 'settings'>('prospects');
  if (q.isLoading) return <PageLoader />;
  if (q.isError || !q.data) return <ErrorBox message={errorMessage(q.error)} />;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Captación de vendedores') }]} title={t('Captación de vendedores')} description={t('Prospectos con su avance real, el plan de tareas, mensajes listos para copiar y qué canal trae tiendas de verdad.')}
        actions={<Pills value={tab} onChange={(v) => v !== tab && leaveSafely(() => setTab(v))} options={[{ value: 'prospects', label: t('Prospectos') }, { value: 'tasks', label: t('Tareas') }, { value: 'messages', label: t('Mensajes') }, { value: 'links', label: t('Enlaces y QR') }, { value: 'report', label: t('Informe') }, { value: 'settings', label: t('Ajustes') }]} />} />
      {tab === 'prospects' && <Prospects data={q.data} />}
      {tab === 'tasks' && <Tasks data={q.data} onOpenMessages={() => setTab('messages')} />}
      {tab === 'messages' && <Messages data={q.data} />}
      {tab === 'links' && <Links data={q.data} />}
      {tab === 'report' && <Report kit={q.data.kit} />}
      {tab === 'settings' && <Settings data={q.data} onSaved={() => qc.invalidateQueries({ queryKey: ['admin-recruitment'] })} />}
    </>
  );
}
