'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Languages, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';

export interface ProductTranslationSettings { enabled: boolean; provider: 'CLAUDE' | 'GOOGLE'; model: string; batchSize: number | ''; showNotice: boolean }
interface Status { pending: number; done: number; failed: number; never: number; last_error: string | null; keyConfigured: boolean; provider: string; enabled: boolean }

/** Admin → Configuración → General: automatic translation of product texts into the four languages. */
export function ProductTranslationEditor({ value, onChange }: { value?: Partial<ProductTranslationSettings>; onChange: (v: ProductTranslationSettings) => void }) {
  const v: ProductTranslationSettings = { enabled: true, provider: 'CLAUDE', model: 'claude-haiku-5-5', batchSize: 10, showNotice: true, ...(value ?? {}) };
  const set = (patch: Partial<ProductTranslationSettings>) => onChange({ ...v, ...patch });
  const status = useQuery<Status>({ queryKey: ['admin-product-translations'], queryFn: () => get('/admin/product-translations'), refetchInterval: 30_000 });
  const [busy, setBusy] = useState(false);
  const s = status.data;
  const keyName = v.provider === 'GOOGLE' ? 'GOOGLE_TRANSLATE_API_KEY' : 'ANTHROPIC_API_KEY';

  const translateAll = async () => {
    setBusy(true);
    try {
      const r = await post<{ queued: number }>('/admin/product-translations/translate-all');
      toast.success(t('{n} productos en cola para traducir.', { n: r.queued }));
      status.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader icon={<Languages />} title={t('Traducción de productos')}
        subtitle={t('Traduce el título, las descripciones, la guía de tallas y el SEO de cada producto a español, inglés, francés, criollo haitiano y portugués de Brasil. El vendedor puede corregir cualquier idioma.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
          <span className="flex-1"><b className="block text-sm">{t('Traducción automática')}</b><span className="text-xs text-muted">{t('Al guardar un producto se traduce en segundo plano a los otros idiomas. Si falta una traducción, el comprador ve el texto original.')}</span></span>
          <Switch checked={v.enabled} onCheckedChange={(x) => set({ enabled: x })} />
        </div>
        <Field label={t('Proveedor')} hint={t('La clave del proveedor se guarda como secreto del servidor ({k}), nunca aquí.', { k: keyName })}>
          <Select value={v.provider} onChange={(e) => set({ provider: e.target.value as ProductTranslationSettings['provider'] })}>
            <option value="CLAUDE">Claude (Anthropic)</option>
            <option value="GOOGLE">Google Cloud Translation</option>
          </Select>
        </Field>
        {v.provider === 'CLAUDE' && (
          <Field label={t('Modelo')} hint={t('Identificador del modelo de Claude.')}>
            <Input value={v.model} onChange={(e) => set({ model: e.target.value.trim() })} />
          </Field>
        )}
        <Field label={t('Productos por minuto')} hint={t('Entre {a} y {b}.', { a: 1, b: 50 })}>
          <Input inputMode="numeric" value={String(v.batchSize)} onChange={(e) => set({ batchSize: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
        </Field>
        <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
          <span className="flex-1"><b className="block text-sm">{t('Aviso «Traducido automáticamente»')}</b><span className="text-xs text-muted">{t('Muestra el aviso con el enlace «Ver original» en la página del producto. Las correcciones del vendedor no lo muestran.')}</span></span>
          <Switch checked={v.showNotice} onCheckedChange={(x) => set({ showNotice: x })} />
        </div>
        <div className="space-y-2 rounded-xl bg-gray-50 p-4 text-sm sm:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            {s ? (s.keyConfigured ? <Badge tone="green">{t('Clave configurada')}</Badge> : <Badge tone="red">{t('Falta la clave {k} en el servidor', { k: s.provider === 'GOOGLE' ? 'GOOGLE_TRANSLATE_API_KEY' : 'ANTHROPIC_API_KEY' })}</Badge>) : null}
            {s && <span className="text-muted">{t('Traducidos: {a} · En cola: {b} · Fallidos: {c} · Sin traducir: {d}', { a: s.done, b: s.pending, c: s.failed, d: s.never })}</span>}
            <Button size="sm" variant="outline" className="ml-auto" onClick={translateAll} loading={busy}><RefreshCw /> {t('Traducir productos existentes')}</Button>
          </div>
          {s?.last_error && <p className="break-words text-xs text-red-600">{t('Último error')}: {s.last_error}</p>}
          <p className="text-xs text-muted">{t('Los cambios de proveedor o modelo se aplican al guardar la configuración.')}</p>
        </div>
      </div>
    </Card>
  );
}
