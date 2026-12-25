'use client';
import { useEffect, useRef, useState } from 'react';
import { Percent, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, put } from '@/lib/api';
import { countryName, t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { CountrySelect } from '@/components/shop/geo-fields';
import { mergeRowEdits, withRow } from '@/lib/form-merge';
import { TaxRegionsDialog } from '@/components/admin/tax-regions';

/** Admin → Configuración → Impuestos: each country is saved with its own button. */
export function TaxRatesCard({ rates, onChanged }: { rates: any[]; onChanged: () => void }) {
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
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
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
    if (!draft.countryCode || !draft.taxName) {
      toast.error(t('Indica país y nombre del impuesto.'));
      return false;
    }
    if (!(await saveRow({ ...draft, reducedPct: '', isActive: true }))) return false;
    setDraft({ countryCode: '', taxName: '', ratePct: '' });
    return true;
  };
  const saved = new Map(rates.map((r) => [r.countryCode, JSON.stringify(toRow(r))]));
  const edited = rows.filter((r) => saved.has(r.countryCode) && saved.get(r.countryCode) !== JSON.stringify(r));
  const drafted = !!(draft.countryCode || draft.taxName || draft.ratePct);
  useUnsavedChanges({
    dirty: edited.length > 0 || drafted, where: [t('Impuestos')],
    save: async (done) => {
      for (const r of edited) if (!(await saveRow(r))) return;
      if (!drafted || (await add())) done();
    },
  });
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
