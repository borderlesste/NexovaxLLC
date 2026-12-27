'use client';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { keepEdited, mergeEdits } from '@/lib/form-merge';
import { t } from '@/lib/i18n';
import { bankTransferGaps, rejectionReasonGaps, seoGaps } from '@/lib/language-gaps';
import { pageFor } from '@/lib/permissions';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { homeLayoutGaps } from '@/components/admin/home-layout-editor';
import { useLanguageCheck } from '@/components/admin/language-gaps';
import { moncashToSave } from '@/components/admin/moncash-settings';
import { ReadinessBanner } from '@/components/admin/readiness-banner';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Button } from '@/components/ui/button';
import { PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

const ROOT = '/admin/configuracion';
/** The global commission is not a setting, but it is edited and saved with them. */
const RATE = 'commissionRate';
const percent = (commission: any) => (commission ? String(+(commission.rate * 100).toFixed(2)) : '');

interface SettingsForm {
  /** Settings as they are on screen. */
  s: any;
  /** Last answer of the API. */
  d: any;
  set: (key: string, value: any) => void;
  rate: string;
  setRate: (v: string) => void;
}
const Context = createContext<(SettingsForm & { q: UseQueryResult<any>; busy: boolean; save: (done?: () => void) => void; reset: () => void }) | null>(null);

/** Only inside a <SettingsPage>, which waits for the settings. */
export const useSettingsForm = (): SettingsForm => useContext(Context)!;

/**
 * One form for every page of Admin → Configuración: it lives in their layout, so what is edited in one page is still
 * there (and is saved together) after opening another.
 */
export function SettingsFormProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const pathname = usePathname();
  const label = pageFor(pathname)?.label ?? 'Configuración';
  const [s, setS] = useState<any>(null);
  // The production check does not need the settings.
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get('/admin/settings'), enabled: !!s || pathname !== `${ROOT}/verificacion` });
  const [rate, setRateText] = useState('');
  const [busy, setBusy] = useState(false);
  /** Page where each setting was last edited. */
  const [editedIn, setEditedIn] = useState<Record<string, string>>({});
  const languages = useLanguageCheck();
  // Server values the form started from. Some cards save on their own and load everything again: the settings
  // edited but not saved yet must survive that.
  const base = useRef<{ settings: any; rate: string }>({ settings: {}, rate: '' });
  useEffect(() => {
    if (!q.data) return;
    const from = base.current;
    const next = { settings: structuredClone(q.data.settings), rate: percent(q.data.commission) };
    base.current = { settings: structuredClone(next.settings), rate: next.rate };
    setS((cur: any) => (cur ? mergeEdits(from.settings, cur, next.settings) : next.settings));
    setRateText((cur) => keepEdited(from.rate, cur, next.rate));
  }, [q.data]);
  const d = q.data;
  const rateChanged = rate !== '' && !!d?.commission && Math.abs(Number(rate) / 100 - d.commission.rate) > 1e-9;
  // Nothing here saves on its own: edits wait for «Guardar cambios».
  const changedKeys = s && d ? Object.keys(s).filter((k) => JSON.stringify(s[k]) !== JSON.stringify(d.settings[k])) : [];
  const where = [...new Set([...changedKeys, ...(rateChanged ? [RATE] : [])].map((k) => t(editedIn[k] ?? 'Configuración')))];
  const dirty = where.length > 0;
  const edited = (k: string) => setEditedIn((m) => (m[k] === label ? m : { ...m, [k]: label }));
  const set = (k: string, v: any) => { edited(k); setS((cur: any) => ({ ...cur, [k]: v })); };
  const setRate = (v: string) => { edited(RATE); setRateText(v); };
  const reset = () => { setS(structuredClone(d.settings)); setRateText(percent(d.commission)); };
  const save = (done?: () => void) => {
    const changed = Object.fromEntries(changedKeys.map((k) => [k, s[k]]));
    if (changed['marketplace.currency'] && !confirm(t('Cambiar la moneda del marketplace retira los carritos activos y los productos necesitarán precios en {c}. ¿Continuar?', { c: changed['marketplace.currency'] as string })))
      return;
    if (changed['features.maintenance_mode'] === true && !confirm(t('Al activar el modo mantenimiento, compradores, vendedores y el resto del equipo verán una pantalla de mantenimiento y no podrán usar el sitio hasta que lo desactives. ¿Continuar?')))
      return;
    const gaps = [
      ...('home.layout' in changed ? homeLayoutGaps(changed['home.layout'] as any) : []),
      ...('seo.defaults' in changed ? seoGaps(changed['seo.defaults'] as any) : []),
      ...('finance.payout_rejection_reasons' in changed ? rejectionReasonGaps(changed['finance.payout_rejection_reasons'] as any) : []),
      ...('payments.bank_transfer' in changed ? bankTransferGaps(changed['payments.bank_transfer'] as any) : []),
    ];
    languages.check(gaps, () => commit(changed, done));
  };
  const commit = async (changed: Record<string, any>, done?: () => void) => {
    setBusy(true);
    try {
      const commissionRate = rateChanged ? Number(rate) / 100 : undefined;
      // Amounts are edited as text (so decimals can be typed) and sent as numbers.
      if (Array.isArray(changed['shipping.rates']))
        changed['shipping.rates'] = (changed['shipping.rates'] as any[]).map((x) => ({ ...x, amount: Number(x.amount || 0), estimated_days: Number(x.estimated_days || 0) }));
      for (const k of ['shipping.pickup', 'shipping.locations'])
        if (changed[k]) changed[k] = Object.fromEntries(Object.entries(changed[k]).map(([f, v]) => [f, typeof v === 'boolean' ? v : Number(v)]));
      if (changed['payments.moncash']) changed['payments.moncash'] = moncashToSave(changed['payments.moncash']);
      const r = await put('/admin/settings', { settings: changed, commissionRate });
      base.current = { settings: s, rate }; // what was sent; anything typed meanwhile is kept
      qc.setQueryData(['admin-settings'], r);
      qc.invalidateQueries({ queryKey: ['public-config'] });
      qc.invalidateQueries({ queryKey: ['geo-context'] });
      if (changed['payments.moncash'] || changed['fx.rates']) qc.invalidateQueries({ queryKey: ['admin-moncash-status'] });
      toast.success(t('Configuración guardada. Cada cambio queda versionado y auditado.'));
      done?.();
      if (changed['marketplace.currency'] || changed['marketplace.locale']) setTimeout(() => window.location.reload(), 600);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  useUnsavedChanges({ dirty, where, save, keptIn: ROOT });
  return (
    <Context.Provider value={{ s, d, set, rate, setRate, q, busy, save, reset }}>
      {children}
      {languages.dialog}
      {dirty && (
        <div className="sticky bottom-4 z-30 mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 shadow-lg" role="status" data-settings-unsaved>
          <span className="text-sm font-semibold text-amber-800">{t('Sin guardar: {a}.', { a: where.join(', ') })}</span>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={reset}>{t('Descartar')}</Button>
            <Button size="sm" onClick={() => save()} loading={busy} data-settings-save-sticky><Check /> {t('Guardar cambios')}</Button>
          </span>
        </div>
      )}
    </Context.Provider>
  );
}

/** Frame of each page. `own`: its cards have their own button; `wide`: uses the whole width. */
export function SettingsPage({ title, own, wide, children }: { title: string; own?: boolean; wide?: boolean; children: React.ReactNode }) {
  const { s, q, busy, save, reset } = useContext(Context)!;
  const failed = queryFailed(q);
  return (
    <>
      <PageHeader crumbs={[{ label: t('Configuración') }, { label: title }]} title={title}
        actions={own || !s ? undefined : <><Button variant="secondary" onClick={reset}>{t('Cancelar')}</Button><Button onClick={() => save()} loading={busy}><Check /> {t('Guardar cambios')}</Button></>} />
      <ReadinessBanner />
      {failed ? <QueryError q={q} className="" /> : !s ? <PageLoader /> : <div className={wide ? 'space-y-5' : 'max-w-6xl space-y-5'}>{children}</div>}
    </>
  );
}
