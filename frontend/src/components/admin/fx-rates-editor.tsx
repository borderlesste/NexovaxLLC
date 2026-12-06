'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Check, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime } from '@/lib/utils';
import { getIntlLocale, t } from '@/lib/i18n';
import { countriesForCurrency } from '@/lib/country-currencies';

type Provider = 'OPEN_EXCHANGE_RATES' | 'EXCHANGERATE_API';
export interface FxRateSettings {
  enabled: boolean;
  showToBuyers: boolean;
  showSelector: boolean;
  provider: Provider;
  fallbackProvider: Provider | 'NONE';
  refreshHours: number | '';
  maxAgeHours: number | '';
  maxChangePercent: number | '';
  currencies: { code: string; marginPercent: number | ''; countries: string[] }[];
}
interface RateRow { code: string; marginPercent: number; rate: number | null; effectiveRate: number | null; rateAt: string | null; fetchedAt: string | null; provider: string | null; stale: boolean }
interface Status {
  base: string; enabled: boolean; keyConfigured: boolean; fallbackKeyConfigured: boolean; rates: RateRow[];
  held: { id: string; code: string; rate: string; previousRate: string | null; changePercent: number | null; fetchedAt: string }[];
  fetches: { provider: string; status: 'OK' | 'FAILED'; rateAt: string | null; error: string | null; createdAt: string }[];
}

/** Every ISO 4217 currency the browser knows, for the currency picker. */
const ISO_CURRENCIES: string[] = (Intl as any).supportedValuesOf?.('currency') ?? [];
const currencyName = (code: string) => {
  try {
    return new Intl.DisplayNames([getIntlLocale()], { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
};

const PROVIDERS: Record<Provider, string> = { OPEN_EXCHANGE_RATES: 'Open Exchange Rates', EXCHANGERATE_API: 'ExchangeRate-API' };
const DEFAULTS: FxRateSettings = { enabled: false, showToBuyers: false, showSelector: true, provider: 'OPEN_EXCHANGE_RATES', fallbackProvider: 'EXCHANGERATE_API', refreshHours: 24, maxAgeHours: 48, maxChangePercent: 10, currencies: [{ code: 'DOP', marginPercent: 0, countries: ['DO'] }, { code: 'HTG', marginPercent: 0, countries: ['HT'] }] };
const numberInput = (v: string) => (v.trim() === '' ? '' : Number(v.replace(',', '.')));
const fmtRate = (n: number | string | null) => (n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 4 }));

/**
 * Admin → Configuración → Monedas: daily exchange rates (taux du jour). Phase 1 only fetches and
 * stores the rates; prices and payments stay in the marketplace currency.
 */
export function FxRatesEditor({ value, onChange }: { value?: Partial<FxRateSettings>; onChange: (v: FxRateSettings) => void }) {
  const v: FxRateSettings = { ...DEFAULTS, ...(value ?? {}) };
  const set = (patch: Partial<FxRateSettings>) => onChange({ ...v, ...patch });
  const setCur = (i: number, patch: Partial<FxRateSettings['currencies'][number]>) => set({ currencies: v.currencies.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const status = useQuery<Status>({ queryKey: ['admin-fx-rates'], queryFn: () => get('/admin/fx-rates'), refetchInterval: 60_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const s = status.data;

  const refresh = async () => {
    setBusy('refresh');
    try {
      const r = await post<{ summary: string | null }>('/admin/fx-rates/refresh');
      toast.success(r.summary ? t('Tasas actualizadas.') : t('No hay monedas para actualizar.'));
      status.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
      status.refetch();
    } finally {
      setBusy(null);
    }
  };
  const review = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(id);
    try {
      await post(`/admin/fx-rates/${id}/${decision}`);
      toast.success(decision === 'approve' ? t('Tasa aprobada.') : t('Tasa rechazada.'));
      status.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card>
        <CardHeader icon={<ArrowLeftRight />} title={t('Tasas de cambio del día')}
          subtitle={t('Descarga cada día la tasa de cambio de las monedas locales. Los pedidos, comisiones y pagos a vendedores siguen en la moneda del marketplace ({c}).', { c: s?.base ?? 'USD' })} />
        <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
            <span className="flex-1"><b className="block text-sm">{t('Actualizar tasas automáticamente')}</b><span className="text-xs text-muted">{t('Descarga y guarda las tasas en segundo plano. Hace falta para mostrar precios en moneda local.')}</span></span>
            <Switch checked={v.enabled} onCheckedChange={(x) => set({ enabled: x })} />
          </div>
          <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
            <span className="flex-1"><b className="block text-sm">{t('Mostrar precios en la moneda local')}</b><span className="text-xs text-muted">{t('Cada comprador ve el equivalente aproximado en la moneda de su país de entrega. El cobro sigue siendo en {c} y el checkout lo indica.', { c: s?.base ?? 'USD' })}</span></span>
            <Switch checked={v.showToBuyers} onCheckedChange={(x) => set({ showToBuyers: x })} />
          </div>
          <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
            <span className="flex-1"><b className="block text-sm">{t('Selector de moneda')}</b><span className="text-xs text-muted">{t('Permite al comprador cambiar entre su moneda local y {c}.', { c: s?.base ?? 'USD' })}</span></span>
            <Switch checked={v.showSelector} onCheckedChange={(x) => set({ showSelector: x })} />
          </div>
          <Field label={t('Proveedor')} hint={v.provider === 'OPEN_EXCHANGE_RATES' ? t('La clave se guarda como secreto del servidor ({k}), nunca aquí.', { k: 'OPEN_EXCHANGE_RATES_APP_ID' }) : t('No necesita clave. Publica las tasas una vez al día.')}>
            <Select value={v.provider} onChange={(e) => set({ provider: e.target.value as Provider, fallbackProvider: v.fallbackProvider === e.target.value ? 'NONE' : v.fallbackProvider })}>
              {Object.entries(PROVIDERS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label={t('Proveedor de respaldo')} hint={t('Se usa si el proveedor principal falla.')}>
            <Select value={v.fallbackProvider} onChange={(e) => set({ fallbackProvider: e.target.value as FxRateSettings['fallbackProvider'] })}>
              <option value="NONE">{t('Ninguno')}</option>
              {Object.entries(PROVIDERS).filter(([k]) => k !== v.provider).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label={t('Actualizar cada (horas)')} hint={t('24 = una vez al día. Entre {a} y {b}.', { a: 1, b: 168 })}>
            <Input inputMode="numeric" value={String(v.refreshHours)} onChange={(e) => set({ refreshHours: numberInput(e.target.value.replace(/[^\d]/g, '')) })} />
          </Field>
          <Field label={t('Antigüedad máxima (horas)')} hint={t('Una tasa más vieja no se usa. Entre {a} y {b}.', { a: 1, b: 336 })}>
            <Input inputMode="numeric" value={String(v.maxAgeHours)} onChange={(e) => set({ maxAgeHours: numberInput(e.target.value.replace(/[^\d]/g, '')) })} />
          </Field>
          <Field label={t('Variación máxima sin revisión (%)')} hint={t('Si la tasa nueva se mueve más que esto, espera tu aprobación y se sigue usando la anterior.')}>
            <Input inputMode="decimal" value={String(v.maxChangePercent)} onChange={(e) => set({ maxChangePercent: numberInput(e.target.value) })} />
          </Field>
        </div>
        <div className="border-t border-line p-5">
          <div className="mb-3 flex items-center justify-between">
            <div><b className="block text-sm">{t('Monedas locales')}</b><span className="text-xs text-muted">{t('Elige la moneda, un margen opcional sobre la tasa de mercado (0 a 15 %) y los países que la ven (se sugieren solos; códigos de 2 letras separados por comas).')}</span></div>
            <Button size="sm" variant="outline" onClick={() => set({ currencies: [...v.currencies, { code: '', marginPercent: 0, countries: [] }] })} disabled={v.currencies.length >= 50}><Plus /> {t('Agregar moneda')}</Button>
          </div>
          <div className="space-y-2">
            {v.currencies.map((c, i) => (
              <div key={`${i}-${c.code}`} className="flex items-end gap-2">
                <Field label={i === 0 ? t('Moneda') : undefined} className="w-56">
                  <Select value={c.code} onChange={(e) => {
                    const code = e.target.value;
                    // A new currency starts with the countries that use it (editable).
                    setCur(i, { code, countries: c.countries?.length && c.code === code ? c.countries : countriesForCurrency(code) });
                  }}>
                    {!c.code && <option value="">{t('Elige una moneda')}</option>}
                    {c.code && !ISO_CURRENCIES.includes(c.code) && <option value={c.code}>{c.code} — {t('código no válido')}</option>}
                    {ISO_CURRENCIES.filter((code) => code !== (s?.base ?? 'USD') && (code === c.code || !v.currencies.some((o) => o.code === code))).map((code) => (
                      <option key={code} value={code}>{code} — {currencyName(code)}</option>
                    ))}
                  </Select>
                  {c.code && !ISO_CURRENCIES.includes(c.code) && <p className="mt-1 text-xs text-red-600">{t('Código no válido: elige la moneda en la lista.')}</p>}
                </Field>
                <Field label={i === 0 ? t('Margen (%)') : undefined} className="w-32">
                  <Input inputMode="decimal" value={String(c.marginPercent)} onChange={(e) => setCur(i, { marginPercent: numberInput(e.target.value) })} />
                </Field>
                <Field label={i === 0 ? t('Países') : undefined} className="flex-1">
                  <CountriesInput value={c.countries ?? []} onChange={(countries) => setCur(i, { countries })} />
                </Field>
                <Button size="icon" variant="ghost" aria-label={t('Quitar')} onClick={() => set({ currencies: v.currencies.filter((_, j) => j !== i) })}><Trash2 /></Button>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">{t('Los cambios se aplican al guardar la configuración.')}</p>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<RefreshCw />} title={t('Tasas en uso')} subtitle={t('1 {b} = tasa en cada moneda. La tasa con margen es la que verán los compradores.', { b: s?.base ?? 'USD' })}
          action={<Button size="sm" variant="outline" onClick={refresh} loading={busy === 'refresh'}><RefreshCw /> {t('Actualizar ahora')}</Button>} />
        <div className="space-y-4 p-5 text-sm">
          {s && (
            <div className="flex flex-wrap gap-2">
              {s.keyConfigured ? <Badge tone="green">{t('Proveedor listo')}</Badge> : <Badge tone="red">{t('Falta la clave {k} en el servidor', { k: 'OPEN_EXCHANGE_RATES_APP_ID' })}</Badge>}
              {!s.fallbackKeyConfigured && <Badge tone="amber">{t('El respaldo no tiene clave')}</Badge>}
              {!s.enabled && <Badge tone="gray">{t('Actualización automática apagada')}</Badge>}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-xs text-muted"><tr><th className="py-2">{t('Moneda')}</th><th>{t('Tasa de mercado')}</th><th>{t('Con margen')}</th><th>{t('Actualizada')}</th><th>{t('Estado')}</th></tr></thead>
              <tbody>
                {(s?.rates ?? []).map((r) => (
                  <tr key={r.code} className="border-t border-line">
                    <td className="py-2 font-semibold">{r.code}</td>
                    <td>{fmtRate(r.rate)}</td>
                    <td>{fmtRate(r.effectiveRate)}{r.marginPercent ? <span className="text-xs text-muted"> (+{r.marginPercent} %)</span> : null}</td>
                    <td className="text-xs text-muted">{r.fetchedAt ? fmtDateTime(r.fetchedAt) : '—'}{r.provider ? ` · ${PROVIDERS[r.provider as Provider] ?? r.provider}` : ''}</td>
                    <td>{r.rate == null ? <Badge tone="gray">{t('Sin tasa')}</Badge> : r.stale ? <Badge tone="amber">{t('Vencida')}</Badge> : <Badge tone="green">{t('Vigente')}</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!!s?.held.length && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <b className="block">{t('Tasas que esperan tu revisión')}</b>
              <p className="mb-2 text-xs text-muted">{t('Se movieron más que la variación máxima. Mientras no las apruebes, se sigue usando la tasa anterior.')}</p>
              {s.held.map((h) => (
                <div key={h.id} className="flex flex-wrap items-center gap-2 border-t border-amber-200 py-2">
                  <span className="font-semibold">{h.code}</span>
                  <span>{fmtRate(h.previousRate)} → {fmtRate(h.rate)}</span>
                  {h.changePercent != null && <Badge tone="amber">{h.changePercent.toFixed(2)} %</Badge>}
                  <span className="text-xs text-muted">{fmtDateTime(h.fetchedAt)}</span>
                  <span className="ml-auto flex gap-2">
                    <Button size="sm" onClick={() => review(h.id, 'approve')} loading={busy === h.id}><Check /> {t('Aprobar')}</Button>
                    <Button size="sm" variant="outline" onClick={() => review(h.id, 'reject')} disabled={busy === h.id}><X /> {t('Rechazar')}</Button>
                  </span>
                </div>
              ))}
            </div>
          )}
          {!!s?.fetches.length && (
            <div>
              <b className="mb-1 block text-xs text-muted">{t('Últimas consultas')}</b>
              <ul className="space-y-1 text-xs">
                {s.fetches.map((f, i) => (
                  <li key={i} className="flex flex-wrap gap-2">
                    <span className="text-muted">{fmtDateTime(f.createdAt)}</span>
                    <span>{PROVIDERS[f.provider as Provider] ?? f.provider}</span>
                    {f.status === 'OK' ? <Badge tone="green">OK</Badge> : <Badge tone="red">{t('Falló')}</Badge>}
                    {f.error && <span className="break-words text-red-600">{f.error}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {v.provider === 'EXCHANGERATE_API' || v.fallbackProvider === 'EXCHANGERATE_API' ? (
            <p className="text-xs text-muted">{t('ExchangeRate-API pide mostrar su crédito («Rates By Exchange Rate API») donde se publiquen sus tasas a los compradores.')}</p>
          ) : null}
        </div>
      </Card>
    </>
  );
}

/** Comma-separated country codes; keeps what is being typed and passes the parsed list up. */
function CountriesInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [raw, setRaw] = useState(value.join(', '));
  return (
    <Input value={raw} placeholder="DO" onChange={(e) => {
      const text = e.target.value.toUpperCase();
      setRaw(text);
      onChange(text.split(/[^A-Z]+/).filter(Boolean));
    }} onBlur={() => setRaw(value.join(', '))} />
  );
}
