'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeftRight, Ban, Box, Download, Layers, MapPin, Search, SlidersHorizontal, X } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { cn, money, num } from '@/lib/utils';
import { useSellerStatsRows } from '@/lib/config';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { PagedArea, usePager } from '@/components/ui/paged-list';
import { AreaTrend } from '@/components/charts/charts';
import { StockMovements } from '@/components/seller/stock-movements';
import { ProductImage } from '@/components/shop/product-card';
import { t } from '@/lib/i18n';
import { toCsv } from '@/lib/csv';

interface Place { id: string; label: string; main: boolean; city: string }
const atPlace = (i: any, id: string): { onHand: number; reserved: number; available: number } => i.places?.find((p: any) => p.locationId === id) ?? { onHand: 0, reserved: 0, available: 0 };

/** Stores with several addresses get one column more per address with its stock. */
function exportCsv(items: any[], places: Place[]) {
  const head = ['SKU', t('Producto'), t('Variante'), t('Stock actual'), t('Reservado'), t('Disponible'), t('Stock mínimo'), t('Precio'), t('Valor'), ...(places.length ? places.map((l) => l.label) : [t('Ubicación')])];
  const rows = items.map((i) => [i.sku, i.title, i.variantTitle ?? '', i.onHand, i.reserved, i.available, i.minStock, i.price ?? '', i.value, ...(places.length ? places.map((l) => atPlace(i, l.id).onHand) : [i.location])]);
  const csv = toCsv([head, ...rows]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `inventario-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

function Inventory() {
  const sp = useSearchParams();
  const qc = useQueryClient();
  const [search, setSearch] = useState(sp.get('search') ?? '');
  const [stock, setStock] = useState('');
  const [place, setPlace] = useState('');
  const q = useQuery({ queryKey: ['inventory', search, stock, place], queryFn: () => get(`/seller/inventory?search=${encodeURIComponent(search)}&stock=${stock}${place ? `&locationId=${place}` : ''}`), placeholderData: keepPreviousData });
  // Coming from Estadísticas → «Reponer inventario»: only the variants of that product, until the seller asks for all.
  const [product, setProduct] = useState(sp.get('producto') ?? '');
  const items: any[] = (q.data?.items ?? []).filter((i: any) => !product || i.productId === product);
  const showAll = () => { setProduct(''); window.history.replaceState(null, '', window.location.pathname); };
  const table = useRef<HTMLDivElement>(null);
  const ready = !!q.data;
  useEffect(() => {
    // On a phone the summary cards fill the screen: go straight to the product.
    if (ready && sp.get('producto') && window.matchMedia('(max-width: 639px)').matches) table.current?.scrollIntoView({ block: 'start' });
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival
  const pager = usePager<any>(items, useSellerStatsRows().inventoryRows, `${search.trim()}|${stock}|${product}|${place}`);
  const places: Place[] = (q.data?.locations?.length ?? 0) > 1 ? q.data.locations : [];
  const [moving, setMoving] = useState<any>(null);
  const [adj, setAdj] = useState<any>(null);
  const [form, setForm] = useState({ mode: 'ADD', quantity: '', reason: 'STOCK_IN', minStock: '' });
  const [busy, setBusy] = useState(false);
  // One id per opened adjustment: if the answer is lost and the seller presses Guardar again, the API applies it once.
  const [requestId, setRequestId] = useState('');
  /** Address being adjusted, in stores with several. */
  const [at, setAt] = useState('');
  const now = adj && (places.length ? atPlace(adj, at) : adj);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['inventory'] });
    qc.invalidateQueries({ queryKey: ['inventory-movements'] });
    qc.invalidateQueries({ queryKey: ['seller-locations'] });
  };
  const open = (i: any) => { setAdj(i); setAt(i.locationId ?? ''); setRequestId(crypto.randomUUID()); setForm({ mode: 'ADD', quantity: '', reason: 'RESTOCK', minStock: String(i.minStock) }); };
  const save = async () => {
    const qty = Number(form.quantity || 0);
    const minChanged = form.minStock !== '' && Number(form.minStock) !== adj.minStock;
    if (form.mode !== 'SET' && qty <= 0 && !minChanged) { toast.error(t('Indica una cantidad mayor que cero.')); return; }
    if (form.mode === 'SET' && form.quantity === '') { toast.error(t('Indica el nuevo stock.')); return; }
    if (form.mode === 'REMOVE' && qty > now.onHand) { toast.error(t('No puedes retirar más unidades de las que hay en stock ({a}).', { a: now.onHand })); return; }
    setBusy(true);
    try {
      await post('/seller/inventory/adjust', { variantId: adj.variantId, locationId: places.length ? at : undefined, mode: form.mode, quantity: Number(form.quantity || 0), reason: form.mode === 'REMOVE' ? form.reason : form.mode === 'ADD' ? 'RESTOCK' : 'MANUAL_ADJUSTMENT', minStock: form.minStock ? Number(form.minStock) : undefined, requestId });
      toast.success(t('Inventario actualizado.'));
      setAdj(null);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (q.isError && !q.data) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <PageLoader />;
  const d = q.data;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Mi tienda') }, { label: t('Inventario') }]} title={t('Inventario')} description={t('Gestiona el stock de tus productos y variantes, controla niveles mínimos y movimientos de inventario.')}
        actions={<Button variant="secondary" onClick={() => exportCsv(items, place ? places.filter((l) => l.id === place) : places)}><Download /> {t('Exportar')}</Button>} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('SKUs activos')} value={num(d.summary.activeSkus)} icon={<Box />} />
        <StatCard label={t('Bajo stock')} value={num(d.summary.low)} icon={<AlertTriangle />} tone="amber" />
        <StatCard label={t('Sin stock')} value={num(d.summary.out)} icon={<Ban />} tone="red" />
        <StatCard label={t('Valor del inventario')} value={money(d.summary.value)} icon={<Layers />} />
      </div>
      <Card className="mt-5">
        <div ref={table} className="flex scroll-mt-20 flex-wrap gap-3 p-4">
          <Input icon={<Search />} placeholder={t('Buscar por producto, variante o SKU...')} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
          <Select value={stock} onChange={(e) => setStock(e.target.value)} className="w-48"><option value="">{t('Existencia: Todos')}</option><option value="OK">{t('En stock')}</option><option value="LOW">{t('Bajo stock')}</option><option value="OUT">{t('Sin stock')}</option></Select>
          {places.length > 0 && <Select value={place} onChange={(e) => setPlace(e.target.value)} className="w-56" aria-label={t('Dirección')} data-inventory-place><option value="">{t('Todas las direcciones')}</option>{places.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</Select>}
        </div>
        {product && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-brand-50/60 px-4 py-2.5 text-sm" data-inventory-product>
            <p className="min-w-0 flex-1 basis-56">{t('Mostrando solo:')} <b className="text-ink">{items[0]?.title ?? t('un producto')}</b></p>
            <Button size="sm" variant="outline" onClick={showAll}><X /> {t('Ver todo el inventario')}</Button>
          </div>
        )}
        {!items.length ? (search.trim() || stock || place || product ? <Empty icon={<Search />} title={t('No hay productos con estos filtros')} action={<Button size="sm" variant="outline" onClick={() => { setSearch(''); setStock(''); setPlace(''); showAll(); }}>{t('Limpiar filtros')}</Button>} /> : <Empty icon={<Box />} title={t('Sin productos en inventario')} />) : (
          <PagedArea always pager={pager} label="variantes" className={cn('overflow-x-auto transition-opacity', q.isPlaceholderData && 'opacity-60')}>
            <table className="w-full min-w-[920px] text-sm [&_:is(th,td):not(:first-child)]:px-2.5 [&_:is(th,td):last-child]:pr-5!" data-inventory-table>
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Producto / Variante')}</th><th>{t('SKU')}</th><th>{t('Stock actual')}</th><th>{t('Reservado')}</th><th>{t('Stock mínimo')}</th><th>{t('Estado')}</th><th>{t('Ubicación')}</th><th className="text-right">{t('Acciones')}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {pager.rows.map((i) => (
                  <tr key={i.variantId}>
                    <td className="w-full max-w-0 py-3 pl-5 pr-2.5"><div className="flex items-center gap-3"><ProductImage src={i.imageUrl} alt={i.title} className="size-11 shrink-0 rounded-lg bg-surface" /><span className="min-w-0"><b className="line-clamp-2" title={i.title}>{i.title}</b><span className="text-xs text-muted">{i.variantTitle ?? t('Única')}</span></span></div></td>
                    <td><span className="whitespace-nowrap rounded-md border border-line px-2 py-1 font-mono text-xs">{i.sku}</span></td>
                    <td><span className={`rounded-md px-2 py-1 text-xs font-bold ${i.state === 'OUT' ? 'bg-red-50 text-red-600' : i.state === 'LOW' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>{num(i.onHand)}</span></td>
                    <td>{num(i.reserved)}</td>
                    <td>{num(i.minStock)}</td>
                    <td><StatusBadge status={i.state} /></td>
                    <td className="py-2 text-xs text-muted">{places.length && !place ? (
                      <ul className="space-y-0.5" data-inventory-places>{places.filter((l) => atPlace(i, l.id).onHand > 0 || atPlace(i, l.id).reserved > 0).map((l) => (
                        <li key={l.id} className="flex items-center gap-1"><MapPin className="size-3.5 shrink-0" /><span className="max-w-40 truncate" title={l.label}>{l.label}</span><b className="text-ink">{num(atPlace(i, l.id).onHand)}</b></li>
                      ))}</ul>
                    ) : <span className="flex items-center gap-1"><MapPin className="size-4 shrink-0" /> {t(i.location)}</span>}</td>
                    <td className="py-2 text-right"><span className="inline-flex flex-col items-end gap-1 2xl:flex-row">
                      <Button size="sm" variant="secondary" onClick={() => open(i)}><SlidersHorizontal /> {t('Ajustar')}</Button>
                      {places.length > 0 && i.places.some((p: any) => p.available > 0) && <Button size="sm" variant="ghost" onClick={() => setMoving(i)} data-inventory-move><ArrowLeftRight /> {t('Mover')}</Button>}
                    </span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </PagedArea>
        )}
      </Card>
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card className="flex min-w-0 flex-col" data-stock-trend>
          <CardHeader title={t('Tendencia de stock')} subtitle={t('Evolución del stock total de tus SKUs (30 días)')} />
          {/* The chart takes the height of the card beside it, so no empty space is left under it. */}
          <div className="relative min-h-72 flex-1"><div className="absolute inset-4"><AreaTrend data={d.trend} yKey="stock" name={t('Stock')} currency={false} height="100%" /></div></div>
        </Card>
        <StockMovements latest={d.movements} byPlace={places.length > 0} />
      </div>
      <Dialog open={!!adj} onOpenChange={(o) => !o && setAdj(null)} title={t('Ajustar inventario')} description={adj ? `${adj.title} · ${adj.sku} · ${t('actual {a} (reservado {b})', { a: num(now.onHand), b: num(now.reserved) })}` : ''}
        footer={<><Button variant="secondary" onClick={() => setAdj(null)}>{t('Cancelar')}</Button><Button onClick={save} loading={busy}>{t('Guardar ajuste')}</Button></>}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {places.length > 0 && adj && <Field label={t('Dirección')} className="sm:col-span-2"><Select value={at} onChange={(e) => setAt(e.target.value)} data-adjust-place>{places.map((l) => <option key={l.id} value={l.id}>{l.label} · {t('en stock: {n}', { n: num(atPlace(adj, l.id).onHand) })}</option>)}</Select></Field>}
          <Field label={t('Tipo de ajuste')}><Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}><option value="ADD">{t('Ingreso de mercancía')}</option><option value="REMOVE">{t('Salida (daño, pérdida…)')}</option><option value="SET">{t('Fijar stock exacto')}</option></Select></Field>
          <Field label={form.mode === 'SET' ? t('Nuevo stock') : t('Cantidad')}><Input rule="integer" inputMode="numeric" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value.replace(/\D/g, '') })} /></Field>
          {form.mode === 'REMOVE' && <Field label={t('Motivo')}><Select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}><option value="DAMAGE">{t('Producto dañado')}</option><option value="LOSS">{t('Pérdida')}</option><option value="MANUAL_ADJUSTMENT">{t('Corrección')}</option></Select></Field>}
          <Field label={t('Stock mínimo (alerta)')}><Input rule="integer" inputMode="numeric" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value.replace(/\D/g, '') })} /></Field>
        </div>
      </Dialog>
      {moving && <MoveDialog item={moving} places={places} from={place} onClose={() => setMoving(null)} onDone={refresh} />}
    </>
  );
}

/** Moves units of one variant from an address of the store to another. */
function MoveDialog({ item, places, from: start, onClose, onDone }: { item: any; places: Place[]; from: string; onClose: () => void; onDone: () => void }) {
  const free = (id: string) => atPlace(item, id).available;
  const sources = places.filter((l) => free(l.id) > 0);
  const [from, setFrom] = useState(sources.some((l) => l.id === start) ? start : sources[0].id);
  const targets = places.filter((l) => l.id !== from);
  const [chosen, setChosen] = useState('');
  const to = targets.some((l) => l.id === chosen) ? chosen : targets[0].id;
  const [quantity, setQuantity] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const n = Number(quantity || 0);
  const move = async () => {
    if (n <= 0) { toast.error(t('Indica una cantidad mayor que cero.')); return; }
    if (n > free(from)) { toast.error(t('No hay tantas unidades libres en esa dirección.')); return; }
    setBusy(true);
    try {
      await post('/seller/inventory/transfer', { variantId: item.variantId, fromLocationId: from, toLocationId: to, quantity: n, requestId });
      toast.success(t('Unidades movidas: {n}.', { n: num(n) }));
      onClose();
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Mover stock')} description={`${item.title} · ${item.sku}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Cancelar')}</Button><Button onClick={move} loading={busy} data-move-save>{t('Mover')}</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('Desde')}><Select value={from} onChange={(e) => setFrom(e.target.value)} data-move-from>{sources.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</Select></Field>
        <Field label={t('Hacia')}><Select value={to} onChange={(e) => setChosen(e.target.value)} data-move-to>{targets.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</Select></Field>
        <Field label={t('Cantidad')} className="sm:col-span-2"><Input rule="integer" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} data-move-quantity /></Field>
        <p className="text-xs text-muted sm:col-span-2">{t('Puedes mover hasta {n}. Las unidades reservadas se quedan para los pedidos que las tienen.', { n: num(free(from)) })}</p>
      </div>
    </Dialog>
  );
}

export default function InventoryPage() {
  return <Suspense><Inventory /></Suspense>;
}
