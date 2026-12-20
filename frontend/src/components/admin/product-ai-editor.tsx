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

type Num = number | '';
export interface ProductAiSettings {
  enabled: boolean; model: string; dailyLimit: Num;
  photoColorsEnabled: boolean; photoStoreDaily: Num; photoGlobalDaily: Num; photoBatchMax: Num;
  photoMaxAttempts: Num; photoConcurrency: Num; photoDebounceSeconds: Num;
  photoNoticeEnabled: boolean; photoNoticeGraceHours: Num;
}
const DEFAULTS: ProductAiSettings = {
  enabled: true, model: 'claude-haiku-5-5', dailyLimit: 30,
  photoColorsEnabled: true, photoStoreDaily: 20, photoGlobalDaily: 300, photoBatchMax: 200,
  photoMaxAttempts: 3, photoConcurrency: 2, photoDebounceSeconds: 20,
  photoNoticeEnabled: true, photoNoticeGraceHours: 2,
};
const num = (s: string): Num => Number(s.replace(/[^\d]/g, '')) || '';

/** Admin → Configuración → General: the AI assistant of the seller product editor. */
export function ProductAiEditor({ value, onChange }: { value?: Partial<ProductAiSettings>; onChange: (v: ProductAiSettings) => void }) {
  const v: ProductAiSettings = { ...DEFAULTS, ...(value ?? {}) };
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
        <PhotoColors live={!!live && v.photoColorsEnabled} v={v} set={set} />
      </div>
    </Card>
  );
}

interface PhotoColorsStatus {
  running: boolean; status: 'RUNNING' | 'DONE' | 'STOPPED' | 'INTERRUPTED' | null; stopReason: string | null;
  total: number; done: number; analyzed: number; products: number; photos: number;
  noMatch: number; skipped: number; failed: number; stale: number; finishedAt: string | null;
}

/** Why a batch stopped before the end, for the admin. */
function stopText(reason: string | null): string {
  switch (reason) {
    case 'BATCH_LIMIT': return t('Se detuvo al llegar al límite de análisis por lote. Vuelve a iniciarlo para seguir.');
    case 'GLOBAL_BUDGET': return t('Se detuvo: se agotaron los análisis de fotos de hoy en el marketplace.');
    case 'PROVIDER_ERROR': return t('Se detuvo: Claude falló varias veces seguidas. Revisa la clave y el modelo.');
    case 'DISABLED': return t('Se detuvo porque se desactivó el asistente o «Fotos por color».');
    case 'NOT_CONFIGURED': return t('Se detuvo: falta la clave ANTHROPIC_API_KEY en el servidor.');
    case 'RESTART': return t('Se interrumpió por un reinicio del servidor. Vuelve a iniciarlo: lo ya analizado no se repite.');
    default: return t('Se detuvo por un error. Vuelve a iniciarlo: lo ya analizado no se repite.');
  }
}

/**
 * Photos ↔ colors: the AI links each photo to the color it shows, so the store changes the photo when the
 * buyer picks a color. New and edited products are linked automatically; this links the existing ones.
 */
function PhotoColors({ live, v, set }: { live: boolean; v: ProductAiSettings; set: (p: Partial<ProductAiSettings>) => void }) {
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
      else toast.error(t('Activa el asistente y «Fotos por color», y configura la clave ANTHROPIC_API_KEY.'));
      status.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const finished = !s?.running && s?.finishedAt;
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4 sm:col-span-2" data-photo-colors>
      <div className="flex items-start gap-3">
        <Images className="size-5 shrink-0 text-brand-600" />
        <span className="min-w-0 flex-1">
          <b className="block text-sm">{t('Fotos por color')}</b>
          <span className="text-xs text-muted">
            {t('La IA vincula cada foto con su color para que, al elegir un color, la tienda muestre su foto. Se hace sola al guardar un producto o subir fotos, y nunca cambia las fotos que el vendedor ya vinculó.')}
          </span>
        </span>
        <Switch checked={v.photoColorsEnabled} onCheckedChange={(x) => set({ photoColorsEnabled: x })} />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label={t('Análisis de fotos por tienda al día')} hint={t('Aparte de los análisis del vendedor. Entre {a} y {b}.', { a: 1, b: 500 })}>
          <Input inputMode="numeric" value={String(v.photoStoreDaily)} onChange={(e) => set({ photoStoreDaily: num(e.target.value) })} />
        </Field>
        <Field label={t('Análisis de fotos al día en todo el marketplace')} hint={t('Tope del gasto diario de esta función. Entre {a} y {b}.', { a: 1, b: 20000 })}>
          <Input inputMode="numeric" value={String(v.photoGlobalDaily)} onChange={(e) => set({ photoGlobalDaily: num(e.target.value) })} />
        </Field>
        <Field label={t('Análisis por lote')} hint={t('Máximo de un clic en «Vincular productos existentes». Entre {a} y {b}.', { a: 1, b: 5000 })}>
          <Input inputMode="numeric" value={String(v.photoBatchMax)} onChange={(e) => set({ photoBatchMax: num(e.target.value) })} />
        </Field>
        <Field label={t('Intentos por producto')} hint={t('Si el análisis falla con las mismas fotos y colores. Entre {a} y {b}.', { a: 1, b: 10 })}>
          <Input inputMode="numeric" value={String(v.photoMaxAttempts)} onChange={(e) => set({ photoMaxAttempts: num(e.target.value) })} />
        </Field>
        <Field label={t('Análisis simultáneos')} hint={t('Por servidor. Entre {a} y {b}.', { a: 1, b: 5 })}>
          <Input inputMode="numeric" value={String(v.photoConcurrency)} onChange={(e) => set({ photoConcurrency: num(e.target.value) })} />
        </Field>
        <Field label={t('Segundos de espera tras guardar')} hint={t('Un solo análisis para varios cambios seguidos. Entre {a} y {b}.', { a: 5, b: 600 })}>
          <Input inputMode="numeric" value={String(v.photoDebounceSeconds)} onChange={(e) => set({ photoDebounceSeconds: num(e.target.value) })} />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 border-t border-line pt-4 sm:grid-cols-3" data-photo-notice>
        <div className="flex items-start gap-3 sm:col-span-2">
          <span className="min-w-0 flex-1">
            <b className="block text-sm">{t('Avisar a la tienda de fotos sin color')}</b>
            <span className="text-xs text-muted">{t('Una vez al día, la tienda recibe en la campana y por correo los productos publicados en varios colores con fotos sin color asignado. Al pasar esas fotos, la ficha no sabe qué color muestran y mantiene el último color elegido. Funciona con o sin la IA.')}</span>
          </span>
          <Switch checked={v.photoNoticeEnabled} onCheckedChange={(x) => set({ photoNoticeEnabled: x })} />
        </div>
        <Field label={t('Horas de espera antes de avisar')} hint={t('Tiempo para que la IA o el vendedor asignen los colores tras cambiar las fotos. Entre {a} y {b}.', { a: 0, b: 168 })}>
          <Input inputMode="numeric" value={String(v.photoNoticeGraceHours)} onChange={(e) => set({ photoNoticeGraceHours: e.target.value.trim() === '0' ? 0 : num(e.target.value) })} />
        </Field>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <span className="min-w-0 flex-1 text-xs">
          {s?.running && <span className="block font-semibold text-brand-700">{t('Analizando: {a} de {b} productos…', { a: s.done, b: s.total })}</span>}
          {finished && (
            <>
              <span className={`block font-semibold ${s.status === 'DONE' ? 'text-emerald-700' : 'text-amber-700'}`}>
                {s.status === 'DONE' ? t('Listo: {p} fotos vinculadas en {n} productos.', { p: s.photos, n: s.products }) : stopText(s.stopReason)}
              </span>
              <span className="block text-muted">
                {t('Revisados {d} de {t}: {a} analizados, {m} sin coincidencias, {o} omitidos, {f} con error, {c} cambiaron durante el análisis.', {
                  d: s.done, t: s.total, a: s.analyzed, m: s.noMatch, o: s.skipped, f: s.failed, c: s.stale,
                })}
                {s.status !== 'DONE' && s.photos ? ' ' + t('{p} fotos vinculadas en {n} productos.', { p: s.photos, n: s.products }) : ''}
              </span>
            </>
          )}
        </span>
        <Button variant="secondary" size="sm" onClick={start} loading={busy} disabled={!live || s?.running} className="shrink-0">
          {t('Vincular productos existentes')}
        </Button>
      </div>
    </div>
  );
}
