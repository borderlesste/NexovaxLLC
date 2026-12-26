'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Clock, LocateFixed, MapPin, Store } from 'lucide-react';
import { toast } from 'sonner';
import { get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn, money, num } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDebounced } from '@/components/shop/geo-fields';

export type PickupPointOption = { code: string; amount: string; point: { locationId: string; city: string; region: string | null; countryCode: string; hours: string | null; number: number | null } };
type Distance = { value: number } | { sameCity: true };
type Distances = { from: 'GPS' | 'CITY' | 'ADDRESS' | null; unit: 'mi' | 'km'; distances: Record<string, Distance> };
/** Where the distance is measured from: the shipping address until the buyer says something else. */
type From = { kind: 'ADDRESS' } | { kind: 'GPS'; lat: number; lng: number } | { kind: 'CITY'; city: string; region?: string };

/**
 * Distance from the buyer to the pickup points of the quote, shared by all the stores of the cart. It is asked apart
 * from the price: without it the points are shown just the same.
 */
export function usePickupDistances(groups: any[] | undefined, addressId: string) {
  const [from, setFrom] = useState<From>({ kind: 'ADDRESS' });
  const points: PickupPointOption[] = (groups ?? []).flatMap((g: any) => g.shippingOptions.filter((o: any) => o.point));
  const locations = [...new Set(points.map((o) => o.point.locationId))].sort();
  const country = points[0]?.point.countryCode;
  const q = useQuery<Distances>({
    queryKey: ['pickup-distances', addressId, from, locations],
    queryFn: () => {
      const { kind, ...place } = from;
      return post('/checkout/pickup-distances', { locations, ...(kind === 'ADDRESS' ? { addressId } : kind === 'CITY' ? { ...place, country } : place) });
    },
    enabled: locations.length > 0 && !!addressId,
    retry: false,
    staleTime: 10 * 60_000,
  });
  return { from, setFrom, country, loading: q.isFetching && !q.data, data: q.data };
}
type Near = ReturnType<typeof usePickupDistances>;

const distanceText = (d: Distance | undefined, unit: 'mi' | 'km') =>
  !d ? null : 'sameCity' in d ? t('En la misma ciudad') : d.value < 1 ? t('A menos de 1 {u}', { u: unit }) : t('A unos {n} {u}', { n: num(d.value), u: unit });
const farness = (d: Distance | undefined) => (!d ? Infinity : 'sameCity' in d ? 0 : d.value);

/**
 * Checkout: collect the order at one of the addresses of the store. Only those with the whole order arrive here; the
 * street is shown after paying. None is chosen for the buyer.
 */
export function PickupPointPicker({ name, options, selected, currency, startOpen, near, onSelect }: { name: string; options: PickupPointOption[]; selected: string | null; currency: string; startOpen?: boolean; near: Near; onSelect: (code: string) => void }) {
  const chosen = options.find((o) => o.code === selected);
  const [open, setOpen] = useState(!!startOpen || !!chosen);
  const unit = near.data?.unit ?? 'km';
  const of = (o: PickupPointOption) => near.data?.distances[o.point.locationId];
  const title = ({ point: p }: PickupPointOption) => `${[p.city, p.region].filter(Boolean).join(', ')}${p.number ? ` · ${t('Punto {n}', { n: p.number })}` : ''}`;
  const list = [...options].sort((a, b) => farness(of(a)) - farness(of(b)) || 0);
  const amount = options[0].amount;
  return (
    <div className={cn('rounded-xl border', chosen ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')} data-pickup-points>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 p-4 text-left">
        <Store className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block font-bold">{t('Retiro en tienda')}</span>
          <span className="block text-muted">{chosen ? [title(chosen), distanceText(of(chosen), unit)].filter(Boolean).join(' · ') : options.length === 1 ? t('1 punto de retiro disponible') : t('{n} puntos de retiro disponibles', { n: options.length })}</span>
        </span>
        <span className="whitespace-nowrap font-bold">{Number(amount) === 0 ? t('Gratis') : money(amount, currency)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-muted transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-line p-4">
          <p className="text-xs text-muted">{t('Cada punto tiene todo lo que compras en esta tienda. Verás la dirección exacta después de pagar.')}</p>
          <div className="max-h-96 space-y-2 overflow-y-auto scrollbar-thin">
            {list.map((o) => {
              const sel = o.code === selected;
              const far = distanceText(of(o), unit);
              return (
                <label key={o.code} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border bg-white p-3 text-sm', sel ? 'border-brand-400' : 'border-line')} data-pickup-point={o.point.locationId}>
                  <input type="radio" name={name} checked={sel} onChange={() => onSelect(o.code)} className="mt-0.5 size-4 shrink-0 accent-brand-600" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <b>{title(o)}</b>
                      <span className="text-xs font-semibold text-brand-700" data-pickup-distance>{far ?? (near.loading ? '…' : '')}</span>
                    </span>
                    {o.point.hours && <span className="mt-0.5 flex items-start gap-1.5 text-xs text-muted"><Clock className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{o.point.hours}</span></span>}
                  </span>
                </label>
              );
            })}
          </div>
          <MeasureFrom near={near} />
        </div>
      )}
    </div>
  );
}

/** From where: the shipping address, the device (only when the buyer presses the button) or a typed city. */
function MeasureFrom({ near }: { near: Near }) {
  const { from, setFrom, country, data, loading } = near;
  const [asking, setAsking] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const term = useDebounced(text.split(',')[0].trim());
  const cities = useQuery<{ name: string; region: string | null }[]>({
    queryKey: ['geo-cities', country, '', term], queryFn: () => get(`/geo/cities?country=${country}&q=${encodeURIComponent(term)}`), enabled: typing && !!country && term.length >= 2, staleTime: 60_000,
  });
  const label = (c: { name: string; region?: string | null }) => [c.name, c.region].filter(Boolean).join(', ');
  const locate = () => {
    const failed = () => { setAsking(false); toast.error(t('No pudimos saber dónde estás. Escribe tu ciudad.')); setTyping(true); };
    if (!navigator.geolocation) return failed();
    setAsking(true);
    // Rounded to about one kilometre before it leaves the browser.
    const round = (v: number) => Math.round(v * 100) / 100;
    navigator.geolocation.getCurrentPosition((p) => { setAsking(false); setTyping(false); setFrom({ kind: 'GPS', lat: round(p.coords.latitude), lng: round(p.coords.longitude) }); }, failed, { timeout: 10_000, maximumAge: 600_000 });
  };
  const measureCity = () => {
    const v = text.trim();
    if (!v) return;
    const hit = (cities.data ?? []).find((c) => label(c).toLowerCase() === v.toLowerCase());
    setFrom(hit ? { kind: 'CITY', city: hit.name, region: hit.region ?? undefined } : { kind: 'CITY', city: v.split(',')[0].trim(), region: v.split(',')[1]?.trim() || undefined });
    setTyping(false);
  };
  const measured = !!data && Object.keys(data.distances).length > 0;
  return (
    <div className="space-y-2 text-xs" data-measure-from>
      <p className="text-muted" aria-live="polite">
        {loading ? t('Calculando la distancia…')
          : measured ? (from.kind === 'GPS' ? t('Distancia aproximada en línea recta desde tu ubicación. No la guardamos.') : from.kind === 'CITY' ? t('Distancia aproximada en línea recta desde {c}.', { c: label({ name: from.city, region: from.region }) }) : t('Distancia aproximada en línea recta desde tu dirección de envío.'))
            : from.kind === 'CITY' && data && !data.from ? t('No encontramos esa ciudad. Revisa cómo está escrita.') : t('La distancia no está disponible en este momento.')}
      </p>
      {typing && (
        <div className="flex gap-2">
          <Input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); measureCity(); } }} placeholder={t('Tu ciudad')} aria-label={t('Tu ciudad')} maxLength={80} list="pickup-from-cities" autoFocus data-pickup-city />
          <datalist id="pickup-from-cities">{(cities.data ?? []).map((c) => <option key={label(c)} value={label(c)} />)}</datalist>
          <Button size="sm" className="h-auto shrink-0" onClick={measureCity} disabled={!text.trim()} data-pickup-city-use>{t('Calcular')}</Button>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2 font-semibold text-brand-700">
        {from.kind !== 'GPS' && <button type="button" onClick={locate} disabled={asking} className="inline-flex items-center gap-1 hover:underline disabled:opacity-60" data-pickup-gps><LocateFixed className="size-3.5" /> {asking ? t('Buscando tu ubicación…') : t('Usar mi ubicación')}</button>}
        {!typing && <button type="button" onClick={() => setTyping(true)} className="inline-flex items-center gap-1 hover:underline" data-pickup-type-city><MapPin className="size-3.5" /> {t('Escribir una ciudad')}</button>}
        {from.kind !== 'ADDRESS' && <button type="button" onClick={() => { setTyping(false); setFrom({ kind: 'ADDRESS' }); }} className="hover:underline" data-pickup-use-address>{t('Usar mi dirección de envío')}</button>}
      </div>
    </div>
  );
}
