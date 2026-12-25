'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ReadinessBanner } from '@/components/admin/readiness-banner';
import { ShippoCarriers } from '@/components/admin/shippo-carriers';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, ArrowLeftRight, BarChart3, Bell, LayoutTemplate, Check, CheckCircle2, Code2, Coins, CreditCard, Database, Globe2, KeyRound, Languages, Landmark, Layers, Mail, Percent, Plus, Send, Settings, Shield, ShieldCheck, Star, Store, Trash2, Truck, UserPlus, Users, BookOpen, Receipt, Scale, Search, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get, put } from '@/lib/api';
import { cn, fmtDate, money } from '@/lib/utils';
import { countryName, t } from '@/lib/i18n';
import { ChargebackPolicyCard } from '@/components/admin/chargeback-policy';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { PageLoader, Switch } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { CountrySelect } from '@/components/shop/geo-fields';
import { RateZone } from '@/components/admin/rate-zone';
import { DeliveryCountryCard } from '@/components/admin/delivery-country-card';
import { keepEdited, mergeEdits, mergeRowEdits, withRow } from '@/lib/form-merge';
import { bankTransferGaps, seoGaps } from '@/lib/language-gaps';
import { useLanguageCheck } from '@/components/admin/language-gaps';
import { HelpEditor } from '@/components/admin/help-editor';
import { SeoEditor } from '@/components/admin/seo-editor';
import { GoogleEditor } from '@/components/admin/google-editor';
import { ProductTranslationEditor } from '@/components/admin/product-translation-editor';
import { ProductAiEditor } from '@/components/admin/product-ai-editor';
import { FxRatesEditor } from '@/components/admin/fx-rates-editor';
import { MoncashSettingsCard, moncashToSave } from '@/components/admin/moncash-settings';
import { AffiliatePayoutSettingsCard } from '@/components/admin/affiliate-payout-settings';
import { SellerBalanceSettingsCard } from '@/components/admin/seller-balance-settings';
import { TaxFormsSettingsCard } from '@/components/admin/tax-forms-settings';
import { RollingReserveSettingsCard } from '@/components/admin/rolling-reserve-settings';
import { PeriodCloseSettingsCard } from '@/components/admin/period-close-settings';
import { CommissionInvoiceSettingsCard } from '@/components/admin/commission-invoice-settings';
import { HomeLayoutEditor, homeLayoutGaps } from '@/components/admin/home-layout-editor';
import { FlashDealsAdmin } from '@/components/admin/flash-deals-admin';
import { TaxRegionsDialog } from '@/components/admin/tax-regions';
import { ROLE_NAMES, ROLE_SCOPE } from '@/lib/permissions';
import { entityLabel, RECEIPT_TAX_ID_TYPES } from '@/lib/entities';

const TABS = [
  ['general', 'General', Settings],
  ['home', 'Portada', LayoutTemplate],
  ['taxes', 'Impuestos', Percent],
  ['commissions', 'Comisiones', Coins],
  ['shipping', 'Envíos', Truck],
  ['payments', 'Pagos', Landmark],
  ['currencies', 'Monedas', ArrowLeftRight],
  ['notifications', 'Notificaciones', Bell],
  ['disputes', 'Disputas', Scale],
  ['help', 'Ayuda y redes', BookOpen],
  ['seo', 'SEO', Search],
  ['google', 'Google', BarChart3],
  ['security', 'Seguridad', Shield],
  ['roles', 'Roles y permisos', Users],
] as const;

/** Ranges enforced by the API (backend/src/common/security-controls.ts). */
const SECURITY_FIELDS = [
  ['payoutHoldDays', 'Días de retención antes de liberar fondos', 'Días que espera el dinero de un pedido entregado antes de pasar al saldo de la tienda (margen para reclamos).', 1, 90],
  ['bankTransferReserveHours', 'Horas de reserva por transferencia', 'Cuánto tiempo queda apartado el inventario mientras se espera una transferencia bancaria.', 1, 72],
  ['bankTransferMaxOpenOrders', 'Transferencias abiertas por comprador', 'Máximo de pedidos por transferencia sin confirmar que puede tener una misma cuenta.', 1, 20],
  ['passwordRecoveryPerHour', 'Correos de recuperación por hora', 'Máximo de correos para restablecer la contraseña que recibe una cuenta en una hora.', 1, 10],
  ['identityDocRetentionDays', 'Días que se guardan los documentos de identidad', 'Tras aprobar o rechazar una solicitud de «Identidad verificada», sus archivos se borran pasado este plazo. El registro de la decisión se conserva.', 7, 180],
  ['couponFailedAttemptsPerHour', 'Cupones inexistentes por hora', 'Códigos de cupón que no existen que puede probar un comprador en una hora. Al superarlo, los cupones se rechazan durante una hora (evita adivinar códigos).', 3, 50],
  ['offerProductCooldownDays', 'Ofertas: días entre campañas del mismo producto', 'Cada tienda elige qué producto ofrece; esto solo fija cuántos días deben pasar para volver a enviar una oferta del mismo producto.', 1, 90],
  ['offerPerStoreDays', 'Ofertas: días sin repetir tienda por comprador', 'Un comprador que recibió una oferta de una tienda no recibe otra de esa misma tienda durante estos días.', 1, 90],
  ['offerMaxPerBuyerWeek', 'Ofertas: máximo por comprador en 7 días', 'Total de ofertas (de todas las tiendas) que puede recibir un comprador en 7 días.', 1, 20],
  ['offerMaxRecipients', 'Ofertas: máximo de destinatarios por campaña', 'Número máximo de compradores que alcanza una sola campaña.', 100, 50000],
  ['chatReportsPerDay', 'Chat: reportes por cuenta al día', 'Mensajes que una misma cuenta puede reportar en un día (evita reportes masivos).', 5, 100],
  ['chatReportsToAutoHide', 'Chat: reportes para ocultar un mensaje', 'Cuando este número de personas distintas reporta un mensaje, se oculta hasta que un moderador lo revise.', 2, 20],
  ['chatRestrictionDays', 'Chat: días de restricción por defecto', 'Días que una cuenta no puede enviar mensajes cuando un moderador la restringe (se puede cambiar en cada caso).', 1, 365],
  ['sellerSavedRepliesMax', 'Chat: respuestas guardadas por tienda', 'Máximo de respuestas guardadas que puede tener cada tienda para contestar más rápido.', 5, 200],
  ['autoReplyIntervalHours', 'Chat: horas entre respuestas automáticas', 'Una misma conversación recibe la respuesta automática de la tienda como máximo una vez en este número de horas.', 1, 72],
  ['supportRatingDays', 'Soporte: días para calificar la atención', 'Días, desde que un reporte se resuelve, en los que el cliente puede calificar la atención recibida.', 1, 90],
  ['emailLogRetentionDays', 'Datos: días que se guarda el registro de correos', 'Pasado este plazo se borra el registro de cada correo enviado (destinatario y asunto). Indícalo también en la política de privacidad.', 90, 1825],
  ['webhookPayloadRetentionDays', 'Datos: días que se guarda el detalle de los webhooks', 'Pasado este plazo se borra el contenido que enviaron Stripe, PayPal o Shippo (puede incluir nombres y direcciones). El registro del evento se conserva.', 30, 365],
  ['readNotificationRetentionDays', 'Datos: días que se guardan las notificaciones leídas', 'Las notificaciones leídas o descartadas se borran pasado este plazo. Las no leídas se conservan.', 30, 1825],
  ['processorFeeBatchSize', 'Comisiones Stripe/PayPal: cobros por conciliación', 'Cuántos cobros se consultan en Stripe o PayPal cada 30 minutos para registrar su comisión.', 5, 200],
  ['processorFeeRetryMinutes', 'Comisiones Stripe/PayPal: minutos antes de reintentar', 'Si el procesador aún no liquidó un cobro o la consulta falló, se vuelve a consultar pasado este tiempo (se duplica en cada intento, como máximo un día).', 15, 1440],
  ['processorFeeMaxAttempts', 'Comisiones Stripe/PayPal: intentos antes de revisión manual', 'Tras este número de consultas sin éxito, el cobro pasa a revisión manual en Finanzas.', 3, 50],
  ['processorPayoutLookbackDays', 'Depósitos de Stripe: días hacia atrás', 'Cada hora se registran en contabilidad los depósitos de Stripe a tu banco (y los devueltos) de estos últimos días.', 7, 90],
] as const;

function TaxRatesCard({ rates, onChanged }: { rates: any[]; onChanged: () => void }) {
  const toRow = (r: any) => ({ ...r, ratePct: String(+(Number(r.rate) * 100).toFixed(3)), reducedPct: r.reducedRate != null ? String(+(Number(r.reducedRate) * 100).toFixed(3)) : '' });
  const [rows, setRows] = useState<any[]>(() => rates.map(toRow));
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState({ countryCode: '', taxName: '', ratePct: '' });
  const [regionsOf, setRegionsOf] = useState<string | null>(null);
  // Saving one country loads them all again: what is being typed in the other rows stays.
  const base = useRef<any[]>(rows);
  useEffect(() => {
    const from = base.current;
    const next = rates.map(toRow);
    base.current = next;
    setRows((cur) => mergeRowEdits('countryCode', from, cur, next));
  }, [rates]);
  const saveRow = async (r: any) => {
    setBusy(r.countryCode);
    try {
      await put('/admin/tax-rates', {
        countryCode: r.countryCode, taxName: r.taxName, rate: Number(r.ratePct || 0) / 100, isActive: r.isActive, notes: r.notes || undefined,
        reducedRate: r.reducedPct !== '' && r.reducedPct != null ? Number(r.reducedPct) / 100 : null,
        appliesToShipping: !!r.appliesToShipping, pricesIncludeTax: !!r.pricesIncludeTax,
        calculationProvider: r.calculationProvider === 'STRIPE_TAX' ? 'STRIPE_TAX' : 'RATES',
      });
      base.current = withRow('countryCode', base.current, r);
      toast.success(t('Impuesto de {c} guardado.', { c: countryName(r.countryCode) }));
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const remove = async (code: string) => {
    if (!confirm(t('¿Eliminar el impuesto de {c}? Ese país quedará con 0 %.', { c: countryName(code) }))) return;
    try {
      await del(`/admin/tax-rates/${code}`);
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const add = async () => {
    if (!draft.countryCode || !draft.taxName) return toast.error(t('Indica país y nombre del impuesto.'));
    await saveRow({ ...draft, reducedPct: '', isActive: true });
    setDraft({ countryCode: '', taxName: '', ratePct: '' });
  };
  const sorted = [...rows].sort((a, b) => countryName(a.countryCode).localeCompare(countryName(b.countryCode)));
  return (
    <Card>
      <CardHeader icon={<Percent />} title={t('Impuestos por país de destino')} subtitle={t('Se aplican según el país de la dirección de envío; en «Estados» puedes fijar tasas por estado o provincia (p. ej., EE. UU.). Países sin tasa: 0 %. La tasa reducida se usa en productos de categoría fiscal «Reducida»; los «Exentos» no pagan impuesto.')} />
      <p className="mx-5 mt-4 rounded-lg bg-surface px-4 py-3 text-xs text-muted">{t('Stripe Tax: actívalo primero en tu panel de Stripe y registra allí los estados donde debes cobrar. Con el interruptor encendido, Stripe calcula el impuesto de ese país por dirección exacta (las tasas de esta fila no se usan) y cada venta y reembolso queda en sus reportes fiscales.')}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1080px] text-sm">
          <thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('País')}</th><th>{t('Impuesto')}</th><th className="w-28">{t('Tasa')}</th><th className="w-28">{t('Tasa reducida')}</th><th title={t('El cargo de envío también paga impuesto.')}>{t('Grava envío')}</th><th title={t('Los precios publicados ya incluyen el impuesto para compradores de este país: se desglosa, no se suma.')}>{t('Precio con impuesto incluido')}</th><th title={t('Stripe calcula el impuesto exacto por dirección, solo en los estados donde te registraste en Stripe. Pensado para EE. UU.')}>{t('Stripe Tax')}</th><th>{t('Activo')}</th><th className="w-40" /></tr></thead>
          <tbody className="divide-y divide-line">
            {sorted.map((r) => {
              const upd = (k: string, v: any) => setRows((rs) => rs.map((x) => (x.countryCode === r.countryCode ? { ...x, [k]: v } : x)));
              return (
                <tr key={r.countryCode}>
                  <td className="px-5 py-2 font-semibold">{countryName(r.countryCode)} <span className="text-xs text-muted">{r.countryCode}</span>{r.notes && <span className="block text-xs font-normal text-muted">{r.notes}</span>}
                    {r.calculationProvider === 'STRIPE_TAX' && Array.isArray(r.stripeRegistrations) && (
                      r.stripeRegistrations.length
                        ? <span className="mt-1 block text-xs font-normal text-muted">{t('Stripe cobra impuesto solo en: {a}', { a: r.stripeRegistrations.join(', ') })}</span>
                        : <span className="mt-1 block rounded bg-amber-50 px-2 py-1 text-xs font-normal text-amber-800">{t('Stripe Tax no tiene ningún registro en este país: el impuesto sale en 0 % en todas las compras. Regístrate en Stripe → Tax → Registrations o apaga Stripe Tax para usar las tasas por estado.')}</span>
                    )}</td>
                  <td className="pr-3"><Input rule="businessName" value={r.taxName} onChange={(e) => upd('taxName', e.target.value)} className="h-9" /></td>
                  <td className="pr-3"><Input rule="percent" inputMode="decimal" value={r.ratePct} onChange={(e) => upd('ratePct', e.target.value.replace(/[^\d.]/g, ''))} suffix="%" className="h-9" /></td>
                  <td className="pr-3"><Input rule="percent" inputMode="decimal" value={r.reducedPct} placeholder={r.ratePct} onChange={(e) => upd('reducedPct', e.target.value.replace(/[^\d.]/g, ''))} suffix="%" className="h-9" aria-label={t('Tasa reducida')} /></td>
                  <td><Switch checked={!!r.appliesToShipping} onCheckedChange={(v) => upd('appliesToShipping', v)} /></td>
                  <td><Switch checked={!!r.pricesIncludeTax} onCheckedChange={(v) => upd('pricesIncludeTax', v)} /></td>
                  <td><Switch checked={r.calculationProvider === 'STRIPE_TAX'} onCheckedChange={(v) => upd('calculationProvider', v ? 'STRIPE_TAX' : 'RATES')} /></td>
                  <td><Switch checked={!!r.isActive} onCheckedChange={(v) => upd('isActive', v)} /></td>
                  <td className="pr-5 text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => setRegionsOf(r.countryCode)} title={t('Tasas por estado o provincia de la dirección de envío')}>
                      {t('Estados')}{r.regionCount ? ` (${r.regionActive}/${r.regionCount})` : ''}
                    </Button>
                    <Button size="sm" variant="outline" loading={busy === r.countryCode} onClick={() => saveRow(r)}>{t('Guardar')}</Button>
                    <Button size="icon" variant="ghost" onClick={() => remove(r.countryCode)} aria-label={t('Eliminar')}><Trash2 /></Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-1 gap-3 border-t border-line p-5 sm:grid-cols-[1.4fr_1fr_120px_auto]">
        <CountrySelect value={draft.countryCode} onChange={(v) => setDraft({ ...draft, countryCode: v })} label={t('Agregar país')} />
        <Field label={t('Nombre del impuesto')}><Input rule="businessName" value={draft.taxName} onChange={(e) => setDraft({ ...draft, taxName: e.target.value })} placeholder={t('IVA, VAT, GST…')} /></Field>
        <Field label={t('Tasa')}><Input rule="percent" inputMode="decimal" value={draft.ratePct} onChange={(e) => setDraft({ ...draft, ratePct: e.target.value.replace(/[^\d.]/g, '') })} suffix="%" /></Field>
        <Button className="self-end" onClick={add}><Plus /> {t('Agregar')}</Button>
      </div>
      <p className="px-5 pb-5 text-xs text-muted">{t('Las tasas iniciales son tasas generales de referencia; confírmalas con tu asesor fiscal. El impuesto aplicado queda guardado como evidencia en cada pedido.')}</p>
      <TaxRegionsDialog stripeTax={rows.some((x) => x.countryCode === regionsOf && x.calculationProvider === 'STRIPE_TAX')} countryCode={regionsOf ?? ''} open={!!regionsOf} onOpenChange={(o) => !o && setRegionsOf(null)} onChanged={onChanged} />
    </Card>
  );
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get('/admin/settings') });
  const [tab, setTab] = useState<string>('general');
  // Deep link from other screens (e.g. Finanzas → Impuestos → «Configurar umbrales»): ?tab=commissions
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('tab');
    if (v && TABS.some(([k]) => k === v)) setTab(v);
  }, []);
  const [s, setS] = useState<any>(null);
  const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false);
  const languages = useLanguageCheck();
  // Server values the form started from. Some cards save on their own and load everything again: the settings
  // edited but not saved yet must survive that.
  const base = useRef<{ settings: any; rate: string }>({ settings: {}, rate: '' });
  useEffect(() => {
    if (!q.data) return;
    const from = base.current;
    const next = { settings: structuredClone(q.data.settings), rate: q.data.commission ? String(+(q.data.commission.rate * 100).toFixed(2)) : '' };
    base.current = { settings: structuredClone(next.settings), rate: next.rate };
    setS((cur: any) => (cur ? mergeEdits(from.settings, cur, next.settings) : next.settings));
    setRate((cur) => keepEdited(from.rate, cur, next.rate));
  }, [q.data]);
  // Nothing here saves on its own: edits wait for «Guardar cambios». Say so while there are any, and warn before
  // the tab is closed or reloaded with them (an admin picking hero products lost them that way).
  const rateChanged = rate !== '' && !!q.data?.commission && Math.abs(Number(rate) / 100 - q.data.commission.rate) > 1e-9;
  const dirty = !!(s && q.data) && (rateChanged || Object.entries(s).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q.data.settings[k])));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  if (queryFailed(q)) return <QueryError q={q} className="" />;
  if (q.isLoading || !s) return <PageLoader />;
  const d = q.data;
  const set = (k: string, v: any) => setS({ ...s, [k]: v });
  /** Empty box stays empty (the API then explains the allowed range); otherwise a number. */
  const numOrBlank = (v: string) => (v === '' || v === '.' ? '' : v.endsWith('.') || !Number.isFinite(Number(v)) ? v : Number(v));
  const setReco = (patch: Record<string, any>) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), recommendations: { ...(s['catalog.listing']?.recommendations ?? {}), ...patch } });
  const save = () => {
    const changed = Object.fromEntries(Object.entries(s).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(d.settings[k])));
    if (changed['marketplace.currency'] && !confirm(t('Cambiar la moneda del marketplace retira los carritos activos y los productos necesitarán precios en {c}. ¿Continuar?', { c: changed['marketplace.currency'] as string })))
      return;
    if (changed['features.maintenance_mode'] === true && !confirm(t('Al activar el modo mantenimiento, compradores, vendedores y el resto del equipo verán una pantalla de mantenimiento y no podrán usar el sitio hasta que lo desactives. ¿Continuar?')))
      return;
    const gaps = [
      ...('home.layout' in changed ? homeLayoutGaps(changed['home.layout'] as any) : []),
      ...('seo.defaults' in changed ? seoGaps(changed['seo.defaults'] as any) : []),
      ...('payments.bank_transfer' in changed ? bankTransferGaps(changed['payments.bank_transfer'] as any) : []),
    ];
    languages.check(gaps, () => commit(changed));
  };
  const commit = async (changed: Record<string, any>) => {
    setBusy(true);
    try {
      const commissionRate = rateChanged ? Number(rate) / 100 : undefined;
      // Amounts are edited as text (so decimals can be typed) and sent as numbers.
      if (Array.isArray(changed['shipping.rates']))
        changed['shipping.rates'] = (changed['shipping.rates'] as any[]).map((x) => ({ ...x, amount: Number(x.amount || 0), estimated_days: Number(x.estimated_days || 0) }));
      if (changed['payments.moncash']) changed['payments.moncash'] = moncashToSave(changed['payments.moncash']);
      const r = await put('/admin/settings', { settings: changed, commissionRate });
      base.current = { settings: s, rate }; // what was sent; anything typed meanwhile is kept
      qc.setQueryData(['admin-settings'], r);
      qc.invalidateQueries({ queryKey: ['public-config'] });
      qc.invalidateQueries({ queryKey: ['geo-context'] });
      if (changed['payments.moncash'] || changed['fx.rates']) qc.invalidateQueries({ queryKey: ['admin-moncash-status'] });
      toast.success(t('Configuración guardada. Cada cambio queda versionado y auditado.'));
      if (changed['marketplace.currency'] || changed['marketplace.locale']) setTimeout(() => window.location.reload(), 600);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const rates = s['shipping.rates'] as any[];
  const bt = s['payments.bank_transfer'] ?? {};
  const setBt = (k: string, v: any) => set('payments.bank_transfer', { ...bt, [k]: v });
  const setRateRow = (i: number, k: string, v: any) => set('shipping.rates', rates.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const SYS_ICON: Record<string, any> = { API: Code2, PAYMENTS: CreditCard, STORAGE: Database, MODERATION: Layers, SHIPPING: Truck, EMAIL: Send };
  const allOk = d.system.every((x: any) => x.status === 'Operativo');
  const TONE: Record<string, any> = { Operativo: 'green', 'Modo prueba': 'amber', 'Con retraso': 'amber', 'Con fallas': 'amber', Desactivado: 'gray', 'Sin configurar': 'gray', Caído: 'red' };
  const cur = s['marketplace.currency'];
  return (
    <>
      <PageHeader crumbs={[{ label: t('Ajustes') }, { label: t('Configuración') }]} title={t('Configuración')} description={t('Administra la configuración general del marketplace multivendedor.')}
        actions={<><Button variant="ghost" asChild><Link href="/admin/configuracion/verificacion"><ShieldCheck /> {t('Verificación de producción')}</Link></Button><Button variant="secondary" onClick={() => { setS(structuredClone(d.settings)); setRate(d.commission ? String(+(d.commission.rate * 100).toFixed(2)) : ''); }}>{t('Cancelar')}</Button><Button onClick={save} loading={busy}><Check /> {t('Guardar cambios')}</Button></>} />
      <ReadinessBanner />
      {languages.dialog}
      <div className="mb-5 inline-flex flex-wrap gap-1 rounded-xl border border-line bg-white p-1">
        {TABS.map(([v, l, I]) => <button key={v} onClick={() => setTab(v)} className={cn('flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold', tab === v ? 'bg-brand-50 text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}><I className="size-4" /> {t(l)}</button>)}
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          {tab === 'general' && (
            <>
              <Card>
                <CardHeader icon={<Store />} title={t('Información del marketplace')} subtitle={t('Configura la información básica y la identidad de tu plataforma.')} />
                <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                  <Field label={t('Nombre del marketplace')} required><Input rule="businessName" value={s['marketplace.name']} onChange={(e) => set('marketplace.name', e.target.value)} /></Field>
                  <Field label={t('URL base')} required><Input value={s['marketplace.base_url']} onChange={(e) => set('marketplace.base_url', e.target.value)} /></Field>
                  <Field label={t('Moneda del marketplace')} required>
                    <Select value={cur} onChange={(e) => set('marketplace.currency', e.target.value)}>
                      {d.currencies.map((c: any) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
                    </Select>
                  </Field>
                  <Field label={t('Idioma predeterminado')} required>
                    <Select value={s['marketplace.locale']} onChange={(e) => set('marketplace.locale', e.target.value)}><option value="es">Español</option><option value="en">English</option><option value="fr">Français</option><option value="ht">Kreyòl ayisyen</option><option value="pt">Português (Brasil)</option></Select>
                  </Field>
                  <CountrySelect label={t('País predeterminado')} value={s['marketplace.default_country']} onChange={(v) => set('marketplace.default_country', v)} />
                  <Field label={t('Correo de soporte')} required><Input rule="email" icon={<Mail />} value={s['marketplace.support_email']} onChange={(e) => set('marketplace.support_email', e.target.value)} /></Field>
                  <Field label={t('Comisión por venta')} required><Input rule="percent" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} suffix="%" /></Field>
                </div>
                <p className="px-5 pb-5 text-xs text-muted">{t('El marketplace opera en una sola moneda. Los pedidos anteriores conservan su moneda original. Los impuestos se configuran por país en la pestaña Impuestos.')}</p>
              </Card>
              <Card>
                <CardHeader icon={<LayoutTemplate />} title={t('Catálogo')} subtitle={t('Cómo se listan los productos en el catálogo, las categorías y la búsqueda.')} />
                <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                  <Field label={t('Productos por página')} required hint={t('Entre {a} y {b}. Al superar esta cantidad, el catálogo muestra páginas.', { a: 4, b: 60 })}>
                    <Input inputMode="numeric" value={String(s['catalog.listing']?.pageSize ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), pageSize: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                  <Field label={t('Fotos de los productos')} hint={t('Se aplica a las tarjetas de producto (portada, catálogo, búsqueda, relacionados, favoritos). En la página del producto la foto siempre se ve completa. Las fotos nunca se deforman.')}>
                    <Select value={s['catalog.listing']?.imageFit ?? 'COVER'} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageFit: e.target.value })}>
                      <option value="COVER">{t('Llenar la tarjeta (recomendado)')}</option>
                      <option value="CONTAIN">{t('Foto completa con márgenes blancos')}</option>
                    </Select>
                  </Field>
                  <Field label={t('Ancho recomendado de las fotos')} hint={t('Píxeles. Ancho y alto recomendados definen la proporción que se sugiere a los vendedores.')}>
                    <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.recommendedWidth ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), recommendedWidth: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
                  </Field>
                  <Field label={t('Alto recomendado de las fotos')} hint={t('Píxeles. Ancho y alto recomendados definen la proporción que se sugiere a los vendedores.')}>
                    <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.recommendedHeight ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), recommendedHeight: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
                  </Field>
                  <Field label={t('Ancho mínimo de las fotos')} hint={t('Píxeles. Por debajo, el editor avisa al vendedor de que la foto puede verse borrosa.')}>
                    <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.minWidth ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), minWidth: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
                  </Field>
                  <Field label={t('Alto mínimo de las fotos')} hint={t('Píxeles. Por debajo, el editor avisa al vendedor de que la foto puede verse borrosa.')}>
                    <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.minHeight ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), minHeight: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
                  </Field>
                  <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
                    <span className="flex-1"><b className="block text-sm">{t('Optimizar fotos al subirlas')}</b><span className="text-xs text-muted">{t('El navegador del vendedor convierte las fotos a WebP y reduce las muy grandes antes de subirlas. Las subidas son más rápidas y no superan el límite de 8 MB. Nunca se agrandan ni se deforman.')}</span></span>
                    <Switch checked={s['catalog.listing']?.imageCompression?.enabled !== false} onCheckedChange={(v) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ enabled: v })} />
                  </div>
                  <Field label={t('Lado máximo de las fotos')} hint={t('Píxeles. El lado más largo se reduce a este tamaño; no puede ser menor que el tamaño recomendado.')}>
                    <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageCompression?.maxSide ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ maxSide: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                  <Field label={t('Calidad de compresión')} hint={t('Entre 50 y 100. Con 85 la diferencia no se nota y el archivo pesa mucho menos.')}>
                    <Input inputMode="numeric" suffix="%" value={String(s['catalog.listing']?.imageCompression?.quality ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ quality: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                  <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
                    <span className="flex-1"><b className="block text-sm">{t('Video del producto')}</b><span className="text-xs text-muted">{t('Los vendedores pueden subir un video por producto (MP4, WebM o MOV). El archivo va directo al almacenamiento, sin pasar por el servidor, y en la ficha solo se descarga cuando el comprador lo reproduce. Al desactivarlo no se pueden subir videos nuevos; los ya publicados se siguen mostrando.')}</span></span>
                    <Switch checked={s['catalog.listing']?.video?.enabled !== false} onCheckedChange={(v) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ enabled: v })} />
                  </div>
                  <Field label={t('Duración máxima del video')} hint={t('Segundos. Entre {a} y {b}.', { a: 5, b: 300 })}>
                    <Input inputMode="numeric" suffix="s" value={String(s['catalog.listing']?.video?.maxSeconds ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ maxSeconds: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                  <Field label={t('Tamaño máximo del video')} hint={t('MB. Entre {a} y {b}. Supabase debe permitir ese tamaño (Storage → Settings → Upload file size limit).', { a: 1, b: 100 })}>
                    <Input inputMode="numeric" suffix="MB" value={String(s['catalog.listing']?.video?.maxMb ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ maxMb: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                  <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Recomendaciones')}</b><span className="text-xs text-muted">{t('Cómo se eligen los productos de «También te puede interesar», «Recomendado para ti» y «Completa tu compra».')}</span></div>
                  <Field label={t('Candidatos entre los que se elige')} hint={t('Se muestran productos al azar entre los mejores candidatos, dando más probabilidad a los más relevantes, para que no salgan siempre los mismos. En la portada son al menos el triple de los que se muestran. Entre {a} y {b}.', { a: 4, b: 48 })}>
                    <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.poolSize ?? '')} onChange={(e) => setReco({ poolSize: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
                  </Field>
                  <Field label={t('Peso de la misma categoría')} hint={t('Cuánto cuenta ser de la misma categoría frente a «vistos juntos». Más alto = productos más parecidos. Entre {a} y {b}.', { a: 0, b: 5 })}>
                    <Input inputMode="decimal" value={String(s['catalog.listing']?.recommendations?.categoryWeight ?? '')} onChange={(e) => setReco({ categoryWeight: numOrBlank(e.target.value.replace(/[^\d.]/g, '')) })} />
                  </Field>
                  <Field label={t('Personas mínimas para relacionar dos productos')} hint={t('Dos productos solo se consideran «vistos juntos» si al menos este número de personas distintas vio ambos. Se aplica en el siguiente recálculo (cada 6 horas). Entre {a} y {b}.', { a: 1, b: 10 })}>
                    <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.minCoViewers ?? '')} onChange={(e) => setReco({ minCoViewers: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
                  </Field>
                  <Field label={t('Días que cuenta lo ya visto')} hint={t('En la página del producto y el carrito, lo que el comprador abrió en estos días aparece menos. 0 = desactivado. Entre {a} y {b}.', { a: 0, b: 30 })}>
                    <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.seenDays ?? '')} onChange={(e) => setReco({ seenDays: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
                  </Field>
                  <Field label={t('Rebaja de lo ya visto')} hint={t('Cuánto baja la puntuación de lo ya visto. 100 = solo aparece si no queda nada más.')}>
                    <Input inputMode="numeric" suffix="%" value={String(s['catalog.listing']?.recommendations?.seenPenalty ?? '')} onChange={(e) => setReco({ seenPenalty: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
                  </Field>
                </div>
              </Card>
              <ProductTranslationEditor value={s['catalog.translation']} onChange={(v) => set('catalog.translation', v)} />
              <ProductAiEditor value={s['catalog.ai_assistant']} onChange={(v) => set('catalog.ai_assistant', v)} />
              <Card>
                <CardHeader icon={<Receipt />} title={t('Recibos')} subtitle={t('Qué tiendas muestran su identificación fiscal en el recibo del comprador.')} />
                <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-3">
                  {RECEIPT_TAX_ID_TYPES.map((code) => {
                    const list: string[] = s['receipts.seller_tax_id']?.entityTypes ?? [];
                    return (
                      <div key={code} className="flex items-center gap-3 rounded-xl border border-line p-4">
                        <span className="flex-1 text-sm font-semibold">{entityLabel(code)}</span>
                        <Switch
                          checked={list.includes(code)}
                          onCheckedChange={(v) => set('receipts.seller_tax_id', { entityTypes: v ? [...list.filter((c) => c !== code), code] : list.filter((c) => c !== code) })}
                        />
                      </div>
                    );
                  })}
                </div>
                <p className="px-5 pb-5 text-xs text-muted">{t('La identificación fiscal de personas físicas, empresas individuales / autónomos y «Otro» nunca se muestra, porque puede ser un documento personal (SSN, Cédula, CPF). Solo la ve el comprador en su recibo; vendedores y personal no la reciben en el detalle del pedido.')}</p>
              </Card>
              <DeliveryCountryCard
                value={s['geo.delivery'] ?? { ipDetection: true, showSelector: true, countries: [] }}
                defaultCountry={s['marketplace.default_country']}
                onChange={(v) => set('geo.delivery', v)}
              />
              <Card>
                <CardHeader icon={<Settings />} title={t('Opciones del marketplace')} subtitle={t('Controla las funcionalidades principales de tu plataforma.')} />
                <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
                  {[['features.featured_products', Star, t('Producto destacado'), t('Permite destacar productos en la portada.')], ['features.seller_registration', UserPlus, t('Registro de vendedores'), t('Permite el registro de nuevos vendedores en la plataforma.')], ['features.mandatory_moderation', Shield, t('Moderación obligatoria'), t('Revisa y aprueba productos y cambios antes de publicarlos.')], ['features.email_notifications', Mail, t('Notificaciones por email'), t('Envía notificaciones automáticas a vendedores y clientes.')], ['features.maintenance_mode', Wrench, t('Modo mantenimiento'), t('Cierra el sitio temporalmente: solo los administradores pueden entrar y usarlo.')], ['features.browser_language', Languages, t('Idioma del navegador'), t('En la primera visita, muestra el sitio en el idioma del navegador si es uno de los cinco disponibles. La elección del visitante en el selector siempre tiene prioridad.')], ['features.mfa_staff_required', KeyRound, t('Verificación en dos pasos para el equipo'), t('Soporte, moderadores y administradores deben escribir el código de su app de autenticación para usar el panel del equipo.')], ['features.mfa_seller_payouts_required', KeyRound, t('Verificación en dos pasos para cobros de vendedores'), t('Los dueños de tienda deben escribir el código de su app de autenticación para cambiar métodos de cobro, datos fiscales y retiros.')], ['features.low_stock_notices', Layers, t('Aviso diario de stock bajo'), t('Cada mañana, el dueño de cada tienda recibe en la campana y por correo las variantes que llegaron a su stock mínimo.')], ['features.follower_new_product_notices', Users, t('Avisos a seguidores de tiendas'), t('Quien sigue una tienda recibe un aviso cuando publica un producto nuevo (como máximo uno por tienda y día).')], ['features.store_directory', Store, t('Directorio de tiendas'), t('Muestra la página pública «Vendedores» con el listado de tiendas y sus enlaces en el menú, el pie de página, la portada y las tiendas. Apagado, el listado no existe; la página de cada tienda sigue abierta.')]].map(([k, I, title, desc]: any) => (
                    <div key={k} className="flex items-start gap-3 rounded-xl border border-line p-4"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><I className="size-5" /></span><span className="flex-1"><b className="block text-sm">{t(title)}</b><span className="text-xs text-muted">{t(desc)}</span></span><Switch checked={!!s[k]} onCheckedChange={(v) => set(k, v)} /></div>
                  ))}
                </div>
              </Card>
            </>
          )}
          {tab === 'disputes' && <ChargebackPolicyCard />}
          {tab === 'taxes' && <TaxRatesCard rates={d.taxRates} onChanged={() => qc.invalidateQueries({ queryKey: ['admin-settings'] })} />}
          {tab === 'commissions' && (
            <>
            <Card>
              <CardHeader icon={<Coins />} title={t('Comisiones y política de pagos')} subtitle={t('Reglas comerciales versionadas aplicadas en el checkout.')} />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <Field label={t('Comisión global por venta')}><Input rule="percent" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} suffix="%" /></Field>
                <div className="rounded-xl bg-surface p-4 text-sm"><p className="text-muted">{t('Versión vigente desde')}</p><b>{d.commission ? fmtDate(d.commission.effectiveFrom) : '—'}</b><p className="mt-1 text-xs text-muted">{t('Base: precio del producto después de descuentos (sin envío ni impuestos).')}</p></div>
                {d.payoutPolicy && (
                  <div className="rounded-xl border border-line p-4 text-sm sm:col-span-2">
                    <p className="font-bold">{t('Política de retiros ({c})', { c: d.payoutPolicy.currency })}</p>
                    <ul className="mt-2 space-y-1 text-muted">
                      <li>{t('Liberación de fondos: al entregarse el pedido')}{d.payoutPolicy.hold ? ` + ${Math.round(d.payoutPolicy.hold / 86400)} ${t('días')}` : ''}.</li>
                      <li>{t('Monto mínimo de retiro')}: <b className="text-ink">{money(d.payoutPolicy.minimum, d.payoutPolicy.currency)}</b>.</li>
                      <li>{t('Aprobación')}: {d.payoutPolicy.approval_mode === 'MANUAL' ? t('manual por el equipo de finanzas') : t('automática')}.</li>
                    </ul>
                  </div>
                )}
                <div className="flex items-start justify-between gap-3 rounded-xl border border-line p-4 text-sm sm:col-span-2" data-commission-breakdown-setting>
                  <span><b className="block">{t('Mostrar el desglose de comisión al vendedor')}</b><span className="text-xs text-muted">{t('Apagado: en Finanzas, en su estado de cuenta, en sus pedidos y en el correo de nueva venta el vendedor ve sus ventas y su ganancia neta, sin el monto ni el porcentaje de la comisión. Solo las facturas muestran el detalle: la mensual de comisiones y las de pedido que le envíes. Los cálculos no cambian.')}</span></span>
                  <Switch checked={!!s['features.seller_commission_breakdown']} onCheckedChange={(v) => set('features.seller_commission_breakdown', v)} />
                </div>
              </div>
            </Card>
            {s['finance.affiliate_payouts'] && <AffiliatePayoutSettingsCard value={s['finance.affiliate_payouts']} onChange={(v) => set('finance.affiliate_payouts', v)} />}
            <SellerBalanceSettingsCard value={s['finance.seller_balance']} onChange={(v) => set('finance.seller_balance', v)} />
            <RollingReserveSettingsCard value={s['finance.rolling_reserve']} onChange={(v) => set('finance.rolling_reserve', v)} />
            <TaxFormsSettingsCard value={s['finance.tax_forms']} onChange={(v) => set('finance.tax_forms', v)} />
            <PeriodCloseSettingsCard value={s['finance.period_close']} onChange={(v) => set('finance.period_close', v)} />
            <CommissionInvoiceSettingsCard value={s['finance.commission_invoices']} onChange={(v) => set('finance.commission_invoices', v)} />
            </>
          )}
          {tab === 'shipping' && (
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
          )}
          {tab === 'payments' && (
            <>
            <Card>
              <CardHeader icon={<Landmark />} title={t('Transferencia bancaria')} subtitle={t('Datos que reciben los compradores que pagan por transferencia.')} />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-xl border border-line p-4 sm:col-span-2">
                  <span><b className="block text-sm">{t('Aceptar pagos por transferencia')}</b><span className="text-xs text-muted">{t('El inventario se reserva hasta que finanzas confirme el pago (plazo en Seguridad).')}</span></span>
                  <Switch checked={!!bt.enabled} onCheckedChange={(v) => setBt('enabled', v)} />
                </div>
                <Field label={t('Banco')} required><Input rule="businessName" value={bt.bank_name ?? ''} onChange={(e) => setBt('bank_name', e.target.value)} /></Field>
                <Field label={t('Titular de la cuenta')} required><Input rule="businessName" value={bt.account_holder ?? ''} onChange={(e) => setBt('account_holder', e.target.value)} /></Field>
                <Field label={t('Número de cuenta')} required><Input rule="bankAccount" value={bt.account_number ?? ''} onChange={(e) => setBt('account_number', e.target.value)} /></Field>
                <Field label={t('Routing / SWIFT / BIC')}><Input rule="swift" value={bt.routing_or_swift ?? ''} onChange={(e) => setBt('routing_or_swift', e.target.value || null)} /></Field>
                <Field label={t('IBAN')} className="sm:col-span-2"><Input rule="bankAccount" value={bt.iban ?? ''} onChange={(e) => setBt('iban', e.target.value || null)} /></Field>
                <Field label={t('Instrucciones para el comprador')} className="sm:col-span-2"><Textarea rows={3} value={bt.instructions ?? ''} onChange={(e) => setBt('instructions', e.target.value)} /></Field>
                {([['instructionsEn', 'English'], ['instructionsFr', 'Français'], ['instructionsHt', 'Kreyòl ayisyen'], ['instructionsPt', 'Português (Brasil)']] as const).map(([k, name]) => (
                  <Field key={k} label={`${t('Instrucciones para el comprador')} (${name})`} hint={t('Si lo dejas vacío, se muestra el texto en español.')}><Textarea rows={3} maxLength={1000} value={bt[k] ?? ''} onChange={(e) => setBt(k, e.target.value)} data-bank-instructions={k} /></Field>
                ))}
              </div>
            </Card>
            <MoncashSettingsCard value={s['payments.moncash']} base={s['marketplace.currency']} onChange={(v) => set('payments.moncash', v)} />
            </>
          )}
          {tab === 'currencies' && <FxRatesEditor value={s['fx.rates']} onChange={(v) => set('fx.rates', v)} />}
          {tab === 'home' && <><HomeLayoutEditor value={s['home.layout']} defaults={d.homeLayoutDefaults} onChange={(v) => set('home.layout', v)} /><FlashDealsAdmin /></>}
          {tab === 'help' && <HelpEditor settings={s} />}
          {tab === 'seo' && <SeoEditor value={s['seo.defaults']} onChange={(v) => set('seo.defaults', v)} marketplaceName={s['marketplace.name']} />}
          {tab === 'google' && <GoogleEditor value={s['google.integrations']} siteUrl={s['seo.defaults']?.canonicalUrl || s['marketplace.base_url']} defaultCountry={s['marketplace.default_country']} onChange={(v) => set('google.integrations', v)} />}
          {tab === 'notifications' && (
            <Card>
              <CardHeader icon={<Bell />} title={t('Notificaciones')} subtitle={t('Canales de aviso a compradores y vendedores.')} />
              <div className="space-y-3 p-5 text-sm">
                <div className="flex items-center justify-between rounded-xl border border-line p-4"><span><b className="block">{t('Notificaciones por correo')}</b><span className="text-xs text-muted">{t('Pedidos, pagos, envíos, moderación, retiros y soporte, en el idioma de cada usuario.')}</span></span><Switch checked={!!s['features.email_notifications']} onCheckedChange={(v) => set('features.email_notifications', v)} /></div>
                <div className="rounded-xl bg-emerald-50 p-4 text-emerald-800">{t('Los correos se envían con Resend desde el dominio verificado del marketplace.')}</div>
                <div className="flex items-center justify-between rounded-xl border border-line p-4"><span><b className="block">{t('Mensajería en la plataforma')}</b><span className="text-xs text-muted">{t('Avisos de mensajes nuevos en el panel y la campana.')}</span></span><Badge tone="green">{t('Activo')}</Badge></div>
                <div className="rounded-xl border border-line p-4" data-bell-archive-days>
                  <Field label={t('Días que una notificación leída sigue en la campana')} required
                    hint={`${t('Pasado este plazo, la notificación leída sale de la campana y queda solo en el historial («Ver todas las notificaciones»). Las no leídas siempre se muestran.')} ${t('Entre {a} y {b}.', { a: 1, b: 365 })}`}>
                    <Input inputMode="numeric" className="max-w-[140px]" value={String(s['security.controls']?.notificationBellArchiveDays ?? '')}
                      onChange={(e) => set('security.controls', { ...(s['security.controls'] ?? {}), notificationBellArchiveDays: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                </div>
              </div>
            </Card>
          )}
          {tab === 'security' && (
            <Card>
              <CardHeader icon={<Shield />} title={t('Controles de seguridad')} subtitle={t('Límites contra fraude y abuso. Se aplican al guardar.')} />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                {SECURITY_FIELDS.map(([key, label, hint, min, max]) => (
                  <Field key={key} label={t(label)} required hint={`${t(hint)} ${t('Entre {a} y {b}.', { a: min, b: max })}`}>
                    <Input inputMode="numeric" value={String(s['security.controls']?.[key] ?? '')}
                      onChange={(e) => set('security.controls', { ...(s['security.controls'] ?? {}), [key]: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
                  </Field>
                ))}
              </div>
            </Card>
          )}
          {tab === 'roles' && (
            <Card>
              <CardHeader icon={<Users />} title={t('Roles y permisos')} subtitle={t('Roles del sistema y permisos asignados (RBAC).')} />
              <table className="w-full text-sm"><thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Rol')}</th><th>{t('Descripción')}</th><th>{t('Usuarios')}</th><th>{t('Permisos')}</th></tr></thead>
                <tbody className="divide-y divide-line">{d.roles.map((r: any) => <tr key={r.code}><td className="px-5 py-3 font-bold">{t(r.name)}<span className="block text-xs font-normal text-muted">{r.code}</span></td><td className="text-muted">{t(r.description ?? '')}</td><td>{r.users}</td><td>{r.permissions}</td></tr>)}</tbody></table>
              <p className="p-5 text-xs text-muted">{t('Asigna o revoca roles a cada persona desde la sección Usuarios.')}</p>
              <div className="grid grid-cols-1 gap-4 border-t border-line p-5 lg:grid-cols-2" data-role-scope>
                {(['SUPPORT', 'MODERATOR'] as const).map((r) => (
                  <div key={r} className="rounded-xl border border-line p-4">
                    <p className="font-bold">{t(ROLE_NAMES[r])}</p>
                    <p className="mt-3 text-xs font-bold uppercase text-emerald-700">{t('Puede')}</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{ROLE_SCOPE[r]!.can.map((x) => <li key={x}>{t(x)}</li>)}</ul>
                    <p className="mt-3 text-xs font-bold uppercase text-red-700">{t('No puede')}</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">{ROLE_SCOPE[r]!.cannot.map((x) => <li key={x}>{t(x)}</li>)}</ul>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
        <Card className="h-fit">
          <CardHeader icon={<Activity />} title={t('Estado del sistema')} subtitle={t('Monitorea la disponibilidad de los servicios principales.')} />
          <div className="space-y-3 p-5">
            {d.system.map((x: any) => { const I = SYS_ICON[x.code] ?? Activity; return (
              <div key={x.code} className="flex items-center gap-3 rounded-xl border border-line p-3"><span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-600"><I className="size-5" /></span><span className="flex-1"><b className="block text-sm">{t(x.name)}</b><span className="text-xs text-muted">{t(x.description)}</span>{x.detail && <span className="block text-xs text-muted" data-status-detail>{x.details?.length ? x.details.map((d: any) => t(d.text, d.vars)).join(' · ') : x.detail}</span>}</span><Badge tone={TONE[x.status] ?? 'amber'}>{t(x.status)}</Badge></div>
            ); })}
            <p className={cn('flex items-center gap-2 rounded-xl p-3 text-sm', allOk ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>{allOk ? <CheckCircle2 className="size-4" /> : <ShieldCheck className="size-4" />} {allOk ? t('Todos los servicios están funcionando correctamente.') : t('Algunos servicios están en modo prueba o requieren configuración.')}</p>
            <Link href="/admin/configuracion/verificacion" className="block text-sm font-semibold text-brand-700 hover:underline">{t('Ver la verificación de producción completa')}</Link>
          </div>
        </Card>
      </div>
      {dirty && (
        <div className="sticky bottom-4 z-30 mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 shadow-lg" role="status" data-settings-unsaved>
          <span className="text-sm font-semibold text-amber-800">{t('Tienes cambios sin guardar. Si sales de la página se pierden.')}</span>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => { setS(structuredClone(d.settings)); setRate(d.commission ? String(+(d.commission.rate * 100).toFixed(2)) : ''); }}>{t('Descartar')}</Button>
            <Button size="sm" onClick={save} loading={busy} data-settings-save-sticky><Check /> {t('Guardar cambios')}</Button>
          </span>
        </div>
      )}
    </>
  );
}
