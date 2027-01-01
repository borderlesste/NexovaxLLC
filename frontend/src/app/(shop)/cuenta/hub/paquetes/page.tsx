'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ChevronLeft, ChevronRight, History, KeyRound, Lock, PackageCheck, PackageOpen, PackagePlus, Search, Undo2, UserCheck, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, errorMessage, get, post, put, upload } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useSellerStatsRows } from '@/lib/config';
import { cn, fmtDateTime, money, num } from '@/lib/utils';
import { HUB_SIZES, hubDay, hubPackageStatus, hubSizeHint, hubSizeLabel, type HubSize } from '@/lib/hubs';
import { HubDataForm } from '@/components/hubs/hub-data-form';
import { HubPhotoInput } from '@/components/hubs/hub-photo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { PagedList } from '@/components/ui/paged-list';
import { Checkbox, Dialog, Empty, ErrorBox, PageLoader, Segmented } from '@/components/ui/misc';

type Item = { id: string; boxCode: string; orderNumber: string; status: string; size: HubSize; recipient: string; store: string; sentAt: string; receivedAt: string; deadline: string; closedAt: string; locked: boolean; damaged: boolean };
type Tab = 'coming' | 'stored' | 'returning' | 'done' | 'data';

/** The box is here: photo, size and state. */
function CheckInDialog({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: (panel: any) => void }) {
  const [size, setSize] = useState<HubSize>(item.size);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [damaged, setDamaged] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const pick = (f: File) => { setFile(f); setPreview(URL.createObjectURL(f)); };
  const save = async () => {
    setBusy(true);
    try {
      const form = new FormData();
      form.set('size', size);
      form.set('damaged', String(damaged));
      if (damaged) form.set('note', note.trim());
      form.set('file', file!);
      onDone(await upload(`/me/hub/packages/${item.id}/check-in`, form));
      toast.success(t('Paquete recibido. El comprador ya tiene su código.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Recibir el paquete {code}', { code: item.boxCode })} description={`${item.store} · ${item.orderNumber}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={save} loading={busy} disabled={!file || (damaged && !note.trim())} data-hub-checkin-save><PackagePlus /> {t('Confirmar recepción')}</Button></>}>
      <div className="space-y-5 text-sm">
        <p className="rounded-lg bg-surface p-3">{t('Comprueba que en la caja está escrito {code}. Si no coincide, no la recibas.', { code: item.boxCode })}</p>
        <div>
          <p className="mb-2 font-semibold">{t('Foto de la caja, con el código a la vista')}<span className="ml-0.5 text-red-500">*</span></p>
          <HubPhotoInput label={file ? t('Cambiar la foto') : t('Tomar la foto')} preview={preview} onPick={pick} />
        </div>
        <div>
          <p className="mb-2 font-semibold">{t('Tamaño de la caja')}</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {HUB_SIZES.map((s) => (
              <label key={s} className={cn('cursor-pointer rounded-xl border p-3', size === s ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
                <span className="flex items-center gap-2 font-semibold"><input type="radio" name="size" checked={size === s} onChange={() => setSize(s)} className="size-4 accent-brand-600" /> {hubSizeLabel(s)}</span>
                <span className="mt-1 block text-xs text-muted">{hubSizeHint(s)}</span>
              </label>
            ))}
          </div>
          {size !== item.size && <p className="mt-2 text-xs text-amber-700">{t('La tienda declaró {size}. Lo anotaremos para revisarlo; el comprador no paga más.', { size: hubSizeLabel(item.size).toLowerCase() })}</p>}
        </div>
        <Checkbox checked={damaged} onChange={setDamaged} label={t('La caja llegó dañada o abierta')} />
        {damaged && <Field label={t('Qué le pasa a la caja')} required><Textarea rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
      </div>
    </Dialog>
  );
}

const CodeInput = ({ value, onChange, onEnter, autoFocus }: { value: string; onChange: (v: string) => void; onEnter: () => void; autoFocus?: boolean }) => (
  <Input autoFocus={autoFocus} inputMode="numeric" autoComplete="off" maxLength={7} value={value} placeholder="000000" onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
    onKeyDown={(e) => { if (e.key === 'Enter' && value.length === 6) onEnter(); }} className="h-14 text-center font-mono text-2xl tracking-[0.4em]" data-hub-code-input />
);

const LockedNote = () => <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"><Lock className="size-4 shrink-0" /> {t('Bloqueado por varios códigos incorrectos. No lo entregues: nuestro equipo lo revisa y el comprador recibirá un código nuevo.')}</p>;

/** The person comes for the box: first their code is checked and their name appears; then it is handed over. */
function PickupDialog({ item, onClose, onChanged }: { item: Item; onClose: () => void; onChanged: () => void }) {
  const [locked, setLocked] = useState(item.locked);
  const [code, setCode] = useState('');
  const [who, setWho] = useState<{ recipient: string; orderNumber: string; boxCode: string; store: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (confirm: boolean) => {
    setBusy(true);
    setError('');
    try {
      const r = await post(`/me/hub/packages/${item.id}/pickup`, { code, confirm });
      if (!confirm) return setWho(r);
      toast.success(t('Paquete entregado.'));
      onChanged();
      onClose();
    } catch (e) {
      setWho(null);
      setCode('');
      setError(errorMessage(e));
      if (e instanceof ApiError && e.code === 'HUB_PACKAGE_LOCKED') setLocked(true);
      // Locked, already handed over or sent back meanwhile: the lists behind are old.
      if (e instanceof ApiError && e.code !== 'HUB_CODE_INVALID') onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title={t('Entregar el paquete {code}', { code: item.boxCode })} description={`${item.store} · ${item.orderNumber}`}
      footer={who
        ? <><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={() => send(true)} loading={busy} data-hub-deliver><PackageCheck /> {t('Marcar como entregado')}</Button></>
        : <><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={() => send(false)} loading={busy} disabled={code.length !== 6 || locked} data-hub-verify><KeyRound /> {t('Verificar')}</Button></>}>
      {who ? (
        <div className="space-y-4 text-sm" data-hub-verified>
          <div className="rounded-xl bg-emerald-50 p-4 text-emerald-900">
            <p className="flex items-center gap-2 font-semibold"><UserCheck className="size-5" /> {t('Código correcto')}</p>
            <p className="mt-2 text-xl font-extrabold">{who.recipient}</p>
            <p>{t('Pedido {n}', { n: who.orderNumber })} · {who.store}</p>
          </div>
          <p>{t('Entrega la caja {code} y márcala como entregada. Este paso no se puede deshacer.', { code: who.boxCode })}</p>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          {locked ? <LockedNote /> : (
            <>
              <p>{t('Pide el código de 6 números que el comprador ve en su pedido. No aceptes otra prueba en su lugar.')}</p>
              <CodeInput value={code} onChange={setCode} onEnter={() => send(false)} autoFocus />
            </>
          )}
          {error && !locked && <p className="font-semibold text-red-600" role="alert">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

/** Nobody collected it: the store takes it back with its own code. */
function ReturnDialog({ item, onClose, onDone, onChanged }: { item: Item; onClose: () => void; onDone: (panel: any) => void; onChanged: () => void }) {
  const [locked, setLocked] = useState(item.locked);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      onDone(await post(`/me/hub/packages/${item.id}/return`, { code }));
      toast.success(t('Paquete devuelto a la tienda.'));
    } catch (e) {
      setCode('');
      setError(errorMessage(e));
      if (e instanceof ApiError && e.code === 'HUB_PACKAGE_LOCKED') setLocked(true);
      if (e instanceof ApiError && e.code !== 'HUB_CODE_INVALID') onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title={t('Devolver el paquete {code}', { code: item.boxCode })} description={`${item.store} · ${item.orderNumber}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={send} loading={busy} disabled={code.length !== 6 || locked} data-hub-return><Undo2 /> {t('Marcar como devuelto')}</Button></>}>
      <div className="space-y-3 text-sm">
        {locked ? <LockedNote /> : (
          <>
            <p>{t('Pide a la persona de la tienda su código de 6 números y entrégale la caja.')}</p>
            <CodeInput value={code} onChange={setCode} onEnter={send} autoFocus />
          </>
        )}
        {error && !locked && <p className="font-semibold text-red-600" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

function Rows({ items, country, onOpen, empty }: { items: Item[]; country: string; onOpen: (i: Item) => void; empty: string }) {
  const pageSize = useSellerStatsRows().accountListRows;
  if (!items.length) return <Empty icon={<PackageOpen />} title={empty} />;
  return (
    <PagedList always items={items} pageSize={pageSize} label="paquetes">{(page) => <ul className="divide-y divide-line">
      {page.map((i) => {
        const [label, tone] = hubPackageStatus(i.status);
        const open = ['SENT', 'AT_HUB', 'TO_RETURN'].includes(i.status);
        const when = i.closedAt ? fmtDateTime(i.closedAt) : i.status === 'AT_HUB' ? t('Hasta el {d}', { d: hubDay(i.deadline, country) }) : i.status === 'SENT' ? t('Enviado el {d}', { d: fmtDateTime(i.sentAt) }) : t('Recibido el {d}', { d: fmtDateTime(i.receivedAt) });
        const body = (
          <>
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-mono text-base font-bold tracking-wider">{i.boxCode}</p>
              <p className="text-muted">{i.recipient} · {i.store}</p>
              <p className="text-xs text-muted">{i.orderNumber} · {hubSizeLabel(i.size)} · {when}</p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Badge tone={tone}>{label}</Badge>
              {i.locked && <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700"><Lock className="size-3" /> {t('Bloqueado')}</span>}
              {i.damaged && <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700"><AlertTriangle className="size-3" /> {t('Dañado')}</span>}
            </div>
          </>
        );
        return (
          <li key={i.id} data-hub-row={i.status}>
            {open ? <button onClick={() => onOpen(i)} className="flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-surface">{body}<ChevronRight className="size-4 shrink-0 text-muted" /></button> : <div className="flex items-center gap-3 px-5 py-4">{body}</div>}
          </li>
        );
      })}
    </ul>}</PagedList>
  );
}

/** Mi cuenta → Punto Hub → Paquetes: what the person in charge does at the counter, made for a phone. */
export default function MyHubPackagesPage() {
  const qc = useQueryClient();
  const key = ['my-hub-packages'];
  const q = useQuery({ queryKey: key, queryFn: () => get('/me/hub/packages'), retry: false, refetchInterval: 60_000 });
  const [tab, setTab] = useState<Tab>('coming');
  const [text, setText] = useState('');
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<Item[] | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [saving, setSaving] = useState(false);
  const back = <Link href="/cuenta/hub" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700"><ChevronLeft className="size-4" /> {t('Punto Hub')}</Link>;
  if (q.isLoading) return <PageLoader />;
  if (!q.data)
    return (
      <div className="space-y-4">{back}
        {q.error instanceof ApiError && [404, 503].includes(q.error.status)
          ? <Card><Empty icon={<Warehouse />} title={t('Todavía no tienes paquetes que gestionar')} description={t('Esta página es para los Hubs aprobados. Te avisaremos cuando empiece la operación en tu zona.')} /></Card>
          : <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />}
      </div>
    );
  const { hub, load, coming, stored, returning, done } = q.data;
  const refresh = () => { setFound(null); void q.refetch(); };
  const saved = (panel: any) => { qc.setQueryData(key, panel); setItem(null); setFound(null); setText(''); };
  const find = async () => {
    if (!text.trim()) return;
    setFinding(true);
    try {
      const rows = await get<Item[]>(`/me/hub/packages/find?q=${encodeURIComponent(text.trim())}`);
      setFound(rows);
      if (rows.length === 1 && ['SENT', 'AT_HUB', 'TO_RETURN'].includes(rows[0].status)) setItem(rows[0]);
    } catch (e) {
      setFound(null);
      toast.error(errorMessage(e));
    } finally {
      setFinding(false);
    }
  };
  const saveHub = async (v: any) => {
    setSaving(true);
    try {
      qc.setQueryData(key, await put('/me/hub/packages/hub', v));
      void qc.invalidateQueries({ queryKey: ['my-hub'] });
      toast.success(t('Datos guardados.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-5" data-hub-packages>
      {back}
      <div>
        <h1 className="text-3xl font-extrabold">{t('Paquetes de tu Hub')}</h1>
        <p className="text-muted">{hub.name} · {t('{a} de {b} paquetes · {c} de {d} en valor', { a: num(load.packages), b: num(hub.capacityPackages), c: money(load.value, hub.currency), d: money(hub.maxHeldValue, hub.currency) })}</p>
      </div>
      {hub.status === 'SUSPENDED' && <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800"><b>{t('Tu Hub está suspendido: no recibirás paquetes nuevos, pero termina de entregar los que tienes.')}</b> {hub.statusReason}</p>}
      <Card className="p-5">
        <Field label={t('Código de la caja o número del pedido')}>
          <div className="flex gap-2">
            <Input value={text} onChange={(e) => { setText(e.target.value); setFound(null); }} onKeyDown={(e) => e.key === 'Enter' && find()} maxLength={40} autoCapitalize="characters" autoComplete="off" className="h-12 text-lg uppercase" data-hub-find />
            <Button className="h-12" onClick={find} loading={finding} disabled={!text.trim()}><Search /> {t('Buscar')}</Button>
          </div>
        </Field>
        {found && <div className="-mx-5 -mb-5 mt-4 border-t border-line"><Rows items={found} country={hub.countryCode} onOpen={setItem} empty={t('No hay paquetes')} /></div>}
      </Card>
      <Card>
        <Segmented className="px-3" value={tab} onChange={setTab} options={[
          { value: 'coming', label: t('Por recibir'), count: coming.length },
          { value: 'stored', label: t('Por entregar'), count: stored.length },
          { value: 'returning', label: t('Por devolver'), count: returning.length },
          { value: 'done', label: <span className="inline-flex items-center gap-1.5"><History className="size-4" /> {t('Historial')}</span> },
          { value: 'data', label: t('Mi punto') },
        ]} />
        {tab === 'coming' && <Rows key="coming" items={coming} country={hub.countryCode} onOpen={setItem} empty={t('No hay paquetes en camino')} />}
        {tab === 'stored' && <Rows key="stored" items={stored} country={hub.countryCode} onOpen={setItem} empty={t('No hay paquetes esperando')} />}
        {tab === 'returning' && <Rows key="returning" items={returning} country={hub.countryCode} onOpen={setItem} empty={t('No hay paquetes por devolver')} />}
        {tab === 'done' && <Rows key="done" items={done} country={hub.countryCode} onOpen={setItem} empty={t('Sin movimientos en los últimos 30 días')} />}
        {tab === 'data' && (
          <div className="space-y-4 p-5">
            <p className="text-sm text-muted">{t('Los compradores y las tiendas ven estos datos. Para cambiar el nombre, el responsable o la dirección, escríbenos desde Mis reportes.')}</p>
            <HubDataForm hub={hub} busy={saving} onSave={saveHub} />
          </div>
        )}
      </Card>
      {item?.status === 'SENT' && <CheckInDialog key={item.id} item={item} onClose={() => setItem(null)} onDone={saved} />}
      {item?.status === 'AT_HUB' && <PickupDialog key={item.id} item={item} onClose={() => setItem(null)} onChanged={refresh} />}
      {item?.status === 'TO_RETURN' && <ReturnDialog key={item.id} item={item} onClose={() => setItem(null)} onDone={saved} onChanged={refresh} />}
    </div>
  );
}
