'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Images, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { Badge } from '@/components/ui/badge';
import { usePublicConfig } from '@/lib/config';
import { t } from '@/lib/i18n';
import { errorMessage, get, post } from '@/lib/api';

export interface ProductAiSettings { enabled: boolean; model: string; dailyLimit: number | '' }

/** Admin → Configuración → General: the AI assistant of the seller product editor. */
export function ProductAiEditor({ value, onChange }: { value?: Partial<ProductAiSettings>; onChange: (v: ProductAiSettings) => void }) {
  const v: ProductAiSettings = { enabled: true, model: 'claude-haiku-5-5', dailyLimit: 30, ...(value ?? {}) };
  const set = (patch: Partial<ProductAiSettings>) => onChange({ ...v, ...patch });
  // What sellers get right now (saved settings + the server key), not the unsaved switch.
  const live = usePublicConfig()?.productAiAssistant;
  return (
    <Card>
      <CardHeader icon={<Sparkles />} title={t('Asistente de IA para productos')}
        subtitle={t('El vendedor sube fotos y la IA completa el nombre, la categoría, las descripciones, los atributos, el peso estimado y el SEO. El vendedor revisa todo antes de publicar; la moderación sigue igual.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
          <span className="flex-1"><b className="block text-sm">{t('Asistente de IA en el editor de productos')}</b><span className="text-xs text-muted">{t('Usa la misma clave de Claude que las traducciones (ANTHROPIC_API_KEY). Sin la clave, el asistente no se muestra.')}</span></span>
          <Switch checked={v.enabled} onCheckedChange={(x) => set({ enabled: x })} />
        </div>
        {live !== undefined && (
          <div className="flex flex-wrap items-center gap-2 text-sm sm:col-span-2">
            {live
              ? <Badge tone="green">{t('Activo para los vendedores')}</Badge>
              : v.enabled
                ? <Badge tone="red">{t('Los vendedores no lo ven: falta la clave ANTHROPIC_API_KEY en el servidor')}</Badge>
                : <Badge tone="gray">{t('Desactivado')}</Badge>}
          </div>
        )}
        <Field label={t('Modelo')} hint={t('Identificador del modelo de Claude. Debe poder leer imágenes.')}>
          <Input value={v.model} onChange={(e) => set({ model: e.target.value.trim() })} />
        </Field>
        <Field label={t('Análisis por tienda al día')} hint={t('Entre {a} y {b}.', { a: 1, b: 500 })}>
          <Input inputMode="numeric" value={String(v.dailyLimit)} onChange={(e) => set({ dailyLimit: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
        </Field>
        <PhotoColors live={!!live} />
      </div>
    </Card>
  );
}

interface PhotoColorsStatus { running: boolean; total: number; done: number; products: number; photos: number; failed: number; finishedAt: string | null }

/**
 * Photos ↔ colors: the AI links each photo to the color it shows, so the store changes the photo when the
 * buyer picks a color. New and edited products are linked automatically; this links the existing ones.
 */
function PhotoColors({ live }: { live: boolean }) {
  const [busy, setBusy] = useState(false);
  const status = useQuery<PhotoColorsStatus>({
    queryKey: ['admin-photo-colors'],
    queryFn: () => get('/admin/product-ai/photo-colors'),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : false),
  });
  const s = status.data;
  const start = async () => {
    setBusy(true);
    try {
      const r = await post<PhotoColorsStatus & { started: boolean; reason?: string }>('/admin/product-ai/photo-colors');
      if (r.started) toast.success(r.total ? t('Analizando {n} productos…', { n: r.total }) : t('No hay productos con fotos sin vincular.'));
      else if (r.reason === 'RUNNING') toast.info(t('El análisis ya está en curso.'));
      else toast.error(t('Activa el asistente y configura la clave ANTHROPIC_API_KEY.'));
      status.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:col-span-2 sm:flex-row sm:items-center" data-photo-colors>
      <Images className="size-5 shrink-0 text-brand-600" />
      <span className="min-w-0 flex-1">
        <b className="block text-sm">{t('Fotos por color')}</b>
        <span className="text-xs text-muted">
          {t('La IA vincula cada foto con su color para que, al elegir un color, la tienda muestre su foto. Se hace sola al guardar un producto o subir fotos, y nunca cambia las fotos que el vendedor ya vinculó.')}
        </span>
        {s?.running && <span className="mt-1 block text-xs font-semibold text-brand-700">{t('Analizando: {a} de {b} productos…', { a: s.done, b: s.total })}</span>}
        {!s?.running && s?.finishedAt && (
          <span className="mt-1 block text-xs font-semibold text-emerald-700">
            {t('Listo: {p} fotos vinculadas en {n} productos.', { p: s.photos, n: s.products })}
            {s.failed ? ' ' + t('{n} no se pudieron analizar.', { n: s.failed }) : ''}
          </span>
        )}
      </span>
      <Button variant="secondary" size="sm" onClick={start} loading={busy} disabled={!live || s?.running} className="shrink-0">
        {t('Vincular productos existentes')}
      </Button>
    </div>
  );
}
