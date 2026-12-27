'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, PackageCheck } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';

const KEY = ['seller-store-pickup'];

/** Whether buyers can collect their orders at the store, and what they need to know to do it. */
export function StorePickupCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get('/seller/store/pickup') });
  if (!q.data) return null;
  return <PickupForm key={JSON.stringify([q.data.enabled, q.data.hours, q.data.instructions])} d={q.data} />;
}

function PickupForm({ d }: { d: any }) {
  const qc = useQueryClient();
  const saved = { enabled: d.enabled as boolean, hours: d.hours as string, instructions: d.instructions as string };
  const [f, setF] = useState(saved);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      const r = await put('/seller/store/pickup', f);
      toast.success(f.enabled ? t('Retiro en tienda guardado.') : t('Retiro en tienda apagado.'));
      done?.();
      qc.setQueryData(KEY, r);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty, where: [t('Retiro en tienda')], save });
  const a = d.address;
  return (
    <Card data-store-pickup>
      <CardHeader icon={<PackageCheck />} title={t('Retiro en tienda')} subtitle={t('Los compradores de tu país pueden recoger sus pedidos en tu dirección de despacho.')}
        action={<Switch checked={f.enabled} onCheckedChange={(enabled) => setF({ ...f, enabled })} disabled={!a} aria-label={t('Retiro en tienda')} data-store-pickup-switch />} />
      <div className="space-y-4 p-5 text-sm">
        {!d.offered && <p className="rounded-lg bg-surface p-3 text-muted">{t('El marketplace no ofrece el retiro en tienda en este momento. Lo que guardes aquí se usará cuando vuelva a estar disponible.')}</p>}
        {!a ? <p className="rounded-lg bg-amber-50 p-3 text-amber-800">{t('Agrega primero tu dirección de despacho.')}</p> : (
          <p><span className="text-muted">{t('Dirección de retiro')}: </span><b>{[a.line1, a.line2, a.city, a.region, a.postalCode, countryName(a.countryCode)].filter(Boolean).join(', ')}</b><br />
            <span className="text-xs text-muted">{t('El comprador ve la dirección completa después de comprar. Es la misma de «Dirección de despacho».')}</span></p>
        )}
        {f.enabled ? (
          <>
            <Field label={t('Horario de retiro')} hint={t('Hasta {n} caracteres.', { n: 200 })}>
              <Input value={f.hours} maxLength={200} placeholder={t('Ej.: lunes a sábado, de 9:00 a 18:00')} onChange={(e) => setF({ ...f, hours: e.target.value })} data-store-pickup-hours />
            </Field>
            <Field label={t('Instrucciones para el comprador')} hint={t('Hasta {n} caracteres.', { n: 500 })}>
              <Textarea rows={3} value={f.instructions} maxLength={500} placeholder={t('Ej.: entra por la puerta lateral y muestra tu código en caja.')} onChange={(e) => setF({ ...f, instructions: e.target.value })} data-store-pickup-instructions />
            </Field>
            <p className="text-xs text-muted">
              {t('Cuando marques un pedido como listo, el comprador tendrá {n} días para recogerlo.', { n: d.terms.collectDays })}{' '}
              {d.terms.maxExtensions > 0 && t('Puedes darle {n} días más por pedido (veces permitidas: {v}).', { n: d.terms.extendDays, v: d.terms.maxExtensions })}{' '}
              {t('Si no lo recoge, podrás cancelarlo: el stock vuelve a tu inventario y el comprador recibe su dinero.')}
            </p>
          </>
        ) : <p className="rounded-lg bg-surface p-3 text-muted">{t('Apagado: tus compradores solo pueden elegir envío.')}</p>}
        {d.waiting > 0 && <p className="rounded-lg bg-amber-50 p-3 text-amber-800" data-store-pickup-waiting>{t('Tienes {n} pedidos esperando a que los recojan. Apagar el retiro no los cancela: debes entregarlos.', { n: d.waiting })}</p>}
        <Button className="w-full" onClick={() => save()} loading={busy} disabled={!dirty || !a} data-store-pickup-save><Check /> {t('Guardar retiro en tienda')}</Button>
      </div>
    </Card>
  );
}
