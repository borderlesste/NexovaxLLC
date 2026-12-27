'use client';
import { ShippoCarriers } from '@/components/admin/shippo-carriers';
import { Globe2, MapPin, Plus, Store, Trash2, Truck } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { RateZone } from '@/components/admin/rate-zone';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function Shipping() {
  const { s, set } = useSettingsForm();
  const cur = s['marketplace.currency'];
  const rates = s['shipping.rates'] as any[];
  const pickup = s['shipping.pickup'];
  const locations = s['shipping.locations'];
  const setPickup = (k: string, v: string | boolean) => set('shipping.pickup', { ...pickup, [k]: v });
  const setRateRow = (i: number, k: string, v: any) => set('shipping.rates', rates.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <>
      <Card>
        <CardHeader icon={<Truck />} title={t('Transportadoras de Shippo')} subtitle={t('Solo se ofrecen al comprador las que pueden emitir la etiqueta.')} />
        <ShippoCarriers />
      </Card>
      <Card>
        <CardHeader icon={<Globe2 />} title={t('Tarifas en vivo (Shippo)')} subtitle={t('Cotiza con USPS, UPS, DHL Express, Canada Post y más; compra etiquetas y rastrea envíos automáticamente.')} />
        <div className="space-y-3 p-5 text-sm">
          <div className="flex items-center justify-between rounded-xl border border-line p-4">
            <span><b className="block">{t('Usar Shippo cuando la ruta tenga cobertura')}</b><span className="text-xs text-muted">{t('Si una ruta no tiene transportadoras disponibles se ofrecen las tarifas del marketplace.')}</span></span>
            <Switch checked={!!s['shipping.shippo_enabled']} onCheckedChange={(v) => set('shipping.shippo_enabled', v)} />
          </div>
          <p className="text-xs text-muted">{t('Las transportadoras y sus cuentas se administran en el panel de Shippo. Webhook de rastreo: /api/webhooks/shippo?token=… (evento track_updated).')}</p>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Truck />} title={t('Tarifas del marketplace')} subtitle={t('Tarifas fijas de respaldo y retiro en tienda. Cada tarifa se ofrece solo en su zona; si una ruta no tiene tarifa, el comprador no puede pagar ese envío.')} />
        <div className="space-y-3 p-5">
          {rates.map((r, i) => (
            <div key={i} className="grid grid-cols-1 gap-3 rounded-xl border border-line p-4 sm:grid-cols-[110px_1fr_1.4fr_110px_90px_auto]">
              <Field label={t('Código')}><Input value={r.code} onChange={(e) => setRateRow(i, 'code', e.target.value.toUpperCase().replace(/[^A-Z_]/g, ''))} /></Field>
              <Field label={t('Nombre')}><Input rule="businessName" value={r.name} onChange={(e) => setRateRow(i, 'name', e.target.value)} /></Field>
              <Field label={t('Descripción')}><Input value={r.description} onChange={(e) => setRateRow(i, 'description', e.target.value)} /></Field>
              <Field label={`${t('Tarifa')} (${cur})`}><Input rule="money" value={String(r.amount)} onChange={(e) => setRateRow(i, 'amount', e.target.value)} /></Field>
              <Field label={t('Días')}><Input rule="integer" inputMode="numeric" value={String(r.estimated_days)} onChange={(e) => setRateRow(i, 'estimated_days', Number(e.target.value.replace(/\D/g, '') || 0))} /></Field>
              <Button variant="ghost" size="icon" className="self-end" onClick={() => set('shipping.rates', rates.filter((_, j) => j !== i))} aria-label={t('Eliminar')} disabled={rates.length <= 1}><Trash2 /></Button>
              {r.code !== 'PICKUP' && <RateZone rate={r} onChange={(patch) => set('shipping.rates', rates.map((x, j) => (j === i ? { ...x, ...patch } : x)))} />}
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={() => set('shipping.rates', [...rates, { code: 'NUEVO', name: t('Nueva tarifa'), description: '', amount: 0, estimated_days: 3, requires_address: true }])}><Plus /> {t('Agregar tarifa')}</Button>
        </div>
      </Card>
      {pickup && (
        <Card data-store-pickup-settings>
          <CardHeader icon={<Store />} title={t('Retiro en tienda')} subtitle={rates.some((r) => r.code === 'PICKUP')
            ? t('Cuánto espera un pedido en la tienda y qué pasa si nadie lo recoge. Cada tienda decide en su configuración si ofrece el retiro.')
            : t('Hoy no se ofrece: agrega arriba una tarifa con el código PICKUP para que las tiendas puedan ofrecerlo.')} />
          <div className="space-y-4 p-5">
            <div className="grid items-end gap-3 sm:grid-cols-2">
              {([
                ['collectDays', 'Días para recoger', 'Desde que la tienda avisa que está listo (1 a 60).'],
                ['reminderDays', 'Recordatorio', 'Días antes de que termine el plazo. 0 = sin recordatorio.'],
                ['extendDays', 'Días extra', 'Los que se agregan cada vez que la tienda da más tiempo (1 a 60).'],
                ['maxExtensions', 'Veces que puede dar más tiempo', 'Por pedido, de 0 a 10. Soporte no tiene límite.'],
              ] as const).map(([k, label, hint]) => (
                <Field key={k} label={t(label)} hint={t(hint)}>
                  <Input rule="integer" inputMode="numeric" value={String(pickup[k])} onChange={(e) => setPickup(k, e.target.value.replace(/\D/g, ''))} data-pickup-setting={k} />
                </Field>
              ))}
            </div>
            <div className="flex items-center justify-between gap-4 rounded-xl border border-line p-4 text-sm">
              <span><b className="block">{t('Las tiendas nuevas empiezan con el retiro activado')}</b><span className="text-xs text-muted">{t('Las tiendas que ya existen no cambian.')}</span></span>
              <Switch checked={pickup.newStoresEnabled} onCheckedChange={(v) => setPickup('newStoresEnabled', v)} />
            </div>
            {typeof pickup.chooseLocation === 'boolean' && (
              <div className="flex items-center justify-between gap-4 rounded-xl border border-line p-4 text-sm" data-pickup-choose>
                <span><b className="block">{t('El comprador elige el punto de retiro')}</b><span className="text-xs text-muted">{t('Ve las direcciones de la tienda que tienen todo su pedido, con la distancia aproximada, y el stock sale de la que elija. La calle se muestra después de pagar. Si lo apagas, el sistema elige la dirección.')}</span></span>
                <Switch checked={pickup.chooseLocation} onCheckedChange={(v) => setPickup('chooseLocation', v)} />
              </div>
            )}
            <p className="text-xs text-muted">{t('Al terminar el plazo se avisa al comprador y a la tienda, pero nada se cancela solo: la tienda da más tiempo o cancela el pedido, y el reembolso lo emite un administrador.')}</p>
          </div>
        </Card>
      )}
      {locations && (
        <Card data-store-locations-settings>
          <CardHeader icon={<MapPin />} title={t('Varias direcciones por tienda')} subtitle={t('Cada tienda puede registrar varias direcciones y repartir su stock entre ellas.')} />
          <div className="space-y-4 p-5 text-sm">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-line p-4">
              <span><b className="block">{t('Las tiendas pueden agregar direcciones')}</b><span className="text-xs text-muted">{t('Si lo apagas nadie puede agregar más, pero las que ya existen siguen funcionando con su stock y sus pedidos.')}</span></span>
              <Switch checked={locations.enabled} onCheckedChange={(v) => set('shipping.locations', { ...locations, enabled: v })} />
            </div>
            <Field label={t('Direcciones por tienda')} hint={t('Cuántas puede tener cada una, contando la principal (2 a 50).')} className="sm:max-w-sm">
              <Input rule="integer" inputMode="numeric" value={String(locations.maxPerStore)} onChange={(e) => set('shipping.locations', { ...locations, maxPerStore: e.target.value.replace(/\D/g, '') })} data-locations-max />
            </Field>
            <p className="text-xs text-muted">{t('Cada pedido sale de una dirección con todo el stock, primero de las del país del comprador. Si el pedido de una tienda sale de dos direcciones, se cobran dos envíos y no se ofrece el retiro en tienda.')}</p>
          </div>
        </Card>
      )}
    </>
  );
}

export default function ShippingPage() {
  return <SettingsPage title={t('Envíos')}><Shipping /></SettingsPage>;
}
