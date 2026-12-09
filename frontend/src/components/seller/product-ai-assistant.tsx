'use client';
import { useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Check, CheckCircle2, ImagePlus, ListChecks, Sparkles, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/misc';
import { errorMessage, upload } from '@/lib/api';
import { getLocale, t } from '@/lib/i18n';

/** What POST /seller/products/ai-suggest answers (nothing is saved by it). */
export interface AiSuggestion {
  isProduct: boolean;
  fields: {
    title: string; shortDescription: string; description: string; brandName: string | null; condition: 'NEW' | 'USED' | null;
    parentCategoryId: string | null; categoryId: string | null; metaTitle: string; metaDescription: string; slug: string;
  };
  attributes: Record<string, string[]>;
  colorVariants: string[];
  shipping: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number } | null;
  notes: string[];
  usage: { used: number; limit: number };
}

export const AI_MAX_PHOTOS = 4;
/** Anthropic reads images up to ~1568 px on the long side; larger ones only cost upload time. */
const AI_MAX_SIDE = 1568;

/** A copy of the photo small enough for the analysis (JPEG, ≤1568 px). The original is kept for the gallery. */
async function forAnalysis(file: File): Promise<File> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, AI_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#fff'; // transparent PNGs would turn black in JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
    return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

/** Sends the photos (new product) or only the product id (its saved gallery is used) to the assistant. */
export async function requestAiSuggestion(input: { files?: File[]; productId?: string }): Promise<AiSuggestion> {
  const form = new FormData();
  for (const f of await Promise.all((input.files ?? []).slice(0, AI_MAX_PHOTOS).map(forAnalysis))) form.append('files', f);
  if (input.productId) form.append('productId', input.productId);
  form.append('locale', getLocale());
  return upload<AiSuggestion>('/seller/products/ai-suggest', form);
}

/** "✨ Sugerido" next to a field label while it still holds the AI's text. */
export function AiTag({ show }: { show?: boolean }) {
  if (!show) return null;
  return (
    <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-violet-50 px-1.5 py-0.5 align-middle text-[10px] font-semibold text-violet-700 ring-1 ring-inset ring-violet-200" title={t('Escrito por la IA. Revísalo antes de publicar.')}>
      <Sparkles className="size-3" /> {t('Sugerido')}
    </span>
  );
}

/** A suggestion for a field the seller already filled: never applied unless the seller chooses it. */
export function AiPending({ value, onUse, onIgnore }: { value?: React.ReactNode; onUse: () => void; onIgnore: () => void }) {
  if (value == null || value === '') return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-start gap-2 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-xs">
      <Sparkles className="mt-0.5 size-3.5 shrink-0 text-violet-600" />
      <span className="min-w-0 flex-1 whitespace-pre-line break-words text-ink"><b className="text-violet-800">{t('Sugerencia:')}</b> {value}</span>
      <span className="flex shrink-0 gap-1">
        <Button type="button" size="sm" variant="soft" className="h-7" onClick={onUse}><Check /> {t('Usar')}</Button>
        <Button type="button" size="sm" variant="ghost" className="h-7" onClick={onIgnore}><X /> {t('Ignorar')}</Button>
      </span>
    </div>
  );
}

/**
 * New product: "Empieza con una foto". The seller picks 1–4 photos and the assistant fills the form.
 * The photos stay here and are added to the product's gallery right after the first save.
 */
export function AiStartCard({ photos, onPhotos, onResult, busy, setBusy }: {
  photos: File[]; onPhotos: (f: File[]) => void; onResult: (s: AiSuggestion) => void; busy: boolean; setBusy: (b: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const urls = useMemo(() => photos.map((p) => URL.createObjectURL(p)), [photos]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  const analyze = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      onResult(await requestAiSuggestion({ files }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const pick = (list: FileList | null) => {
    const picked = Array.from(list ?? []).filter((f) => /^image\/(jpeg|png|webp|avif|gif)$/.test(f.type));
    if (!picked.length) return;
    const next = [...photos, ...picked].slice(0, AI_MAX_PHOTOS);
    onPhotos(next);
    if (ref.current) ref.current.value = '';
    analyze(next);
  };

  return (
    <Card className="overflow-hidden border-violet-200 bg-gradient-to-br from-violet-50 via-white to-white">
      <div className={`flex flex-col gap-4 p-5 ${photos.length ? '' : 'sm:flex-row sm:items-center'}`}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy) pick(e.dataTransfer.files); }}>
        <div className="flex-1">
          <h3 className="flex items-center gap-2 text-base font-bold"><Sparkles className="size-5 text-violet-600" /> {t('Empieza con una foto')}</h3>
          <p className="mt-1 text-sm text-muted">{t('Sube de 1 a {n} fotos de tu producto y la IA completará el nombre, la categoría, las descripciones, los atributos, el peso estimado y el SEO. Tú revisas y ajustas antes de publicar.', { n: AI_MAX_PHOTOS })}</p>
          {photos.length > 0 && <p className="mt-1 text-xs text-muted">{t('Estas fotos se agregarán a las imágenes del producto al guardar.')}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {urls.map((u, i) => (
            <span key={u} className="relative">
              <img src={u} alt="" className="size-14 rounded-lg border border-line object-cover" />
              {!busy && (
                <button type="button" aria-label={t('Quitar')} onClick={() => onPhotos(photos.filter((_, k) => k !== i))}
                  className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-white text-muted shadow ring-1 ring-line hover:text-red-600"><X className="size-3" /></button>
              )}
            </span>
          ))}
          <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple hidden onChange={(e) => pick(e.target.files)} />
          {photos.length < AI_MAX_PHOTOS && (
            <Button type="button" onClick={() => ref.current?.click()} disabled={busy} className="bg-violet-600 hover:bg-violet-700">
              <ImagePlus /> {photos.length ? t('Agregar foto') : t('Subir fotos')}
            </Button>
          )}
          {photos.length > 0 && (
            <Button type="button" variant="secondary" onClick={() => analyze(photos)} loading={busy}><Sparkles /> {t('Analizar de nuevo')}</Button>
          )}
        </div>
      </div>
      {busy && <AiWorking />}
    </Card>
  );
}

/** Saved product: analyze its gallery again. Fills empty fields; the rest become suggestions. */
export function AiSuggestCard({ productId, hasPhotos, onResult, busy, setBusy }: {
  productId: string; hasPhotos: boolean; onResult: (s: AiSuggestion) => void; busy: boolean; setBusy: (b: boolean) => void;
}) {
  const run = async () => {
    setBusy(true);
    try {
      onResult(await requestAiSuggestion({ productId }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="overflow-hidden border-violet-200 bg-gradient-to-br from-violet-50 via-white to-white">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
        <p className="flex-1 text-sm">
          <b className="flex items-center gap-2"><Sparkles className="size-4 text-violet-600" /> {t('Asistente de IA')}</b>
          <span className="text-muted">{hasPhotos ? t('Analiza las fotos del producto y sugiere textos, categoría, atributos, peso y SEO. Lo que ya escribiste no se cambia sin tu permiso.') : t('Sube al menos una foto del producto para usar el asistente.')}</span>
        </p>
        <Button type="button" onClick={run} loading={busy} disabled={!hasPhotos} className="bg-violet-600 hover:bg-violet-700"><Sparkles /> {t('Sugerir con IA')}</Button>
      </div>
      {busy && <AiWorking />}
    </Card>
  );
}

function AiWorking() {
  return (
    <div className="flex items-center gap-2 border-t border-violet-100 bg-violet-50/70 px-5 py-3 text-sm font-semibold text-violet-800" role="status" aria-live="polite">
      <Sparkles className="size-4 animate-pulse" /> {t('Analizando tu producto…')} <span className="font-normal text-violet-700/80">{t('Suele tardar entre 10 y 30 segundos.')}</span>
    </div>
  );
}

function toastError(e: unknown) {
  toast.error(errorMessage(e));
}

export interface AiReview {
  filled: string[];
  pending: number;
  missing: string[];
  verify: string[];
  notes: string[];
  usage: { used: number; limit: number };
}

/** Shown when the assistant finishes: what it filled, what the seller must still do or check before publishing. */
export function AiReviewDialog({ review, onClose }: { review: AiReview | null; onClose: () => void }) {
  return (
    <Dialog open={!!review} onOpenChange={(o) => !o && onClose()} size="md"
      title={<span className="flex items-center gap-2"><Sparkles className="size-5 text-violet-600" /> {t('Revisa tu producto antes de publicarlo')}</span>}
      description={t('La IA preparó un borrador a partir de tus fotos. Puede equivocarse: confirma cada dato y haz los cambios necesarios antes de publicar.')}
      footer={<Button onClick={onClose}><ListChecks /> {t('Revisar y completar')}</Button>}>
      {review && (
        <div className="space-y-4 text-sm">
          {review.filled.length > 0 && (
            <section>
              <h4 className="mb-1.5 flex items-center gap-1.5 font-semibold text-emerald-700"><CheckCircle2 className="size-4" /> {t('Completado por la IA')}</h4>
              <p className="text-muted">{review.filled.join(' · ')}</p>
              <p className="mt-1 text-xs text-muted">{t('Los campos marcados con «Sugerido» los escribió la IA. La marca desaparece cuando los editas.')}</p>
            </section>
          )}
          {review.pending > 0 && (
            <section className="rounded-lg bg-violet-50 px-3 py-2 text-violet-900">
              {t('{n} campos ya tenían información y no se cambiaron. Debajo de cada uno verás la sugerencia con «Usar» o «Ignorar».', { n: review.pending })}
            </section>
          )}
          {review.missing.length > 0 && (
            <section>
              <h4 className="mb-1.5 flex items-center gap-1.5 font-semibold text-red-700"><AlertTriangle className="size-4" /> {t('Te falta completar')}</h4>
              <ul className="list-disc space-y-0.5 pl-5">{review.missing.map((m) => <li key={m}>{m}</li>)}</ul>
            </section>
          )}
          {(review.verify.length > 0 || review.notes.length > 0) && (
            <section>
              <h4 className="mb-1.5 flex items-center gap-1.5 font-semibold text-amber-700"><AlertTriangle className="size-4" /> {t('Verifica')}</h4>
              <ul className="list-disc space-y-0.5 pl-5">{[...review.verify, ...review.notes].map((m) => <li key={m}>{m}</li>)}</ul>
            </section>
          )}
          {review.usage.limit > 0 && (
            <p className="text-xs text-muted">{t('Análisis con IA usados hoy: {a} de {b}.', { a: review.usage.used, b: review.usage.limit })}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
