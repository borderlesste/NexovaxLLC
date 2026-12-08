'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Languages, RotateCcw, Save } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Segmented } from '@/components/ui/misc';
import { del, errorMessage, get, put } from '@/lib/api';
import { t } from '@/lib/i18n';

type Locale = 'es' | 'en' | 'fr' | 'ht' | 'pt';
const LOCALES: Locale[] = ['es', 'en', 'fr', 'ht', 'pt'];
const LANGUAGE: Record<Locale, string> = { es: 'Español', en: 'Inglés', fr: 'Francés', ht: 'Criollo haitiano', pt: 'Portugués (Brasil)' };

interface Texts { title: string; shortDescription: string | null; description: string | null; sizeGuide: string | null; metaTitle: string | null; metaDescription: string | null }
interface View {
  enabled: boolean;
  sourceLocale: Locale | null;
  status: 'NONE' | 'PENDING' | 'DONE' | 'FAILED';
  original: Texts;
  translations: Partial<Record<Locale, Texts & { isManual: boolean; outdated: boolean }>>;
}

const empty = { title: '', shortDescription: '', description: '', sizeGuide: '', metaTitle: '', metaDescription: '' };
const toForm = (x?: Partial<Texts> | null) => ({
  title: x?.title ?? '', shortDescription: x?.shortDescription ?? '', description: x?.description ?? '',
  sizeGuide: x?.sizeGuide ?? '', metaTitle: x?.metaTitle ?? '', metaDescription: x?.metaDescription ?? '',
});

/**
 * Product texts in the other marketplace languages. They are translated automatically after each
 * save; the seller can correct any language, and a corrected language is never overwritten.
 */
export function ProductTranslationsCard({ productId }: { productId: string }) {
  const qc = useQueryClient();
  const key = ['seller-product-translations', productId];
  const q = useQuery<View>({
    queryKey: key,
    queryFn: () => get(`/seller/products/${productId}/translations`),
    // While the background translation runs, check again every 15 s.
    refetchInterval: (query) => (query.state.data?.status === 'PENDING' ? 15_000 : false),
  });
  const v = q.data;
  const targets = LOCALES.filter((l) => l !== v?.sourceLocale);
  const [locale, setLocale] = useState<Locale>('en');
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const current = v?.translations[locale];

  useEffect(() => {
    if (v && !targets.includes(locale)) setLocale(targets[0]);
  }, [v?.sourceLocale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setF(toForm(current)), [locale, current?.title, current?.description, current?.isManual]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!f.title.trim()) return toast.error(t('El título es obligatorio.'));
    setBusy(true);
    try {
      qc.setQueryData(key, await put(`/seller/products/${productId}/translations/${locale}`, f));
      toast.success(t('Traducción guardada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    try {
      qc.setQueryData(key, await del(`/seller/products/${productId}/translations/${locale}`));
      toast.success(t('Se volverá a traducir automáticamente.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader icon={<Languages />} title={t('Traducciones')}
        subtitle={t('Tu producto se traduce solo a los otros idiomas del marketplace. Puedes corregir cualquier idioma: tu corrección no se reemplaza.')} />
      {!v ? (
        <p className="p-5 text-sm text-muted">{q.isError ? errorMessage(q.error) : t('Cargando…')}</p>
      ) : (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">{t('Idioma original')}:</span>
            <b>{v.sourceLocale ? t(LANGUAGE[v.sourceLocale]) : t('Se detecta al traducir')}</b>
            {!v.enabled ? <Badge tone="gray">{t('Traducción automática desactivada')}</Badge>
              : v.status === 'PENDING' || v.status === 'NONE' ? <Badge tone="amber">{t('Traduciendo…')}</Badge>
              : v.status === 'FAILED' ? <Badge tone="red">{t('La traducción automática falló; se reintentará al guardar el producto.')}</Badge>
              : <Badge tone="green">{t('Traducido')}</Badge>}
          </div>
          <Segmented value={locale} onChange={setLocale} options={targets.map((l) => ({ value: l, label: t(LANGUAGE[l]) }))} />
          <div className="flex flex-wrap items-center gap-2">
            {current ? (current.isManual ? <Badge tone="violet">{t('Corregida por ti')}</Badge> : <Badge tone="blue">{t('Traducción automática')}</Badge>)
              : <Badge tone="gray">{t('Sin traducción: los compradores ven el texto original')}</Badge>}
            {current?.isManual && current.outdated && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                <AlertTriangle className="size-3.5" /> {t('Cambiaste el texto original después de esta corrección: los compradores ven el original hasta que la revises y la guardes.')}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4">
            <Field label={t('Nombre del producto')} required><Input value={f.title} maxLength={300} placeholder={v.original.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label={t('Descripción corta')}><Input value={f.shortDescription} maxLength={1000} placeholder={v.original.shortDescription ?? ''} onChange={(e) => setF({ ...f, shortDescription: e.target.value })} /></Field>
            <Field label={t('Descripción del producto')}>
              <Textarea rows={6} value={f.description} maxLength={8000} placeholder={v.original.description ?? ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </Field>
            {(v.original.sizeGuide || f.sizeGuide) && (
              <Field label={t('Guía de tallas')}>
                <Textarea rows={3} value={f.sizeGuide} maxLength={6000} placeholder={v.original.sizeGuide ?? ''} onChange={(e) => setF({ ...f, sizeGuide: e.target.value })} />
              </Field>
            )}
            {(v.original.metaTitle || v.original.metaDescription || f.metaTitle || f.metaDescription) && (
              <>
                <Field label={t('Meta título')}><Input value={f.metaTitle} maxLength={300} onChange={(e) => setF({ ...f, metaTitle: e.target.value })} /></Field>
                <Field label={t('Meta descripción')}><Input value={f.metaDescription} maxLength={1000} onChange={(e) => setF({ ...f, metaDescription: e.target.value })} /></Field>
              </>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {current?.isManual && <Button variant="outline" onClick={reset} disabled={busy}><RotateCcw /> {t('Volver a la traducción automática')}</Button>}
            <Button onClick={save} loading={busy}><Save /> {t('Guardar corrección')}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
