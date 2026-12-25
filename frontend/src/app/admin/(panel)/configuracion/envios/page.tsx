'use client';
import { ShippoCarriers } from '@/components/admin/shippo-carriers';
import { Globe2, Plus, Trash2, Truck } from 'lucide-react';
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
    </>
  );
}

export default function ShippingPage() {
  return <SettingsPage title={t('Envíos')}><Shipping /></SettingsPage>;
}
