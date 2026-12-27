'use client';
import { useState } from 'react';
import { ListChecks, Plus, Trash2 } from 'lucide-react';
import { t } from '@/lib/i18n';
import { TEXT_LANGS, type TextLocale } from '@/lib/language-gaps';
import type { RejectionReason } from '@/lib/payout-rejection';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/input';

const KINDS: [RejectionReason['kind'], string][] = [['ALL', 'Todos los métodos'], ['BANK', 'Cuentas bancarias'], ['WALLET', 'Zelle, PayPal y otras billeteras']];
const OTHERS = TEXT_LANGS.filter((l) => l.locale !== 'es');
const MAX = 20;
const oneLine = (v: string) => v.replace(/[\r\n]+/g, ' ');

/**
 * Setting finance.payout_rejection_reasons (Admin → Configuración → Comisiones): causes to choose from when a
 * payout method is rejected. Limits are enforced by the API (backend/src/admin/payout-rejection-reasons.ts).
 */
export function PayoutRejectionSettingsCard({ value, onChange }: { value: RejectionReason[]; onChange: (v: RejectionReason[]) => void }) {
  const [lang, setLang] = useState<TextLocale>('en');
  const name = OTHERS.find((l) => l.locale === lang)!.name;
  const edit = (i: number, x: Partial<RejectionReason>) => onChange(value.map((r, j) => (j === i ? { ...r, ...x } : r)));
  return (
    <Card className="mt-5" data-payout-rejection-settings>
      <CardHeader icon={<ListChecks />} title={t('Motivos de rechazo de un método de cobro')} subtitle={t('Aparecen al rechazar un método y la tienda ve los elegidos en su idioma. Escribe qué está mal y cómo corregirlo.')} />
      <div className="grid gap-3 p-5">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{t('Traducción que editas')}:</span>
          {OTHERS.map((l) => <Button key={l.locale} size="sm" variant={lang === l.locale ? 'primary' : 'outline'} onClick={() => setLang(l.locale)}>{l.name}</Button>)}
        </div>
        {value.map((r, i) => (
          <div key={r.id} className="grid gap-3 rounded-xl border border-line p-4" data-rejection-reason>
            <div className="flex items-end justify-between gap-2">
              <Field label={t('Se usa en')} className="w-full max-w-xs">
                <Select value={r.kind} onChange={(e) => edit(i, { kind: e.target.value as RejectionReason['kind'] })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</Select>
              </Field>
              <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} disabled={value.length <= 1} aria-label={t('Quitar')}><Trash2 /></Button>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <Field label={t('Motivo {n}', { n: i + 1 })} required><Textarea rows={2} value={r.es} maxLength={200} onChange={(e) => edit(i, { es: oneLine(e.target.value) })} /></Field>
              <Field label={`${t('Motivo {n}', { n: i + 1 })} (${name})`}><Textarea rows={2} value={r[lang] ?? ''} maxLength={200} onChange={(e) => edit(i, { [lang]: oneLine(e.target.value) })} /></Field>
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" onClick={() => onChange([...value, { id: crypto.randomUUID(), kind: 'ALL', es: '', en: '', fr: '', ht: '', pt: '' }])} disabled={value.length >= MAX}><Plus /> {t('Agregar motivo')}</Button>
          <span className="text-xs text-muted">{t('Máximo 20. Un cambio aquí no modifica los rechazos anteriores.')}</span>
        </div>
      </div>
    </Card>
  );
}
