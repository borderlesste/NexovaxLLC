'use client';

import { Sparkles } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { t } from '@/lib/i18n';

export interface ProductAiSettings { enabled: boolean; model: string; dailyLimit: number | '' }

/** Admin → Configuración → General: the AI assistant of the seller product editor. */
export function ProductAiEditor({ value, onChange }: { value?: Partial<ProductAiSettings>; onChange: (v: ProductAiSettings) => void }) {
  const v: ProductAiSettings = { enabled: true, model: 'claude-haiku-5-5', dailyLimit: 30, ...(value ?? {}) };
  const set = (patch: Partial<ProductAiSettings>) => onChange({ ...v, ...patch });
  return (
    <Card>
      <CardHeader icon={<Sparkles />} title={t('Asistente de IA para productos')}
        subtitle={t('El vendedor sube fotos y la IA completa el nombre, la categoría, las descripciones, los atributos, el peso estimado y el SEO. El vendedor revisa todo antes de publicar; la moderación sigue igual.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
          <span className="flex-1"><b className="block text-sm">{t('Asistente de IA en el editor de productos')}</b><span className="text-xs text-muted">{t('Usa la misma clave de Claude que las traducciones (ANTHROPIC_API_KEY). Sin la clave, el asistente no se muestra.')}</span></span>
          <Switch checked={v.enabled} onCheckedChange={(x) => set({ enabled: x })} />
        </div>
        <Field label={t('Modelo')} hint={t('Identificador del modelo de Claude. Debe poder leer imágenes.')}>
          <Input value={v.model} onChange={(e) => set({ model: e.target.value.trim() })} />
        </Field>
        <Field label={t('Análisis por tienda al día')} hint={t('Entre {a} y {b}.', { a: 1, b: 500 })}>
          <Input inputMode="numeric" value={String(v.dailyLimit)} onChange={(e) => set({ dailyLimit: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
        </Field>
      </div>
    </Card>
  );
}
