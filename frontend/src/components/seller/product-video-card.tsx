'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Film, Trash2, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage } from '@/lib/api';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { checkVideo, uploadProductVideo, useProductVideoLimits, VIDEO_ACCEPT, videoDuration, type ProductVideo } from '@/lib/product-video';

/**
 * «Video del producto»: one video per product (limits in Admin → Configuración → General → Catálogo).
 * Saved product: the video uploads right away, with progress. New product: the chosen file waits in
 * `pending` and the editor uploads it after the first save (like the photos).
 */
export function ProductVideoCard({ productId, video, pending, onPending }: {
  productId?: string;
  video: ProductVideo | null;
  pending: File | null;
  onPending: (file: File | null) => void;
}) {
  const limits = useProductVideoLimits();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [removing, setRemoving] = useState(false);
  const pendingUrl = useMemo(() => (pending ? URL.createObjectURL(pending) : null), [pending]);
  useEffect(() => () => { if (pendingUrl) URL.revokeObjectURL(pendingUrl); }, [pendingUrl]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Turned off by the marketplace: a video already saved stays visible so the seller can still remove it.
  if (!limits || (!limits.enabled && !video)) return null;
  const busy = progress != null;

  const choose = async (files: FileList | null) => {
    const file = files?.[0];
    if (inputRef.current) inputRef.current.value = '';
    if (!file) return;
    const problem = await checkVideo(file, limits);
    if (problem) return toast.error(problem);
    if (!productId) {
      onPending(file);
      return;
    }
    const ac = new AbortController();
    abortRef.current = ac;
    setProgress(0);
    try {
      const v = await uploadProductVideo(productId, file, limits, setProgress, ac.signal);
      qc.setQueryData(['seller-product', productId], (cur: any) => (cur ? { ...cur, video: v } : cur));
      qc.invalidateQueries({ queryKey: ['seller-product', productId] });
      toast.success(t('Video subido.'));
    } catch (e) {
      if (!ac.signal.aborted) toast.error(errorMessage(e));
    } finally {
      abortRef.current = null;
      setProgress(null);
    }
  };

  const remove = async () => {
    if (!productId) return onPending(null);
    setRemoving(true);
    try {
      await del(`/seller/products/${productId}/video`);
      qc.setQueryData(['seller-product', productId], (cur: any) => (cur ? { ...cur, video: null } : cur));
      qc.invalidateQueries({ queryKey: ['seller-product', productId] });
      toast.success(t('Video eliminado.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRemoving(false);
    }
  };

  const src = video?.url ?? pendingUrl;
  return (
    <Card data-product-video>
      <CardHeader icon={<Film />} title={t('Video del producto')}
        subtitle={t('Opcional. Un video de hasta {s} segundos y {mb} MB (MP4, WebM o MOV). Aparece al final de la galería.', { s: limits.maxSeconds, mb: limits.maxMb })} />
      <div className="space-y-3 p-5">
        <input ref={inputRef} type="file" accept={VIDEO_ACCEPT} hidden onChange={(e) => choose(e.target.files)} />
        {src ? (
          <div className="overflow-hidden rounded-xl border border-line bg-black">
            <video key={src} src={src} poster={video?.posterUrl ?? undefined} controls playsInline preload="metadata" className="aspect-video w-full object-contain" />
          </div>
        ) : (
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy || !limits.enabled}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files); }}
            className="flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-brand-300 bg-brand-50/40 p-6 text-center text-sm hover:bg-brand-50 disabled:opacity-60">
            <UploadCloud className="size-8 text-brand-600" />
            <b className="mt-2">{busy ? t('Subiendo video…') : t('Sube un video')}</b>
            <span className="text-xs text-muted">{t('Muestra el producto en uso, sus detalles o cómo se arma.')}</span>
          </button>
        )}
        {busy && (
          <div className="space-y-1" role="status" aria-live="polite">
            <div className="h-2 overflow-hidden rounded-full bg-surface">
              <div className="h-full bg-brand-600 transition-all" style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
            </div>
            <div className="flex items-center justify-between text-xs text-muted">
              <span>{t('Subiendo video… {p}%', { p: Math.round((progress ?? 0) * 100) })}</span>
              <button type="button" onClick={() => abortRef.current?.abort()} className="inline-flex items-center gap-1 text-red-600"><X className="size-3" />{t('Cancelar')}</button>
            </div>
          </div>
        )}
        {src && !busy && (
          <div className="flex flex-wrap items-center gap-2">
            {video && <span className="text-xs text-muted">{t('Duración: {d}', { d: videoDuration(video.durationSeconds) })}</span>}
            {!productId && pending && <span className="text-xs text-muted">{t('Se subirá al guardar el producto.')}</span>}
            <span className="flex-1" />
            {limits.enabled && (
              <Button variant="ghost" size="sm" onClick={() => inputRef.current?.click()} disabled={removing}>{t('Cambiar video')}</Button>
            )}
            <Button variant="ghost" size="sm" onClick={remove} disabled={removing}><Trash2 className="size-4 text-red-600" />{t('Quitar')}</Button>
          </div>
        )}
      </div>
    </Card>
  );
}
