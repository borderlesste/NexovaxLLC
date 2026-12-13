'use client';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Copy, ExternalLink, ShoppingBag, Store, X } from 'lucide-react';
import { toast } from 'sonner';
import { get } from '@/lib/api';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { useCountries } from '@/components/shop/geo-fields';
import { countryName, t } from '@/lib/i18n';

export interface GoogleIntegrations {
  ga4Enabled: boolean;
  ga4MeasurementId: string;
  merchantFeedEnabled: boolean;
  merchantShippingCountries: string[];
  merchantCondition: 'new' | 'used' | 'refurbished';
  merchantIncludeOutOfStock: boolean;
  merchantStoreAsBrand: boolean;
  merchantHandlingMinDays: number;
  merchantHandlingMaxDays: number;
  merchantTransitMinDays: number;
  merchantTransitMaxDays: number;
  merchantMultiSeller: boolean;
  merchantSellerIdSource: 'ID' | 'SLUG';
  merchantPerSellerFeeds: boolean;
  merchantExcludedSellers: string[];
}

type MerchantStore = { id: string; slug: string; name: string; products: number; externalSellerId: string; excluded: boolean };

const DEFAULTS: GoogleIntegrations = {
  ga4Enabled: false, ga4MeasurementId: '', merchantFeedEnabled: false, merchantShippingCountries: [],
  merchantCondition: 'new', merchantIncludeOutOfStock: false, merchantStoreAsBrand: false,
  merchantHandlingMinDays: 1, merchantHandlingMaxDays: 3, merchantTransitMinDays: 3, merchantTransitMaxDays: 7,
  merchantMultiSeller: false, merchantSellerIdSource: 'ID', merchantPerSellerFeeds: false, merchantExcludedSellers: [],
};

type DayKey = 'merchantHandlingMinDays' | 'merchantHandlingMaxDays' | 'merchantTransitMinDays' | 'merchantTransitMaxDays';

function Toggle({ title, desc, checked, onChange }: { title: string; desc: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line p-4">
      <span className="flex-1"><b className="block text-sm">{title}</b><span className="text-xs text-muted">{desc}</span></span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** Admin → Configuración → Google: Google Analytics 4 and the Merchant Center product feed. */
export function GoogleEditor({ value, siteUrl, defaultCountry, onChange }: { value?: Partial<GoogleIntegrations>; siteUrl: string; defaultCountry: string; onChange: (v: GoogleIntegrations) => void }) {
  const v: GoogleIntegrations = { ...DEFAULTS, ...(value ?? {}) };
  const set = <K extends keyof GoogleIntegrations>(k: K, x: GoogleIntegrations[K]) => onChange({ ...v, [k]: x });
  const all = useCountries();
  const list = v.merchantShippingCountries ?? [];
  const base = (siteUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  const feedUrl = `${base}/feeds/google-merchant.xml`;
  const copyText = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success(t('Copiado.')));
  const copy = () => copyText(feedUrl);
  const stores = useQuery({ queryKey: ['admin-merchant-stores'], queryFn: () => get<MerchantStore[]>('/admin/google/merchant-stores') });
  const excludedIds = v.merchantExcludedSellers ?? [];
  // The external_seller_id shown follows the source chosen here, even before saving.
  const sellerId = (st: MerchantStore) =>
    v.merchantSellerIdSource === 'SLUG' ? st.slug.replace(/[^A-Za-z0-9._~-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || st.id : st.id;
  const storeFeed = (st: MerchantStore) => `${base}/feeds/google-merchant/${st.slug}.xml`;
  return (
    <>
      <Card>
        <CardHeader icon={<BarChart3 />} title={t('Google Analytics 4')} subtitle={t('Mide visitas, productos vistos, carritos, inicios de pago y compras. Solo se carga si el visitante acepta las cookies de analítica; la publicidad personalizada queda siempre desactivada.')} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <Toggle title={t('Activar Google Analytics')} desc={t('Envía los eventos view_item, add_to_cart, begin_checkout y purchase.')} checked={v.ga4Enabled} onChange={(x) => set('ga4Enabled', x)} />
          <Field label={t('ID de medición')} hint={t('En Google Analytics: Administrar → Flujos de datos → Web. Tiene la forma G-XXXXXXXXXX.')}>
            <Input value={v.ga4MeasurementId} placeholder="G-XXXXXXXXXX" maxLength={24} onChange={(e) => set('ga4MeasurementId', e.target.value.toUpperCase().replace(/\s/g, ''))} data-ga4-id />
          </Field>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<ShoppingBag />} title={t('Google Merchant Center')} subtitle={t('Publica un feed con los productos de todas las tiendas para que aparezcan gratis en Google Shopping, Imágenes y la búsqueda. Se actualiza solo cada 15 minutos.')} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <Toggle title={t('Publicar el feed de productos')} desc={t('Incluye los productos publicados de tiendas activas, con foto y precio, en la moneda del marketplace.')} checked={v.merchantFeedEnabled} onChange={(x) => set('merchantFeedEnabled', x)} />
          <div className="rounded-xl border border-line p-4">
            <b className="block text-sm">{t('URL del feed')}</b>
            <span className="text-xs text-muted">{t('Regístrala en Merchant Center → Productos → Fuentes de datos → Agregar fuente → Archivo en una URL.')}</span>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 text-xs" data-feed-url>{feedUrl}</code>
              <Button type="button" variant="outline" size="sm" onClick={copy} aria-label={t('Copiar')}><Copy /></Button>
              {v.merchantFeedEnabled && <Button type="button" variant="outline" size="sm" asChild><a href="/feeds/google-merchant.xml" target="_blank" rel="noreferrer" aria-label={t('Abrir')}><ExternalLink /></a></Button>}
            </div>
          </div>
          <Field label={t('Estado de los productos')} hint={t('Se usa cuando el vendedor no ha indicado la condición del producto.')}>
            <Select value={v.merchantCondition} onChange={(e) => set('merchantCondition', e.target.value as GoogleIntegrations['merchantCondition'])}>
              <option value="new">{t('Nuevo')}</option>
              <option value="refurbished">{t('Reacondicionado')}</option>
              <option value="used">{t('Usado')}</option>
            </Select>
          </Field>
          <Toggle title={t('Incluir productos agotados')} desc={t('Se envían como «agotado» en lugar de quitarlos del feed.')} checked={v.merchantIncludeOutOfStock} onChange={(x) => set('merchantIncludeOutOfStock', x)} />
          <Toggle title={t('Usar el nombre de la tienda como marca')} desc={t('Para productos sin marca. Úsalo solo si las tiendas venden productos propios.')} checked={v.merchantStoreAsBrand} onChange={(x) => set('merchantStoreAsBrand', x)} />
          <div className="rounded-xl border border-line p-4 sm:col-span-2">
            <b className="block text-sm">{t('Tiempos de entrega')}</b>
            <span className="text-xs text-muted">{t('Se envían en el feed y en los datos estructurados de cada producto. Usa los mismos días que en Merchant Center.')}</span>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {([
                ['merchantHandlingMinDays', t('Preparación mínima (días)')],
                ['merchantHandlingMaxDays', t('Preparación máxima (días)')],
                ['merchantTransitMinDays', t('Tránsito mínimo (días)')],
                ['merchantTransitMaxDays', t('Tránsito máximo (días)')],
              ] as [DayKey, string][]).map(([k, label]) => (
                <Field key={k} label={label}>
                  <Input type="number" min={0} max={60} step={1} value={v[k]} onChange={(e) => set(k, Math.max(0, Math.min(60, Math.trunc(Number(e.target.value) || 0))))} data-days={k} />
                </Field>
              ))}
            </div>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Field label={t('Países con precio de envío en el feed')} hint={t('Se usa la tarifa fija más barata del marketplace que cubra la ruta. Vacío: {c}. Sin tarifa fija, aplica la configuración de envío de Merchant Center.', { c: countryName(defaultCountry) })}>
              <Select value="" onChange={(e) => e.target.value && !list.includes(e.target.value) && set('merchantShippingCountries', [...list, e.target.value])}>
                <option value="">{t('Agregar país…')}</option>
                {all.filter((c) => !list.includes(c.code)).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </Select>
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {list.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700">
                  {countryName(c)}
                  <button type="button" onClick={() => set('merchantShippingCountries', list.filter((x) => x !== c))} aria-label={t('Quitar {n}', { n: countryName(c) })}><X className="size-3" /></button>
                </span>
              ))}
            </div>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Store />} title={t('Marketplace: productos por vendedor')} subtitle={t('Google pide que un marketplace identifique al vendedor de cada producto. Hay dos formas: una cuenta multivendedor (un solo feed donde cada producto lleva el ID de su tienda) o una cuenta avanzada de marketplace con una subcuenta por tienda (un feed por tienda). Google tiene que habilitar el tipo de cuenta; mientras tanto deja esto apagado.')} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <Toggle title={t('Cuenta multivendedor (external_seller_id)')} desc={t('Cada producto del feed lleva el ID de su tienda. Actívalo solo cuando Google haya convertido tu cuenta de Merchant Center en multivendedor: en una cuenta normal este dato no se debe enviar.')} checked={v.merchantMultiSeller} onChange={(x) => set('merchantMultiSeller', x)} />
          <Field label={t('ID de cada tienda para Google')} hint={t('Debe ser único y no cambiar nunca. El ID interno no cambia aunque la tienda cambie de nombre o de dirección.')}>
            <Select value={v.merchantSellerIdSource} onChange={(e) => set('merchantSellerIdSource', e.target.value === 'SLUG' ? 'SLUG' : 'ID')}>
              <option value="ID">{t('ID interno de la tienda (recomendado)')}</option>
              <option value="SLUG">{t('Dirección pública de la tienda')}</option>
            </Select>
          </Field>
          <Toggle title={t('Un feed por tienda')} desc={t('Publica /feeds/google-merchant/<tienda>.xml con los productos de cada tienda, para registrarlo en la subcuenta de esa tienda. El feed general sigue funcionando.')} checked={v.merchantPerSellerFeeds} onChange={(x) => set('merchantPerSellerFeeds', x)} />
          <div className="rounded-xl border border-line p-4 text-xs text-muted">
            {t('Las tiendas desmarcadas abajo quedan fuera de todos los feeds (por ejemplo, si Google rechaza sus productos). Guarda los cambios para aplicarlos; el feed se actualiza en 15 minutos.')}
          </div>
          <div className="overflow-x-auto rounded-xl border border-line sm:col-span-2">
            {stores.isLoading ? (
              <p className="p-4 text-sm text-muted">{t('Cargando…')}</p>
            ) : !stores.data?.length ? (
              <p className="p-4 text-sm text-muted">{t('No hay tiendas activas.')}</p>
            ) : (
              <table className="w-full text-sm" data-merchant-stores>
                <thead className="bg-surface text-left text-xs text-muted">
                  <tr>
                    <th className="px-4 py-2.5">{t('En el feed')}</th>
                    <th>{t('Tienda')}</th>
                    <th className="text-right">{t('Productos')}</th>
                    <th className="pl-4">{t('ID para Google')}</th>
                    {v.merchantPerSellerFeeds && <th className="pl-4 pr-4">{t('Feed de la tienda')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {stores.data.map((st) => {
                    const on = !excludedIds.includes(st.id);
                    return (
                      <tr key={st.id} className={on ? '' : 'opacity-60'}>
                        <td className="px-4 py-2"><Switch checked={on} onCheckedChange={(x) => set('merchantExcludedSellers', x ? excludedIds.filter((id) => id !== st.id) : [...excludedIds, st.id])} /></td>
                        <td className="font-semibold">{st.name}</td>
                        <td className="text-right">{st.products}</td>
                        <td className="pl-4"><code className="rounded bg-surface px-1.5 py-0.5 text-xs">{sellerId(st)}</code></td>
                        {v.merchantPerSellerFeeds && (
                          <td className="pl-4 pr-4">
                            <div className="flex items-center gap-1.5">
                              <code className="max-w-[16rem] truncate rounded bg-surface px-1.5 py-0.5 text-xs">{storeFeed(st)}</code>
                              <Button type="button" variant="outline" size="sm" onClick={() => copyText(storeFeed(st))} aria-label={t('Copiar')}><Copy /></Button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </Card>
    </>
  );
}
