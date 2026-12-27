'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MapPin, PackageCheck, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post, put } from '@/lib/api';
import { num } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { leaveSafely, useUnsavedChanges } from '@/lib/unsaved-changes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, Switch } from '@/components/ui/misc';
import { cityLine, GeoFields, PhoneInput } from '@/components/shop/geo-fields';

export interface StoreLocation {
  id: string; label: string; main: boolean; city: string; region: string | null; countryCode: string;
  /** Only for members who can change the store's settings. */
  contactName?: string; line1?: string; line2?: string | null; postalCode?: string | null; phone?: string;
  pickup: { enabled: boolean; hours: string; instructions: string };
  units: number; reserved: number; skus: number; pending: number;
}
export interface StoreLocations {
  enabled: boolean; max: number; canAdd: boolean; pickupOffered: boolean; buyerChooses?: boolean;
  terms: { collectDays: number; reminderDays: number; extendDays: number; maxExtensions: number };
  locations: StoreLocation[];
}

const KEY = ['seller-locations'];
/** The addresses of the store. An API without them yet answers 404: the store keeps working with one. */
export const useStoreLocations = (enabled = true) => useQuery({ queryKey: KEY, queryFn: () => get<StoreLocations>('/seller/locations'), retry: false, enabled });
/** Several addresses are in use or can be added: the screens for one address are not enough. */
export const usesLocations = (d?: StoreLocations) => !!d && (d.locations.length > 1 || (d.enabled && d.locations.length === 1));

export function LocationsCard({ d, onChanged }: { d: StoreLocations; onChanged: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<StoreLocation | 'new' | null>(null);
  const [closing, setClosing] = useState<StoreLocation | null>(null);
  const [busy, setBusy] = useState('');
  const done = (r: StoreLocations) => {
    qc.setQueryData(KEY, r);
    qc.invalidateQueries({ queryKey: ['inventory'] });
    qc.invalidateQueries({ queryKey: ['inventory-movements'] });
    onChanged();
  };
  const makeMain = async (l: StoreLocation) => {
    setBusy(l.id);
    try {
      done(await post(`/seller/locations/${l.id}/main`, {}));
      toast.success(t('«{a}» es ahora tu dirección principal.', { a: l.label }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <Card data-store-locations>
      <CardHeader icon={<MapPin />} title={t('Direcciones de la tienda')} subtitle={t('De aquí salen tus pedidos. Cada dirección tiene su propio stock.')} />
      <ul className="divide-y divide-line text-sm">
        {d.locations.map((l) => (
          <li key={l.id} className="space-y-2 p-5" data-location={l.id}>
            <div className="flex flex-wrap items-center gap-2">
              <b className="min-w-0 break-words text-base">{l.label}</b>
              {l.main && <Badge tone="violet"><Star className="size-3" /> {t('Principal')}</Badge>}
              {d.pickupOffered && <Badge tone={l.pickup.enabled ? 'green' : 'gray'}><PackageCheck className="size-3" /> {l.pickup.enabled ? t('Con retiro en tienda') : t('Sin retiro en tienda')}</Badge>}
            </div>
            <p className="text-muted">{[l.line1, l.line2, cityLine(l)].filter(Boolean).join(' · ')}</p>
            <p className="text-xs text-muted">
              {t('Unidades: {a} · Variantes con stock: {b}', { a: num(l.units), b: num(l.skus) })}
              {l.pending > 0 && <span className="font-semibold text-amber-700"> · {t('Pedidos por entregar: {n}', { n: num(l.pending) })}</span>}
            </p>
            {l.line1 !== undefined && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" variant="secondary" onClick={() => setForm(l)} data-location-edit><Pencil /> {t('Editar')}</Button>
                {!l.main && <Button size="sm" variant="ghost" onClick={() => makeMain(l)} loading={busy === l.id} data-location-main><Star /> {t('Hacer principal')}</Button>}
                {!l.main && <Button size="sm" variant="ghost" onClick={() => setClosing(l)} data-location-close><Trash2 /> {t('Cerrar dirección')}</Button>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {d.canAdd && <div className="border-t border-line p-5"><Button variant="outline" className="w-full" onClick={() => setForm('new')} data-location-add><Plus /> {t('Agregar dirección')}</Button></div>}
      <p className="border-t border-line px-5 py-4 text-xs text-muted">
        {t('Cada pedido sale de una dirección que tenga todo el stock, primero de las que están en el país del comprador. La principal tiene preferencia. Los pedidos ya comprados conservan la dirección que tenían.')}{' '}
        {d.pickupOffered && d.buyerChooses && <>{t('Si el comprador prefiere recogerlo, sale de la dirección que él elija entre las que ofrecen retiro. Antes de pagar solo ve la ciudad y el horario.')}{' '}</>}
        {!d.enabled ? t('El marketplace no permite agregar más direcciones en este momento. Las que ya tienes siguen funcionando.') : t('Puedes tener hasta {n} direcciones.', { n: d.max })}
      </p>
      {form && <LocationDialog d={d} l={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={done} />}
      {closing && <CloseDialog d={d} l={closing} onClose={() => setClosing(null)} onSaved={done} />}
    </Card>
  );
}

function LocationDialog({ d, l, onClose, onSaved }: { d: StoreLocations; l: StoreLocation | null; onClose: () => void; onSaved: (r: StoreLocations) => void }) {
  const [saved] = useState(() => {
    const main = d.locations.find((x) => x.main);
    return {
      label: l?.label ?? '', contactName: (l ?? main)?.contactName ?? '', line1: l?.line1 ?? '', line2: l?.line2 ?? '', countryCode: (l ?? main)?.countryCode ?? '',
      city: l?.city ?? '', region: l?.region ?? '', postalCode: l?.postalCode ?? '', phone: (l ?? main)?.phone ?? '',
      pickupEnabled: l ? l.pickup.enabled : false, pickupHours: l?.pickup.hours ?? '', pickupInstructions: l?.pickup.instructions ?? '',
    };
  });
  const [f, setF] = useState(saved);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      const body = { ...f, line2: f.line2 || undefined, region: f.region || undefined, postalCode: f.postalCode || undefined };
      const r = l ? await put<StoreLocations>(`/seller/locations/${l.id}`, body) : await post<StoreLocations>('/seller/locations', body);
      toast.success(l ? t('Dirección guardada.') : t('Dirección agregada. Ponle stock desde Inventario o desde cada producto.'));
      onClose();
      onSaved(r);
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty, where: [t('Direcciones de la tienda')], save });
  const close = () => (dirty ? leaveSafely(onClose) : onClose());
  return (
    <Dialog open onOpenChange={(o) => !o && close()} size="lg" title={l ? t('Editar dirección') : t('Agregar dirección')}
      footer={<><Button variant="secondary" onClick={close}>{t('Cancelar')}</Button><Button onClick={() => save()} loading={busy} disabled={!dirty} data-location-save><Check /> {t('Guardar dirección')}</Button></>}>
      <div className="grid gap-3 text-sm" data-location-form>
        <Field label={t('Nombre de la dirección')} required hint={t('Solo lo ves tú y tu equipo.')}><Input value={f.label} maxLength={60} placeholder={t('Ej.: Almacén de Harrisburg')} onChange={(e) => setF({ ...f, label: e.target.value })} data-location-label /></Field>
        <Field label={t('Persona de contacto')} required><Input rule="personName" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></Field>
        <Field label={t('Dirección')} required><Input value={f.line1} onChange={(e) => setF({ ...f, line1: e.target.value })} data-location-line1 /></Field>
        <Field label={t('Apartamento, suite o referencia')}><Input value={f.line2} onChange={(e) => setF({ ...f, line2: e.target.value })} /></Field>
        <GeoFields value={f} onChange={(p) => setF((s) => ({ ...s, ...p }))} />
        <Field label={t('Teléfono')} required><PhoneInput countryCode={f.countryCode} value={f.phone} onChange={(v) => setF((s) => ({ ...s, phone: v }))} required /></Field>
        <div className="mt-2 space-y-3 rounded-xl border border-line p-4">
          <div className="flex items-center justify-between gap-4">
            <span><b className="block">{t('Retiro en tienda')}</b><span className="text-xs text-muted">{t('Los compradores de este país pueden recoger aquí sus pedidos.')}</span></span>
            <Switch checked={f.pickupEnabled} onCheckedChange={(pickupEnabled) => setF((s) => ({ ...s, pickupEnabled }))} />
          </div>
          {!d.pickupOffered && <p className="rounded-lg bg-surface p-3 text-muted">{t('El marketplace no ofrece el retiro en tienda en este momento. Lo que guardes aquí se usará cuando vuelva a estar disponible.')}</p>}
          {f.pickupEnabled && (
            <>
              <Field label={t('Horario de retiro')} hint={t('Hasta {n} caracteres.', { n: 200 })}><Input value={f.pickupHours} maxLength={200} placeholder={t('Ej.: lunes a sábado, de 9:00 a 18:00')} onChange={(e) => setF({ ...f, pickupHours: e.target.value })} /></Field>
              <Field label={t('Instrucciones para el comprador')} hint={t('Hasta {n} caracteres.', { n: 500 })}><Textarea rows={3} value={f.pickupInstructions} maxLength={500} placeholder={t('Ej.: entra por la puerta lateral y muestra tu código en caja.')} onChange={(e) => setF({ ...f, pickupInstructions: e.target.value })} /></Field>
              <p className="text-xs text-muted">
                {t('Cuando marques un pedido como listo, el comprador tendrá {n} días para recogerlo.', { n: d.terms.collectDays })}{' '}
                {d.terms.maxExtensions > 0 && t('Puedes darle {n} días más por pedido (veces permitidas: {v}).', { n: d.terms.extendDays, v: d.terms.maxExtensions })}{' '}
                {t('El comprador ve la dirección completa después de comprar.')}
              </p>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function CloseDialog({ d, l, onClose, onSaved }: { d: StoreLocations; l: StoreLocation; onClose: () => void; onSaved: (r: StoreLocations) => void }) {
  const others = d.locations.filter((x) => x.id !== l.id);
  const [to, setTo] = useState(others.find((x) => x.main)?.id ?? others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const blocked = l.pending > 0 || l.reserved > 0;
  const run = async () => {
    setBusy(true);
    try {
      const r = await post<StoreLocations>(`/seller/locations/${l.id}/close`, l.units > 0 ? { moveTo: to } : {});
      toast.success(t('Dirección cerrada.'));
      onClose();
      onSaved(r);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Cerrar dirección')} description={l.label}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button variant="danger" onClick={run} loading={busy} disabled={blocked} data-location-close-confirm>{t('Cerrar dirección')}</Button></>}>
      <div className="space-y-3 text-sm">
        {blocked ? <p className="rounded-lg bg-amber-50 p-3 text-amber-800">{t('Hay pedidos que salen de esta dirección. Entrégalos o cancélalos antes de cerrarla.')}</p> : (
          <>
            <p>{t('Dejará de usarse en pedidos nuevos y no podrás volver a abrirla. Su historial se conserva.')}</p>
            {l.units > 0 && (
              <Field label={t('Pasar sus {n} unidades a', { n: num(l.units) })}>
                <Select value={to} onChange={(e) => setTo(e.target.value)} data-location-move-to>{others.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select>
              </Field>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
