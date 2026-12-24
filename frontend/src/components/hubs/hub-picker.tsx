'use client';
import { useState } from 'react';
import { ChevronDown, Clock, MapPin, Search, Warehouse } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn, money } from '@/lib/utils';
import { hubAddressLine, hubSizeLabel, type HubPlace, type HubSize } from '@/lib/hubs';
import { WeekHoursList } from '@/components/week-hours';
import { Input } from '@/components/ui/input';

export type HubOption = { code: string; amount: string; hub: HubPlace & { id: string; size: HubSize; storageDays: number; feeKept?: boolean } };
/** From this many points on, the list gets a search box. */
const SEARCH_FROM = 7;
const plain = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Checkout: collect the package at a pickup point («Hub») of the buyer's country. The API sends the closest ones
 * first and never picks one: the buyer has to say which.
 */
export function HubPicker({ name, options, selected, currency, startOpen, onSelect }: { name: string; options: HubOption[]; selected: string | null; currency: string; startOpen?: boolean; onSelect: (code: string) => void }) {
  const chosen = options.find((o) => o.code === selected);
  const [open, setOpen] = useState(!!startOpen || !!chosen);
  const [q, setQ] = useState('');
  const { size, storageDays, feeKept } = options[0].hub;
  const list = q.trim() ? options.filter(({ hub: h }) => plain([h.name, h.sector, h.city, h.region, h.addressLine].filter(Boolean).join(' ')).includes(plain(q.trim()))) : options;
  return (
    <div className={cn('rounded-xl border', chosen ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')} data-hub-picker>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 p-4 text-left">
        <Warehouse className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block font-bold">{t('Retirar en un Hub')}</span>
          <span className="block text-muted">{chosen ? `${chosen.hub.name} · ${chosen.hub.sector}, ${chosen.hub.city}` : options.length === 1 ? t('1 punto de retiro disponible') : t('{n} puntos de retiro disponibles', { n: options.length })}</span>
        </span>
        <span className="whitespace-nowrap font-bold">{money(options[0].amount, currency)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-muted transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-line p-4">
          <p className="text-xs text-muted">{t('Es un negocio de confianza que guarda tu paquete ({size}). Cuando llegue te damos un código de 6 números y tendrás {n} días para retirarlo.', { size: hubSizeLabel(size).toLowerCase(), n: storageDays })}{feeKept && Number(options[0].amount) > 0 ? ` ${t('Si no lo retiras a tiempo, te devolvemos los productos pero no la tarifa del Hub.')}` : ''}</p>
          {options.length >= SEARCH_FROM && (
            <Input icon={<Search />} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Buscar por ciudad, sector o nombre')} aria-label={t('Buscar por ciudad, sector o nombre')} />
          )}
          <div className="max-h-96 space-y-2 overflow-y-auto scrollbar-thin">
            {list.map((o) => {
              const sel = o.code === selected;
              return (
                <label key={o.code} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border bg-white p-3 text-sm', sel ? 'border-brand-400' : 'border-line')} data-hub-option>
                  <input type="radio" name={name} checked={sel} onChange={() => onSelect(o.code)} className="mt-0.5 size-4 shrink-0 accent-brand-600" />
                  <div className="min-w-0 flex-1">
                    <b className="block">{o.hub.name}</b>
                    <p className="flex items-start gap-1.5 text-muted"><MapPin className="mt-0.5 size-3.5 shrink-0" /><span>{hubAddressLine(o.hub)}{o.hub.reference ? ` · ${o.hub.reference}` : ''}</span></p>
                    {sel && !!o.hub.hours?.length && <div className="mt-1.5 flex items-start gap-1.5 text-xs text-muted"><Clock className="mt-0.5 size-3.5 shrink-0" /><div className="w-56 max-w-full"><WeekHoursList value={o.hub.hours} /></div></div>}
                  </div>
                </label>
              );
            })}
            {!list.length && <p className="text-sm text-muted">{t('Ningún Hub coincide con tu búsqueda.')}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
