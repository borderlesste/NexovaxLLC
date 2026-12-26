'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Check, Eye, FileText, Globe, ImageIcon, Info, Layers, Link2, Plus, Save, SlidersHorizontal, Star, Tag, Trash2, Truck, UploadCloud, Wand2, X,
} from 'lucide-react';
import { useStoreLocations } from '@/components/seller/locations-card';
import { toast } from 'sonner';
import { del, errorMessage, get, post, put, upload } from '@/lib/api';
import { cn, money, currencySymbol } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { getLocale, t } from '@/lib/i18n';
import { taxClassLabel, taxClassOptions } from '@/lib/tax-class';
import { productMetadataLabels } from '@/lib/product-metadata';
import { SellerProductPreorders } from '@/components/seller/product-preorders';
import { MediaVariantSelect, photosWithoutColor } from '@/components/seller/media-variant-select';
import { ProductCard, useCardImageFit } from '@/components/shop/product-card';
import { compressImage, fileImageSize, isLowRes, isOffRatio, ratioLabel, useImageCompression, useImageGuide } from '@/lib/image-guide';
import { ShippingDimensions } from '@/components/seller/shipping-dimensions';
import { ProductTranslationsCard } from '@/components/seller/product-translations-card';
import { ProductVideoCard } from '@/components/seller/product-video-card';
import { uploadProductVideo, useProductVideoLimits } from '@/lib/product-video';
import { DestinationsCard, type DestinationDraft } from '@/components/seller/destinations-card';
import { emptyFreeShipping, FreeShippingCard, freeShippingBody, freeShippingError, type FreeShippingDraft } from '@/components/seller/free-shipping-card';
import { EDITOR_SPOT, ListingGuide, PriceGuide, useArriveAtPrice, useEditorGoal } from '@/components/seller/product-editor-guide';
import { HubSizeCard } from '@/components/seller/hub-size-card';
import { isColorOption, presetsFor, quickOptions, sameOption, sameWord, swatchFor } from '@/lib/variant-words';
import { AiPending, AiReviewDialog, AiStartCard, AiSuggestCard, AiTag, type AiReview, type AiSuggestion } from '@/components/seller/product-ai-assistant';

interface Opt { name: string; values: { label: string; swatch?: string | null }[] }
interface Var { id?: string; key: string; optionValues: Record<string, string>; sku: string; price: string; compareAtPrice: string; stock: string; /** By address, in stores with several; `stock` is then their sum. */ stocks?: Record<string, string>; active: boolean }
interface Place { id: string; label: string; main: boolean; city: string }
/** Before any address was edited, the stock typed for the variant is the main address's. */
const stockAt = (v: Var, l: Place) => (v.stocks ? v.stocks[l.id] ?? '0' : l.main ? v.stock : '0');

const isColor = isColorOption;

function combos(options: Opt[]): Record<string, string>[] {
  const valid = options.filter((o) => o.name.trim() && o.values.length);
  if (!valid.length) return [{}];
  return valid.reduce<Record<string, string>[]>((acc, o) => acc.flatMap((a) => o.values.map((v) => ({ ...a, [o.name]: v.label }))), [{}]);
}
const keyOf = (ov: Record<string, string>) => Object.entries(ov).sort().map(([k, v]) => `${k}=${v}`).join('|') || 'default';
type Ship = { weightKg: string; lengthCm: string; widthCm: string; heightCm: string };
type AiText = 'title' | 'shortDescription' | 'description' | 'brandName' | 'condition' | 'metaTitle' | 'metaDescription' | 'slug';
/** AI suggestions for fields the seller had already filled: shown under each field with Usar / Ignorar. */
type AiPendingState = Partial<Record<AiText, string>> & { category?: { parentCategoryId: string; categoryId: string; label: string; attributes: Record<string, string[]> }; ship?: Ship };

/** Two columns of the same width, so the cards of the two bands line up. */
const PAIR = 'grid grid-cols-1 items-start gap-5 xl:grid-cols-2';

export function ProductEditor({ productId }: { productId?: string }) {
  const router = useRouter();
  const labels = productMetadataLabels(getLocale());
  const qc = useQueryClient();
  const existing = useQuery({ queryKey: ['seller-product', productId], queryFn: () => get(`/seller/products/${productId}`), enabled: !!productId });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => get('/categories'), staleTime: 300_000 });
  const publicConfig = useQuery({ queryKey: ['public-config'], queryFn: () => get<any>('/config/public'), staleTime: 60_000 }).data;
  const moderation = publicConfig?.productModeration === true;
  const aiEnabled = publicConfig?.productAiAssistant === true;
  const [loaded, setLoaded] = useState(!productId);
  const [dest, setDest] = useState<DestinationDraft>({ mode: 'ALL', countries: [] });
  const [freeShipping, setFreeShipping] = useState<FreeShippingDraft>(emptyFreeShipping);
  const [f, setF] = useState({ title: '', parentCategoryId: '', categoryId: '', taxClass: '', condition: 'NEW', sizeGuide: '', brandName: '', shortDescription: '', description: '', slug: '', metaTitle: '', metaDescription: '' });
  const [options, setOptions] = useState<Opt[]>([]);
  const [variants, setVariants] = useState<Var[]>([{ key: 'default', optionValues: {}, sku: '', price: '', compareAtPrice: '', stock: '0', active: true }]);
  const [ship, setShip] = useState<Ship>({ weightKg: '', lengthCm: '', widthCm: '', heightCm: '' });
  const [attrs, setAttrs] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState<null | 'draft' | 'submit'>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const product = existing.data;
  // Arriving from Estadísticas → Sugerencias: what the seller came to do.
  const guideFor = useEditorGoal();
  const goal = product ? guideFor.goal : null;
  useArriveAtPrice(loaded && goal === 'precio');

  // New product: photos chosen before the first save. They are shown in "Medios del producto", the AI
  // analyzes them, and they are uploaded right after the product is created (the first one is the main photo).
  const [newPhotos, setNewPhotos] = useState<File[]>([]);
  // New product: the video chosen before the first save, uploaded right after the photos.
  const [newVideo, setNewVideo] = useState<File | null>(null);
  const videoLimits = useProductVideoLimits();
  const newPhotoUrls = useMemo(() => newPhotos.map((file) => URL.createObjectURL(file)), [newPhotos]);
  useEffect(() => () => newPhotoUrls.forEach((u) => URL.revokeObjectURL(u)), [newPhotoUrls]);
  /** Adds photos to the new product (at most 8) and returns the resulting list. */
  const addNewPhotos = (files: File[]) => {
    const images = files.filter((file) => /^image\/(jpeg|png|webp|avif|gif)$/.test(file.type));
    const next = [...newPhotos, ...images].slice(0, 8);
    if (newPhotos.length + images.length > 8) toast.info(t('Puedes agregar hasta 8 imágenes.'));
    setNewPhotos(next);
    return next;
  };
  // AI assistant: fields still holding the AI's text ("Sugerido"), suggestions for fields the seller
  // had filled, and the review shown when it finishes.
  const [aiBusy, setAiBusy] = useState(false);
  const [aiFilled, setAiFilled] = useState<Set<string>>(new Set());
  const [aiPending, setAiPending] = useState<AiPendingState>({});
  const [aiReview, setAiReview] = useState<AiReview | null>(null);
  const isAi = (k: string) => aiFilled.has(k);
  const dropAi = (...keys: string[]) => setAiFilled((cur) => (keys.some((k) => cur.has(k)) ? new Set([...cur].filter((k) => !keys.includes(k))) : cur));
  /** The seller's own edit of form fields: the "Sugerido" mark goes away. */
  const edit = (patch: Partial<typeof f>) => {
    setF((cur) => ({ ...cur, ...patch }));
    dropAi(...Object.keys(patch).map((k) => (k === 'parentCategoryId' || k === 'categoryId' ? 'category' : k)));
  };

  // hydrate
  useEffect(() => {
    if (!product || !cats.data || loaded) return;
    const parent = cats.data.find((c: any) => c.id === product.categoryId || c.children.some((k: any) => k.id === product.categoryId));
    setF({
      title: product.title, parentCategoryId: parent?.id ?? '', categoryId: product.categoryId, taxClass: product.taxClass ?? '', condition: product.condition ?? '', sizeGuide: product.sizeGuide ?? '', brandName: product.brandName ?? '', shortDescription: product.shortDescription ?? '',
      description: product.description ?? '', slug: product.seo.slug ?? '', metaTitle: product.seo.metaTitle ?? '', metaDescription: product.seo.metaDescription ?? '',
    });
    setOptions(product.options.map((o: any) => ({ name: o.name, values: o.values.map((v: any) => ({ label: v.label, swatch: v.swatch })) })));
    setVariants(product.variants.map((v: any) => ({
      id: v.id, key: keyOf(v.optionValues), optionValues: v.optionValues, sku: v.sku, price: v.price ? String(Number(v.price)) : '', compareAtPrice: v.compareAtPrice ? String(Number(v.compareAtPrice)) : '', stock: String(v.stock), stocks: v.stocks ? Object.fromEntries(v.stocks.map((x: any) => [x.locationId, String(x.stock)])) : undefined, active: true,
    })));
    const v0 = product.variants[0];
    if (v0) setShip({ weightKg: v0.weightKg ? String(Number(v0.weightKg)) : '', lengthCm: v0.lengthCm ? String(Number(v0.lengthCm)) : '', widthCm: v0.widthCm ? String(Number(v0.widthCm)) : '', heightCm: v0.heightCm ? String(Number(v0.heightCm)) : '' });
    const values: Record<string, string[]> = {};
    for (const a of product.attributes) (values[a.definition_id] ??= []).push(a.value);
    setAttrs(values);
    setLoaded(true);
  }, [product, cats.data, loaded]);

  const parent = cats.data?.find((c: any) => c.id === f.parentCategoryId);
  const effectiveCategory = f.categoryId || f.parentCategoryId;
  const categoryTaxClass = (parent?.children.find((c: any) => c.id === f.categoryId) ?? parent)?.taxClass;
  const attrDefs = useQuery({ queryKey: ['attr-defs', effectiveCategory], queryFn: () => get(`/seller/categories/${effectiveCategory}/attributes`), enabled: !!effectiveCategory });
  const templates = useQuery({ queryKey: ['variant-templates', effectiveCategory], queryFn: () => get(`/seller/categories/${effectiveCategory}/variant-templates`), enabled: !!effectiveCategory });

  // regenerate variant rows from options, preserving data
  // New rows start without SKU: the server generates one on save, unique in the store.
  const regenerate = (opts: Opt[]) => {
    const all = combos(opts);
    setVariants((prev) => {
      const byKey = new Map(prev.map((v) => [v.key, v]));
      const first = prev[0];
      return all.map((ov) => {
        const k = keyOf(ov);
        return byKey.get(k) ?? { key: k, optionValues: ov, sku: '', price: first?.price ?? '', compareAtPrice: first?.compareAtPrice ?? '', stock: '0', active: true };
      });
    });
  };
  const setOpts = (o: Opt[]) => {
    setOptions(o);
    regenerate(o);
    dropAi('colors');
  };
  const [newValue, setNewValue] = useState<Record<number, string>>({});

  const newPlaces = useStoreLocations(!productId).data?.locations;
  const places: Place[] = (productId ? product?.locations : newPlaces) ?? [];
  const byPlace = places.length > 1;
  const setStockAt = (i: number, l: Place, value: string) => setVariants(variants.map((x, k) => {
    if (k !== i) return x;
    const stocks = Object.fromEntries(places.map((p) => [p.id, p.id === l.id ? value : stockAt(x, p)]));
    return { ...x, stocks, stock: String(Object.values(stocks).reduce((a, n) => a + Number(n || 0), 0)) };
  }));

  const payload = (action: 'SAVE_DRAFT' | 'SUBMIT') => ({
    title: f.title,
    categoryId: effectiveCategory,
    taxClass: f.taxClass || null,
    condition: f.condition || null,
    sizeGuide: f.sizeGuide.trim() || null,
    brandName: f.brandName || null,
    shortDescription: f.shortDescription || null,
    description: f.description,
    options: options.filter((o) => o.name.trim() && o.values.length),
    variants: variants.filter((v) => v.active).map((v) => ({
      id: v.id, sku: v.sku.trim() || undefined, optionValues: v.optionValues, price: Number(v.price), compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null, stock: Number(v.stock || 0),
      stocks: byPlace ? places.map((l) => ({ locationId: l.id, stock: Number(stockAt(v, l) || 0) })) : undefined,
      weightKg: ship.weightKg ? Number(ship.weightKg) : null, lengthCm: ship.lengthCm ? Number(ship.lengthCm) : null, widthCm: ship.widthCm ? Number(ship.widthCm) : null, heightCm: ship.heightCm ? Number(ship.heightCm) : null,
    })),
    attributes: Object.entries(attrs)
      .filter(([id]) => !attrDefs.data || attrDefs.data.some((d: AttrDef) => d.id === id))
      .flatMap(([definitionId, values]) => values.filter((v) => v?.trim()).map((value) => ({ definitionId, value }))),
    seo: { slug: f.slug || undefined, metaTitle: f.metaTitle || undefined, metaDescription: f.metaDescription || undefined },
    action,
  });

  const save = async (action: 'SAVE_DRAFT' | 'SUBMIT') => {
    if (!f.title.trim() || !effectiveCategory || f.description.trim().length < 10) return toast.error(t('Completa nombre, categoría y una descripción (mínimo 10 caracteres).'));
    if (variants.some((v) => v.active && !(Number(v.price) > 0))) return toast.error(t('Cada variante necesita un precio mayor que cero.'));
    if (![ship.weightKg, ship.lengthCm, ship.widthCm, ship.heightCm].every((x) => Number(x) > 0)) return toast.error(t('Indica el peso y las dimensiones del paquete (sección Envío y dimensiones).'));
    if (!productId && dest.mode !== 'ALL' && !dest.countries.length) return toast.error(t('Elige al menos un país en Destinos de este producto.'));
    const freeShippingProblem = productId ? null : freeShippingError(freeShipping);
    if (freeShippingProblem) return toast.error(freeShippingProblem);
    setSaving(action === 'SUBMIT' ? 'submit' : 'draft');
    try {
      let r = productId ? await put(`/seller/products/${productId}`, payload(action)) : await post('/seller/products', payload(action));
      if (!productId && newPhotos.length) {
        // The photos the AI analyzed become the product's images now that the product exists.
        try {
          const ready = compression ? await Promise.all(newPhotos.map((file) => compressImage(file, compression))) : newPhotos;
          const form = new FormData();
          ready.forEach((file) => form.append('files', file));
          r = await upload(`/seller/products/${r.id}/media`, form);
        } catch (e) {
          toast.error(t('El producto se guardó, pero las fotos no se pudieron subir: {e}', { e: errorMessage(e) }));
        }
      }
      if (!productId && newVideo && videoLimits) {
        // The product exists now; if the video fails, the seller can upload it again from the edit page.
        const id = toast.loading(t('Subiendo video… {p}%', { p: 0 }));
        try {
          const video = await uploadProductVideo(r.id, newVideo, videoLimits, (p) => toast.loading(t('Subiendo video… {p}%', { p: Math.round(p * 100) }), { id }));
          r = { ...r, video };
          toast.dismiss(id);
        } catch (e) {
          toast.error(t('El producto se guardó, pero el video no se pudo subir: {e}', { e: errorMessage(e) }), { id });
        }
      }
      if (!productId && dest.mode !== 'ALL') {
        // The product exists now: store where it ships. If this fails the product stays saved and
        // the seller can retry from the edit page, where the same card is shown.
        await put(`/seller/products/${r.id}/destinations`, dest).catch((e) => toast.error(errorMessage(e)));
        qc.invalidateQueries({ queryKey: ['availability'] });
      }
      if (!productId && freeShipping.enabled) {
        // Same as destinations: the product stays saved and the seller can retry from the edit page.
        await put(`/seller/products/${r.id}/free-shipping`, freeShippingBody(freeShipping)).catch((e) => toast.error(errorMessage(e)));
        qc.invalidateQueries({ queryKey: ['availability'] });
      }
      qc.invalidateQueries({ queryKey: ['seller-products'] });
      qc.invalidateQueries({ queryKey: ['seller-product-translations', r.id] });
      qc.setQueryData(['seller-product', r.id], r);
      toast.success(action === 'SUBMIT' || (r.status === 'PENDING_REVIEW' && product?.status !== 'PENDING_REVIEW') ? (r.status === 'ACTIVE' ? t('Producto publicado.') : t('Producto enviado a revisión.')) : t('Borrador guardado.'));
      if (!productId) router.replace(`/vendedor/productos/${r.id}/editar`);
      else {
        // Show the SKUs the server generated for the rows left empty.
        setVariants((prev) => prev.map((v) => {
          const saved = r.variants?.find((x: any) => keyOf(x.optionValues) === v.key);
          return saved ? { ...v, id: saved.id, sku: saved.sku } : v;
        }));
        existing.refetch();
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(null);
    }
  };

  const catLabel = (parentId: string, childId: string) => {
    const p = cats.data?.find((c: any) => c.id === parentId);
    const k = p?.children.find((c: any) => c.id === childId);
    return [p?.name, k?.name].filter(Boolean).join(' › ');
  };
  const applyAttrs = (suggested: Record<string, string[]>) => {
    const ids = Object.keys(suggested).filter((id) => suggested[id]?.length && !attrs[id]?.some((v) => v?.trim()));
    if (!ids.length) return 0;
    setAttrs((cur) => ({ ...cur, ...Object.fromEntries(ids.map((id) => [id, suggested[id]])) }));
    setAiFilled((cur) => new Set([...cur, ...ids.map((id) => `attr:${id}`)]));
    return ids.length;
  };

  /**
   * Puts the assistant's answer into the form. Empty fields are filled (and marked "Sugerido");
   * a field the seller already wrote is never changed: the suggestion waits under it.
   * Price, stock, SKU and shipping destinations are always left to the seller.
   */
  const applyAi = (s: AiSuggestion) => {
    if (!s.isProduct) {
      toast.warning(t('No reconocimos un producto en las fotos. Prueba con una foto donde el producto se vea completo y con buena luz.'), { duration: 9000 });
      return;
    }
    const nf = { ...f };
    const filled: string[] = [];
    const pending: AiPendingState = {};
    const text = (k: Exclude<AiText, 'condition'>, v: string | null) => {
      if (!v) return;
      if (!nf[k].trim()) {
        nf[k] = v;
        filled.push(k);
      } else if (nf[k].trim() !== v.trim() && (k !== 'slug' || !productId)) pending[k] = v; // a saved product keeps its URL
    };
    text('title', s.fields.title);
    text('shortDescription', s.fields.shortDescription);
    text('description', s.fields.description);
    text('brandName', s.fields.brandName);
    text('metaTitle', s.fields.metaTitle);
    text('metaDescription', s.fields.metaDescription);
    text('slug', s.fields.slug);
    if (s.fields.condition && s.fields.condition !== nf.condition) {
      if (!productId || !nf.condition) {
        nf.condition = s.fields.condition;
        filled.push('condition');
      } else pending.condition = s.fields.condition;
    }
    let attrsCount = 0;
    const sugParent = s.fields.parentCategoryId ?? '';
    const sugChild = s.fields.categoryId && s.fields.categoryId !== sugParent ? s.fields.categoryId : '';
    if (s.fields.categoryId && cats.data?.some((c: any) => c.id === sugParent)) {
      const current = nf.categoryId || nf.parentCategoryId;
      if (!current) {
        nf.parentCategoryId = sugParent;
        nf.categoryId = sugChild;
        filled.push('category');
        attrsCount = applyAttrs(s.attributes);
      } else if (current === s.fields.categoryId) attrsCount = applyAttrs(s.attributes);
      else pending.category = { parentCategoryId: sugParent, categoryId: sugChild, label: catLabel(sugParent, sugChild), attributes: s.attributes };
    }
    if (s.shipping) {
      const sv: Ship = { weightKg: String(s.shipping.weightKg), lengthCm: String(s.shipping.lengthCm), widthCm: String(s.shipping.widthCm), heightCm: String(s.shipping.heightCm) };
      if (![ship.weightKg, ship.lengthCm, ship.widthCm, ship.heightCm].some((x) => Number(x) > 0)) {
        setShip(sv);
        filled.push('ship');
      } else pending.ship = sv;
    }
    // Only on a new product: on a saved one, turning its variant into colors would replace the variant (and its stock).
    if (!productId && s.colorVariants.length >= 2 && !options.some((o) => o.name.trim() && o.values.length)) {
      setOpts([{ name: quickOptions(getLocale())[0], values: s.colorVariants.map((label) => ({ label, swatch: swatchFor(label) })) }]);
      filled.push('colors');
    }
    setF(nf);
    setAiFilled((cur) => new Set([...cur, ...filled]));
    setAiPending(pending);

    const names: Record<string, string> = {
      title: t('Nombre'), shortDescription: t('Descripción corta'), description: t('Descripción'), brandName: t('Marca'), condition: labels.condition,
      category: t('Categoría'), metaTitle: t('Meta título'), metaDescription: t('Meta descripción'), slug: t('URL amigable'),
      ship: t('Peso y medidas del paquete'), colors: t('Colores como variantes'),
    };
    const missing: string[] = [];
    if (!(nf.categoryId || nf.parentCategoryId)) missing.push(t('La categoría'));
    if (variants.some((v) => v.active && !(Number(v.price) > 0))) missing.push(filled.includes('colors') ? t('El precio de cada color') : t('El precio de venta'));
    if (!variants.some((v) => v.active && Number(v.stock) > 0)) missing.push(t('El stock disponible'));
    const verify: string[] = [];
    if (filled.includes('ship') || pending.ship) verify.push(t('El peso y las medidas del paquete son una estimación: pesa y mide el producto con su caja.'));
    if (filled.includes('category')) verify.push(t('Confirma la categoría y la subcategoría.'));
    if (filled.includes('brandName')) verify.push(t('Confirma que la marca es correcta.'));
    if (filled.includes('colors')) verify.push(t('Confirma los colores detectados en Variantes.'));
    else if (s.colorVariants.length >= 2) verify.push(t('Las fotos muestran estos colores: {c}. Si los vendes por separado, agrégalos en Variantes.', { c: s.colorVariants.join(', ') }));
    setAiReview({
      filled: [...filled.map((k) => names[k]), ...(attrsCount ? [t('Atributos ({n})', { n: attrsCount })] : [])],
      pending: Object.keys(pending).length,
      missing,
      verify,
      notes: s.notes,
      usage: s.usage,
    });
  };
  const takeAi = (k: keyof AiPendingState) => {
    const v = aiPending[k];
    if (!v) return;
    if (k === 'category') {
      const c = v as NonNullable<AiPendingState['category']>;
      setF((cur) => ({ ...cur, parentCategoryId: c.parentCategoryId, categoryId: c.categoryId }));
      setAttrs({}); // the old category's attributes don't apply
      setAiFilled((cur) => new Set([...cur, 'category']));
      applyAttrs(c.attributes);
    } else if (k === 'ship') {
      setShip(v as Ship);
      setAiFilled((cur) => new Set([...cur, 'ship']));
    } else {
      setF((cur) => ({ ...cur, [k]: v as string }));
      setAiFilled((cur) => new Set([...cur, k]));
    }
    ignoreAi(k);
  };
  const ignoreAi = (k: keyof AiPendingState) => setAiPending((cur) => {
    const n = { ...cur };
    delete n[k];
    return n;
  });
  const pendingRow = (k: AiText) => <AiPending value={aiPending[k] && (k === 'condition' ? (aiPending[k] === 'USED' ? labels.used : labels.new) : aiPending[k])} onUse={() => takeAi(k)} onIgnore={() => ignoreAi(k)} />;

  const guide = useImageGuide();
  const compression = useImageCompression();
  /** Natural size of each uploaded photo, read when its thumbnail loads (low-resolution badge). */
  const [mediaSize, setMediaSize] = useState<Record<string, { w: number; h: number }>>({});
  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    if (guide) {
      // Warn, never block: a small or oddly shaped photo still uploads.
      for (const file of Array.from(files)) {
        const size = await fileImageSize(file);
        if (!size) continue;
        const vars = { name: file.name, w: size.w, h: size.h, rw: guide.recommendedWidth, rh: guide.recommendedHeight, mw: guide.minWidth, mh: guide.minHeight, r: ratioLabel(guide.recommendedWidth, guide.recommendedHeight) };
        if (isLowRes(guide, size.w, size.h))
          toast.warning(t('“{name}” es pequeña ({w} × {h} px) y puede verse borrosa. Usa al menos {mw} × {mh} px; lo ideal es {rw} × {rh} px.', vars), { duration: 9000 });
        else if (isOffRatio(guide, size.w, size.h))
          toast.info(t('“{name}” mide {w} × {h} px. Para que llene mejor la tarjeta, usa la proporción {r} (por ejemplo {rw} × {rh} px).', vars), { duration: 9000 });
      }
    }
    if (!productId) {
      // Not saved yet: keep the photos here; they are uploaded when the product is saved.
      addNewPhotos(Array.from(files));
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true);
    try {
      // Smaller WebP files upload faster and stay under the 8 MB limit; the original is kept if that fails.
      const ready = compression ? await Promise.all(Array.from(files).map((file) => compressImage(file, compression))) : Array.from(files);
      const form = new FormData();
      ready.forEach((file) => form.append('files', file));
      const r = await upload(`/seller/products/${productId}/media`, form);
      qc.setQueryData(['seller-product', productId], r);
      toast.success(t('Imágenes subidas.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const mediaAction = async (mediaId: string, kind: 'primary' | 'delete') => {
    try {
      const r = kind === 'primary' ? await post(`/seller/products/${productId}/media/${mediaId}/primary`) : await del(`/seller/products/${productId}/media/${mediaId}`);
      qc.setQueryData(['seller-product', productId], r);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const activeCount = variants.filter((v) => v.active).length;
  const media = (existing.data ?? product)?.media ?? [];
  // Photos the store can't match to a color (the buyer's «Comprar» follows the color of the photo on screen).
  const noColor = new Set(product ? photosWithoutColor(media, product.variants, product.options).map((m: any) => m.id) : []);
  const cardFit = useCardImageFit();
  // Card preview: what buyers see in the catalog (main photo, title, lowest active price).
  const previewVariant = variants.filter((v) => v.active && Number(v.price) > 0).sort((a, b) => Number(a.price) - Number(b.price))[0];
  const previewPrice = previewVariant ? Number(previewVariant.price) : null;
  const previewCompare = previewVariant && Number(previewVariant.compareAtPrice) > Number(previewVariant.price) ? Number(previewVariant.compareAtPrice) : null;
  const previewImage = (media.find((m: any) => m.isPrimary) ?? media[0])?.url ?? newPhotoUrls[0] ?? null;
  const single = !options.some((o) => o.name.trim() && o.values.length);

  if (productId && !loaded) return <div className="grid min-h-[50vh] place-items-center text-muted">{t('Cargando producto…')}</div>;

  // A new product has no translations yet: its shorter right column takes this card.
  const preorders = <SellerProductPreorders productId={productId} variants={product?.variants ?? []} />;

  return (
    <>
      <PageHeader crumbs={[{ label: t('Productos'), href: '/vendedor/productos' }, { label: productId ? t('Editar producto') : t('Crear producto') }]}
        title={productId ? t('Editar producto') : t('Crear producto')}
        description={t('Completa la información, configura sus variantes y publícalo.')}
        actions={<>
          {product && <StatusBadge status={product.status} className="self-center" />}
          <Button variant="secondary" onClick={() => save('SAVE_DRAFT')} loading={saving === 'draft'}><Save /> {t('Guardar borrador')}</Button>
          <Button onClick={() => save('SUBMIT')} loading={saving === 'submit'}><Check /> {t('Publicar')}</Button>
        </>} />
      {product?.lastReview?.status && ['REJECTED', 'CHANGES_REQUESTED'].includes(product.lastReview.status) && (
        <div className="mb-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"><b>{t('Moderación:')}</b> {product.lastReview.decision_reason}</div>
      )}
      {/* Two columns, then the wide cards (attributes and variants) across the page, then two columns again. On phones they follow this same order. */}
      <div className="space-y-5">
        <div className={PAIR}>
          <div className="min-w-0 space-y-5">
            {goal === 'publicacion' && (
              <ListingGuide product={product} form={f} photos={media.length} maxPhotos={8} moderation={moderation} onClose={guideFor.close}
                attributes={attrDefs.data?.length ? { filled: attrDefs.data.filter((d: AttrDef) => attrs[d.id]?.some((v) => v?.trim())).length, total: attrDefs.data.length } : null} />
            )}
            {aiEnabled && (productId
              ? <AiSuggestCard productId={productId} hasPhotos={media.length > 0} onResult={applyAi} busy={aiBusy} setBusy={setAiBusy} />
              : <AiStartCard photos={newPhotos} onAdd={addNewPhotos} onResult={applyAi} busy={aiBusy} setBusy={setAiBusy} />)}
            <Card>
              <CardHeader icon={<Info />} title={t('Información básica')} subtitle={t('Datos principales del producto.')} />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <Field label={<>{t('Nombre del producto')}<AiTag show={isAi('title')} /></>} required className="sm:col-span-2"><Input id={EDITOR_SPOT.title} value={f.title} onChange={(e) => edit({ title: e.target.value })} placeholder={t('Ej. Zapatillas deportivas running')} maxLength={140} />{pendingRow('title')}</Field>
                <Field label={<>{t('Categoría')}<AiTag show={isAi('category')} /></>} required>
                  <Select value={f.parentCategoryId} onChange={(e) => edit({ parentCategoryId: e.target.value, categoryId: '' })}>
                    <option value="">{t('Selecciona una categoría')}</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
                <Field label={t('Subcategoría')} required={!!parent?.children.length}>
                  <Select value={f.categoryId} onChange={(e) => edit({ categoryId: e.target.value })} disabled={!parent?.children.length}>
                    <option value="">{t('Selecciona una subcategoría')}</option>{parent?.children.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
                {aiPending.category && <div className="sm:col-span-2 -mt-2"><AiPending value={aiPending.category.label} onUse={() => takeAi('category')} onIgnore={() => ignoreAi('category')} /></div>}
                <Field label={<>{labels.condition}<AiTag show={isAi('condition')} /></>}>
                  <Select aria-label={labels.condition} value={f.condition} onChange={(e) => edit({ condition: e.target.value })}>
                    {!f.condition && <option value="">{t('Selecciona')}</option>}
                    <option value="NEW">{labels.new}</option><option value="USED">{labels.used}</option>
                  </Select>
                  {pendingRow('condition')}
                </Field>
                <Field label={<>{t('Marca')}<AiTag show={isAi('brandName')} /></>}><Input rule="businessName" value={f.brandName} onChange={(e) => edit({ brandName: e.target.value })} placeholder={t('Ej. Nike, Adidas, Xiaomi')} />{pendingRow('brandName')}</Field>
                <Field label={<>{t('Descripción corta')}<AiTag show={isAi('shortDescription')} /></>} className="sm:col-span-2"><Input id={EDITOR_SPOT.short} value={f.shortDescription} onChange={(e) => edit({ shortDescription: e.target.value })} placeholder={t('Resumen que aparece bajo el título')} maxLength={300} />{pendingRow('shortDescription')}</Field>
                <Field label={<>{t('Descripción del producto')}<AiTag show={isAi('description')} /></>} required className="sm:col-span-2">
                  <Textarea id={EDITOR_SPOT.description} rows={6} value={f.description} onChange={(e) => edit({ description: e.target.value })} maxLength={5000} placeholder={t('Describe tu producto de forma clara y detallada. Incluye sus características, beneficios, materiales, uso recomendado, etc.')} />
                  <p className="mt-1 text-right text-xs text-muted">{f.description.length} {t('/ 5,000 caracteres')}</p>
                  {pendingRow('description')}
                </Field>
                <Field label={t('Categoría fiscal')} className="sm:col-span-2">
                  <Select aria-label={t('Categoría fiscal')} value={f.taxClass} onChange={(e) => edit({ taxClass: e.target.value })}>
                    <option value="">{categoryTaxClass ? t('La de la categoría: {a}', { a: taxClassLabel(categoryTaxClass) }) : t('La de la categoría')}</option>
                    {taxClassOptions().map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </Select>
                  <p className="mt-1 text-xs text-muted">{t('Cámbiala solo si este producto no paga impuesto como los demás de su categoría. Por ejemplo, un traje formal dentro de ropa va en «General».')}</p>
                  {(product?.taxClassPending || f.taxClass !== (product?.taxClass ?? '')) && <p className="mt-1 text-xs font-medium text-amber-700">{t('El equipo revisa este cambio antes de publicar el producto. Si ya está publicado, deja de venderse hasta que se apruebe.')}</p>}
                </Field>
                <Field label={labels.sizeGuide} className="sm:col-span-2">
                  <Textarea aria-label={labels.sizeGuide} value={f.sizeGuide} maxLength={3000} rows={3} placeholder={labels.sizeExample}
                    onChange={(e) => edit({ sizeGuide: e.target.value })} />
                </Field>
              </div>
            </Card>

            <Card>
              <CardHeader icon={<Layers />} title={t('Organización y estado')} subtitle={t('Visibilidad y estado del producto en el marketplace.')} />
              <div className="space-y-3 p-5 text-sm">
                <div className="flex items-center justify-between"><span>{t('Estado actual')}</span>{product ? <StatusBadge status={product.status} /> : <StatusBadge status="DRAFT" />}</div>
                <div className="flex items-center justify-between"><span className="flex items-center gap-2"><Globe className="size-4 text-muted" /> {t('Visibilidad')}</span><b>{t('Pública al aprobarse')}</b></div>
                <p className="rounded-lg bg-surface px-3 py-2 text-xs text-muted">{moderation ? t('“Publicar” envía el producto a moderación. Una vez aprobado aparecerá en el catálogo. Los cambios de precio y stock se aplican de inmediato.') : t('“Publicar” muestra el producto en el catálogo al instante. Los cambios de precio y stock también se aplican de inmediato.')}</p>
                {variants[0]?.price && <p className="text-xs text-muted">{t('Precio desde:')}{' '}<b className="text-ink">{money(Math.min(...variants.filter((v) => v.active && v.price).map((v) => Number(v.price))))}</b></p>}
              </div>
            </Card>
          </div>
          <div className="min-w-0 space-y-5">
            <Card id={EDITOR_SPOT.media} className="scroll-mt-20">
              <CardHeader icon={<ImageIcon />} title={t('Medios del producto')} subtitle={t('Imagen principal y galería (máx. 8).')} />
              <div className="@container p-5">
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple hidden onChange={(e) => onFiles(e.target.files)} />
                {noColor.size > 0 && (
                  <p role="status" className="mb-3 flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900" data-photos-without-color>
                    <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span>{noColor.size === 1
                      ? t('1 foto no tiene color asignado. Elige en «Color de la foto» el color que muestra: así, cuando el comprador pase las fotos, verá si ese color está disponible.')
                      : t('{n} fotos no tienen color asignado. Elige en «Color de la foto» el color que muestra cada una: así, cuando el comprador pase las fotos, verá si ese color está disponible.', { n: noColor.size })}</span>
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3 @sm:grid-cols-3 @2xl:grid-cols-4">
                  <button onClick={() => fileRef.current?.click()} disabled={uploading}
                    className={cn('flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-brand-300 bg-brand-50/40 p-4 text-center text-sm hover:bg-brand-50', !(media.length + newPhotos.length) && 'col-span-full')}
                    onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}>
                    <UploadCloud className="size-9 text-brand-600" />
                    <b className="mt-2">{uploading ? 'Subiendo…' : t('Sube las imágenes')}</b>
                    <span className="text-xs text-muted">{t('Arrastra y suelta o selecciona. JPG, PNG o WebP. Máx. 8 MB.')}</span>
                    {!productId && newPhotos.length > 0 && <span className="mt-1 text-xs text-muted">{t('Se subirán al guardar el producto.')}</span>}
                  </button>
                  {!productId && newPhotoUrls.map((url, i) => (
                    <div key={url} className={cn('group relative overflow-hidden rounded-xl border-2 bg-surface', i === 0 ? 'border-brand-600' : 'border-line')}>
                      <img src={url} alt="" className="aspect-square w-full object-contain" />
                      <div className="absolute inset-x-0 bottom-0 flex justify-between bg-white/90 p-1 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                        <button type="button" onClick={() => setNewPhotos([newPhotos[i], ...newPhotos.filter((_, k) => k !== i)])} title={t('Principal')} aria-label={t('Principal')}><Star className={cn('size-4', i === 0 && 'fill-amber-400 text-amber-400')} /></button>
                        <button type="button" onClick={() => setNewPhotos(newPhotos.filter((_, k) => k !== i))} title={t('Eliminar')} aria-label={t('Eliminar')}><Trash2 className="size-4 text-red-600" /></button>
                      </div>
                    </div>
                  ))}
                  {media.map((m: any) => (
                    <div key={m.id} className={cn('group relative overflow-hidden rounded-xl border-2 bg-surface', m.isPrimary ? 'border-brand-600' : 'border-line')}>
                      <div className="relative">
                        <img src={m.url} alt="" className="aspect-square w-full object-contain"
                          onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setMediaSize((x) => (x[m.id]?.w === w && x[m.id]?.h === h ? x : { ...x, [m.id]: { w, h } })); }} />
                        {noColor.has(m.id) && (
                          <span className="absolute right-1 top-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900" data-photo-no-color>{t('Sin color')}</span>
                        )}
                        {guide && mediaSize[m.id] && isLowRes(guide, mediaSize[m.id].w, mediaSize[m.id].h) && (
                          <span title={t('{w} × {h} px. Mínimo recomendado: {mw} × {mh} px.', { w: mediaSize[m.id].w, h: mediaSize[m.id].h, mw: guide.minWidth, mh: guide.minHeight })}
                            className="absolute left-1 top-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">{t('Baja resolución')}</span>
                        )}
                        <div className="absolute inset-x-0 bottom-0 flex justify-between bg-white/90 p-1 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                          <button onClick={() => mediaAction(m.id, 'primary')} title={t('Principal')} aria-label={t('Principal')}><Star className={cn('size-4', m.isPrimary && 'fill-amber-400 text-amber-400')} /></button>
                          <button onClick={() => mediaAction(m.id, 'delete')} title={t('Eliminar')} aria-label={t('Eliminar')}><Trash2 className="size-4 text-red-600" /></button>
                        </div>
                      </div>
                      {productId && <MediaVariantSelect productId={productId} mediaId={m.id} variantId={m.variantId} variants={product.variants} options={product.options} />}
                    </div>
                  ))}
                </div>
                {guide && (
                  <p className="mt-3 rounded-lg bg-surface px-3 py-2 text-xs text-muted">
                    {t('Tamaño recomendado: {rw} × {rh} px (proporción {r}, ancho × alto). Mínimo: {mw} × {mh} px; por debajo, la foto puede verse borrosa.', { rw: guide.recommendedWidth, rh: guide.recommendedHeight, r: ratioLabel(guide.recommendedWidth, guide.recommendedHeight), mw: guide.minWidth, mh: guide.minHeight })}
                  </p>
                )}
              </div>
            </Card>

            <ProductVideoCard productId={productId} video={product?.video ?? null} pending={newVideo} onPending={setNewVideo} />

            <Card>
              <CardHeader icon={<Eye />} title={t('Vista previa en el catálogo')} subtitle={t('Así verán los compradores tu producto en las tarjetas del catálogo.')} />
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
                {/* inert: a picture of the card; its links and buttons must not act on the real product. */}
                <div inert className="pointer-events-none w-full max-w-[220px] shrink-0 select-none">
                  <ProductCard p={{
                    id: productId ?? 'preview', slug: '', title: f.title.trim() || t('Nombre del producto'),
                    price: previewPrice != null ? String(previewPrice) : null,
                    compareAtPrice: previewCompare != null ? String(previewCompare) : null,
                    discountPercent: previewCompare && previewPrice ? Math.round((1 - previewPrice / previewCompare) * 100) : null,
                    imageUrl: previewImage, rating: 0, reviewCount: 0, seller: { id: '', name: '', slug: '' },
                  }} />
                </div>
                <p className="text-xs text-muted">
                  {cardFit === 'COVER'
                    ? t('La foto llena toda la tarjeta, centrada y sin deformarse; si su proporción es distinta, se recortan un poco los bordes. Deja el producto centrado y con margen alrededor.')
                    : t('La foto se muestra completa, sin recortes ni deformación, sobre fondo blanco. Si su proporción no coincide con la tarjeta, quedan márgenes.')}
                  {' '}{media.length ? t('Se usa la imagen marcada como principal (estrella).') : t('Sube una imagen para ver cómo queda.')}
                </p>
              </div>
            </Card>
          </div>
        </div>

        {attrDefs.data?.length ? (
          <Card id={EDITOR_SPOT.attributes} className="scroll-mt-20">
            <CardHeader icon={<SlidersHorizontal />} title={t('Atributos')} subtitle={t('Atributos asociados a la categoría seleccionada.')} />
            <AttributeFields defs={attrDefs.data} values={attrs} aiIds={aiFilled} onChange={(id, v) => { setAttrs((cur) => ({ ...cur, [id]: v })); dropAi(`attr:${id}`); }} />
          </Card>
        ) : null}

        <Card>
          <CardHeader icon={<Tag />} title={<>{t('Variantes')}<AiTag show={isAi('colors')} /></>} subtitle={t('Configura las opciones del producto (talla, color, etc.) para generar combinaciones con SKU.')} />
          <div className="space-y-4 p-5">
            {options.map((o, i) => (
              <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[180px_1fr_auto]">
                <Input value={o.name} placeholder={t('Ej. Talla')} onChange={(e) => { const name = e.target.value; const n = [...options]; n[i] = { ...o, name, values: o.values.map((v) => ({ ...v, swatch: isColor(name) ? v.swatch ?? swatchFor(v.label) : null })) }; setOpts(n); }} />
                <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1">
                  {o.values.map((v, j) => (
                    <span key={j} className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-800">
                      {isColor(o.name) ? (
                        <label className="relative size-4 cursor-pointer overflow-hidden rounded-full border border-black/15" style={{ background: v.swatch ?? '#9ca3af' }} title={t('Elegir color')}>
                          <input type="color" className="absolute inset-0 cursor-pointer opacity-0" value={v.swatch && /^#[0-9a-f]{6}$/i.test(v.swatch) ? v.swatch : '#9ca3af'}
                            onChange={(e) => { const n = [...options]; n[i] = { ...o, values: o.values.map((x, k) => (k === j ? { ...x, swatch: e.target.value } : x)) }; setOptions(n); }} />
                        </label>
                      ) : v.swatch ? <span className="size-3 rounded-full border border-black/10" style={{ background: v.swatch }} /> : null} {v.label}
                      <button onClick={() => { const n = [...options]; n[i] = { ...o, values: o.values.filter((_, k) => k !== j) }; setOpts(n); }} aria-label={t('Quitar')}><X className="size-3" /></button>
                    </span>
                  ))}
                  <input className="min-w-24 flex-1 text-sm outline-none" placeholder={t('Escribe y presiona Enter')} value={newValue[i] ?? ''}
                    onChange={(e) => setNewValue({ ...newValue, [i]: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ',') return;
                      e.preventDefault();
                      const label = (newValue[i] ?? '').trim();
                      if (!label || o.values.some((v) => sameWord(v.label, label))) return;
                      const swatch = isColor(o.name) ? swatchFor(label) : null;
                      const n = [...options];
                      n[i] = { ...o, values: [...o.values, { label, swatch }] };
                      setOpts(n);
                      setNewValue({ ...newValue, [i]: '' });
                    }} />
                </div>
                <Button variant="ghost" size="icon" onClick={() => setOpts(options.filter((_, k) => k !== i))} aria-label={t('Eliminar opción')}><Trash2 /></Button>
                {presetsFor(o.name, getLocale()).some((pv) => !o.values.some((v) => sameWord(v.label, pv))) && (
                  <div className="flex flex-wrap items-center gap-1.5 sm:col-start-2">
                    <span className="text-xs text-muted">{t('Sugerencias:')}</span>
                    {presetsFor(o.name, getLocale()).filter((pv) => !o.values.some((v) => sameWord(v.label, pv))).map((pv) => (
                      <button key={pv} type="button" className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-0.5 text-xs hover:border-brand-400"
                        onClick={() => { const n = [...options]; n[i] = { ...o, values: [...o.values, { label: pv, swatch: isColor(o.name) ? swatchFor(pv) : null }] }; setOpts(n); }}>
                        {isColor(o.name) && <span className="size-3 rounded-full border border-black/10" style={{ background: swatchFor(pv) }} />}<Plus className="size-3" /> {pv}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              {options.length < 3 && quickOptions(getLocale()).filter((qn) => !options.some((o) => sameOption(o.name, qn))).map((qn) => (
                <Button key={qn} variant="soft" size="sm" onClick={() => setOptions([...options, { name: qn, values: [] }])} data-quick-option={qn}><Plus /> {qn}</Button>
              ))}
              {options.length < 3 && <Button variant="outline" size="sm" onClick={() => setOptions([...options, { name: '', values: [] }])}><Plus /> {t('Agregar opción de variante')}</Button>}
              {templates.data?.map((lbl: any) => (
                <Button key={lbl.code} variant="soft" size="sm" onClick={() => !options.some((o) => o.name === lbl.name) && setOpts([...options, { name: lbl.name, values: (lbl.values ?? []).map((v: any) => ({ label: typeof v === 'string' ? v : v.label ?? v.value, swatch: v.swatch ?? null })) }])}>
                  <Wand2 /> {t('Usar plantilla “')}{lbl.name}”
                </Button>
              ))}
            </div>
            {!single && <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-800"><b>{t('Combinaciones generadas:')}</b> {activeCount} {t('variantes.')}</p>}
            <div id={EDITOR_SPOT.price} className="scroll-mt-20 space-y-3">
            {goal === 'precio' && <PriceGuide product={product} onClose={guideFor.close} />}
            <div className={cn('overflow-x-auto rounded-xl border border-line', goal === 'precio' && 'border-brand-400 ring-2 ring-brand-100 max-sm:[&_:is(th,td):nth-child(2)]:hidden max-sm:[&_table]:min-w-[480px]')} data-price-table>
              <table className={cn('w-full min-w-[620px] text-sm', byPlace && 'min-w-[780px]')}>
                <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-3 py-2">{t('Variante')}</th><th>{t('SKU')}</th><th>{`${t('Precio')} (${currencySymbol()})`}</th><th>{t('Precio anterior')}</th><th>{t('Stock')}</th><th className="pr-3">{t('Activa')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {variants.map((v, i) => (
                    <tr key={v.key} className={cn(!v.active && 'opacity-50')}>
                      <td className="px-3 py-2 font-semibold">
                        <span className="inline-flex items-center gap-1.5">
                          {Object.entries(v.optionValues).map(([on, ov]) => {
                            const sw = options.find((o) => o.name === on)?.values.find((x) => x.label === ov)?.swatch;
                            return sw ? <span key={on} className="size-3 rounded-full border border-black/15" style={{ background: sw }} /> : null;
                          })}
                          {Object.values(v.optionValues).join(' / ') || t('Única')}
                        </span>
                      </td>
                      <td className="py-2 pr-2"><Input rule="sku" className="h-9" placeholder={t('Automática')} title={t('Déjala vacía y se genera al guardar.')} value={v.sku} onChange={(e) => setVariants(variants.map((x, k) => k === i ? { ...x, sku: e.target.value.toUpperCase() } : x))} /></td>
                      <td className="py-2 pr-2"><Input rule="money" className="h-9" value={v.price} onChange={(e) => setVariants(variants.map((x, k) => k === i ? { ...x, price: e.target.value.replace(/[^\d.]/g, '') } : x))} placeholder="0.00" /></td>
                      <td className="py-2 pr-2"><Input rule="money" className="h-9" value={v.compareAtPrice} onChange={(e) => setVariants(variants.map((x, k) => k === i ? { ...x, compareAtPrice: e.target.value.replace(/[^\d.]/g, '') } : x))} placeholder={t('Opcional')} /></td>
                      <td className="py-2 pr-2">{byPlace ? (
                        <div className="space-y-1" data-stock-by-place>
                          {places.map((l) => (
                            <label key={l.id} className="flex items-center justify-between gap-2 text-xs text-muted">
                              <span className="max-w-36 truncate" title={`${l.label} · ${l.city}`}>{l.label}</span>
                              <Input rule="integer" className="h-8 w-20" inputMode="numeric" value={stockAt(v, l)} onChange={(e) => setStockAt(i, l, e.target.value.replace(/\D/g, ''))} data-stock-place={l.id} />
                            </label>
                          ))}
                          <p className="text-right text-xs font-semibold">{t('Total: {n}', { n: Number(v.stock || 0) })}</p>
                        </div>
                      ) : <Input rule="integer" className="h-9 w-24" inputMode="numeric" value={v.stock} onChange={(e) => setVariants(variants.map((x, k) => k === i ? { ...x, stock: e.target.value.replace(/\D/g, '') } : x))} />}</td>
                      <td className="py-2 pr-3"><input type="checkbox" checked={v.active} onChange={(e) => setVariants(variants.map((x, k) => k === i ? { ...x, active: e.target.checked } : x))} className="size-4 accent-brand-600" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </div>
            {variants.length > 1 && (
              <Button variant="ghost" size="sm" onClick={() => setVariants(variants.map((v) => ({ ...v, price: variants[0].price, compareAtPrice: variants[0].compareAtPrice })))}>
                {t('Aplicar el precio de la primera variante a todas')}
              </Button>
            )}
          </div>
        </Card>

        <div className={PAIR}>
          <div className="min-w-0 space-y-5">
            <Card>
              <CardHeader icon={<Truck />} title={<>{t('Envío y dimensiones')}<AiTag show={isAi('ship')} /></>} subtitle={t('Información para el cálculo y la gestión del envío.')} />
              {isAi('ship') && <p className="mx-5 mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t('Estimado por la IA a partir de las fotos. Pesa y mide el producto con su caja y corrige los valores.')}</p>}
              <ShippingDimensions value={ship} onChange={(v) => { setShip(v); dropAi('ship'); }} />
              {aiPending.ship && (
                <div className="px-5 pb-5">
                  <AiPending value={t('{w} kg · {l} × {a} × {h} cm (estimado)', { w: aiPending.ship.weightKg, l: aiPending.ship.lengthCm, a: aiPending.ship.widthCm, h: aiPending.ship.heightCm })} onUse={() => takeAi('ship')} onIgnore={() => ignoreAi('ship')} />
                </div>
              )}
            </Card>

            {productId ? <DestinationsCard productId={productId} /> : <DestinationsCard draft={dest} onDraftChange={setDest} />}

            {productId ? <FreeShippingCard productId={productId} /> : <FreeShippingCard draft={freeShipping} onDraftChange={setFreeShipping} />}

            {productId && preorders}
          </div>
          <div className="min-w-0 space-y-5">
            {productId
              ? <ProductTranslationsCard productId={productId} />
              : <p className="rounded-xl border border-dashed border-line px-4 py-3 text-xs text-muted">{t('Al guardar, tu producto se traduce automáticamente a los otros idiomas del marketplace. Podrás revisar y corregir cada idioma aquí.')}</p>}

            <Card>
              <CardHeader icon={<Link2 />} title={t('SEO / Enlace')} subtitle={t('Mejora el posicionamiento y el enlace del producto.')} />
              <div className="grid gap-4 p-5">
                <Field label={<>{t('Slug / URL amigable')}<AiTag show={isAi('slug')} /></>}><Input rule="slug" value={f.slug} onChange={(e) => edit({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} placeholder={t('zapatillas-running')} /><p className="mt-1 text-xs text-muted">{t('/producto/')}{f.slug || '…'}</p>{pendingRow('slug')}</Field>
                <Field label={<>{t('Meta título')}<AiTag show={isAi('metaTitle')} /></>}><Input value={f.metaTitle} onChange={(e) => edit({ metaTitle: e.target.value })} maxLength={60} /><p className="mt-1 text-right text-xs text-muted">{f.metaTitle.length} / 60</p>{pendingRow('metaTitle')}</Field>
                <Field label={<>{t('Meta descripción')}<AiTag show={isAi('metaDescription')} /></>}><Textarea rows={2} value={f.metaDescription} onChange={(e) => edit({ metaDescription: e.target.value })} maxLength={160} /><p className="mt-1 text-right text-xs text-muted">{f.metaDescription.length} / 160</p>{pendingRow('metaDescription')}</Field>
              </div>
            </Card>

            {productId ? <HubSizeCard productId={productId} /> : preorders}
          </div>
        </div>
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => save('SAVE_DRAFT')} loading={saving === 'draft'}><FileText /> {t('Guardar borrador')}</Button>
        <Button onClick={() => save('SUBMIT')} loading={saving === 'submit'}><Check /> {t('Publicar')}</Button>
      </div>
      <AiReviewDialog review={aiReview} onClose={() => { setAiReview(null); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
    </>
  );
}

export default ProductEditor;

type AttrOption = { value: string; label: string; labelEn?: string };
type AttrDef = { id: string; code: string; name: string; unit?: string | null; required: boolean; dataType: string; input: 'select' | 'combobox' | 'text' | 'number' | 'boolean'; options: AttrOption[]; suggestions: string[] };
const VISIBLE_ATTRS = 9;

/**
 * Category attributes: closed lists render as a select, open lists as an input
 * with the catalog options plus values other sellers already used, and numbers /
 * yes-no by type. Values the API rejects come back as field errors.
 */
function AttributeFields({ defs, values, aiIds, onChange }: { defs: AttrDef[]; values: Record<string, string[]>; aiIds?: Set<string>; onChange: (id: string, v: string[]) => void }) {
  const [all, setAll] = useState(false);
  const en = getLocale() === 'en';
  const label = (o: AttrOption) => (en ? o.labelEn || o.label : o.label);
  // Keep every attribute that already has a value visible.
  const visible = all ? defs : defs.filter((d, i) => i < VISIBLE_ATTRS || d.code === 'style' || d.required || values[d.id]?.length);
  // The style choices take a whole row: last, so the short fields share theirs.
  const shown = [...visible.filter((d) => d.code !== 'style'), ...visible.filter((d) => d.code === 'style')];
  return (
    <div className="p-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 xl:grid-cols-4">
        {shown.map((a) => {
          const v = values[a.id]?.[0] ?? '';
          const field = `${a.name}${a.unit ? ` (${a.unit})` : ''}`;
          let control: React.ReactNode;
          if (a.code === 'style') {
            return <StyleChoices key={a.id} def={a} values={values[a.id] ?? []} onChange={(selected) => onChange(a.id, selected)} />;
          }
          if (a.input === 'select') {
            const known = !v || a.options.some((o) => o.value === v);
            control = (
              <Select value={v} onChange={(e) => onChange(a.id, [e.target.value])} data-attr={a.id}>
                <option value="">{t('Selecciona')}</option>
                {!known && <option value={v}>{v}</option>}
                {a.options.map((o) => <option key={o.value} value={o.value}>{label(o)}</option>)}
              </Select>
            );
          } else if (a.input === 'boolean') {
            control = (
              <Select value={v} onChange={(e) => onChange(a.id, [e.target.value])} data-attr={a.id}>
                <option value="">—</option><option value="true">{t('Sí')}</option><option value="false">{t('No')}</option>
              </Select>
            );
          } else if (a.input === 'number') {
            control = <Input rule="decimal" value={v} onChange={(e) => onChange(a.id, [e.target.value])} data-attr={a.id} />;
          } else {
            // open list: show the label of a stored option code; typed text is matched to an option by the API
            const opt = a.options.find((o) => o.value === v);
            const listId = `attr-${a.id}`;
            const choices = a.input === 'combobox' ? [...a.options.map(label), ...a.suggestions] : [];
            control = (
              <>
                <Input list={choices.length ? listId : undefined} value={opt ? label(opt) : v} maxLength={200} autoComplete="off" data-attr={a.id}
                  placeholder={choices.length ? t('Elige o escribe') : undefined} onChange={(e) => onChange(a.id, [e.target.value])} />
                {choices.length > 0 && <datalist id={listId}>{[...new Set(choices)].map((c) => <option key={c} value={c} />)}</datalist>}
              </>
            );
          }
          return <Field key={a.id} label={<>{t(field)}<AiTag show={aiIds?.has(`attr:${a.id}`)} /></>} required={a.required}>{control}</Field>;
        })}
      </div>
      {defs.length > shown.length || all ? (
        <button type="button" onClick={() => setAll((x) => !x)} className="mt-4 text-sm font-semibold text-brand-700 hover:underline">
          {all ? t('Mostrar menos atributos') : t('Mostrar todos los atributos ({n})', { n: defs.length })}
        </button>
      ) : null}
    </div>
  );
}

function StyleChoices({ def, values, onChange }: { def: AttrDef; values: string[]; onChange: (values: string[]) => void }) {
  const [custom, setCustom] = useState('');
  const locale = getLocale();
  const labels = productMetadataLabels(locale);
  const choices = new Map(def.options.map((o) => [o.value, locale === 'en' ? o.labelEn || o.label : o.label]));
  for (const value of [...def.suggestions, ...values]) if (!choices.has(value)) choices.set(value, value);

  const addCustom = () => {
    const text = custom.trim();
    if (!text) return;
    const folded = text.toLowerCase();
    const hit = [...choices].find(([code, label]) => [code, label].some((s) => s.toLowerCase() === folded));
    const value = hit?.[0] ?? text;
    if (!values.includes(value)) onChange([...values, value]);
    setCustom('');
  };
  return (
    <fieldset className="space-y-2 sm:col-span-full" data-attr={def.id}>
      <legend className="text-sm font-semibold">{def.name}{def.required ? ' *' : ''}</legend>
      <div className="flex flex-wrap gap-2">
        {[...choices].map(([value, label]) => (
          <label key={value} className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-line px-2 py-1 text-sm">
            <input type="checkbox" className="accent-brand-600" checked={values.includes(value)}
              onChange={(e) => onChange(e.target.checked ? [...values, value] : values.filter((v) => v !== value))} />
            {label}
          </label>
        ))}
      </div>
      {def.input !== 'select' && <div className="flex max-w-md items-center gap-2">
        <Input aria-label={labels.customStyle} placeholder={labels.customStyle} maxLength={200} value={custom} onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }} />
        <Button type="button" variant="outline" size="sm" disabled={!custom.trim()} onClick={addCustom}><Plus /> {labels.addStyle}</Button>
      </div>}
    </fieldset>
  );
}
