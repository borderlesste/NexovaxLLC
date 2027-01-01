'use client';
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Checkbox, Spinner } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';

/**
 * "All my products" or a chosen subset (coupons, affiliate program).
 * An empty selection means every product of the store, so «Solo algunos productos» with none chosen must not be
 * saved: `onIncomplete(true)` tells the form.
 */
export function ProductPicker({ value, onChange, onIncomplete }: { value: string[]; onChange: (ids: string[]) => void; onIncomplete?: (incomplete: boolean) => void }) {
  const [mode, setMode] = useState<'all' | 'some'>(value.length ? 'some' : 'all');
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['seller-products-picker', search],
    queryFn: () => get<any>(`/seller/products?status=ACTIVE&pageSize=100&search=${encodeURIComponent(search)}`),
    enabled: mode === 'some',
    placeholderData: keepPreviousData,
  });
  const incomplete = mode === 'some' && !value.length;
  useEffect(() => {
    onIncomplete?.(incomplete);
    return () => onIncomplete?.(false);
  }, [incomplete]); // eslint-disable-line react-hooks/exhaustive-deps -- only when it changes
  const toggle = (id: string, on: boolean) => onChange(on ? [...new Set([...value, id])] : value.filter((x) => x !== id));
  return (
    <div className="space-y-2" data-product-picker>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" checked={mode === 'all'} onChange={() => { setMode('all'); onChange([]); }} /> {t('Todos mis productos')}</label>
        <label className="flex items-center gap-2"><input type="radio" checked={mode === 'some'} onChange={() => setMode('some')} data-picker-some /> {t('Solo algunos productos')}</label>
      </div>
      {mode === 'some' && (
        <div className="rounded-xl border border-line">
          <div className="border-b border-line p-2"><Input icon={<Search />} placeholder={t('Buscar producto…')} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <div className="max-h-56 space-y-1 overflow-y-auto p-2">
            {queryFailed(q) ? <QueryError q={q} /> : q.isLoading && <div className="grid place-items-center py-6"><Spinner /></div>}
            {(q.data?.items ?? []).map((p: any) => (
              <Checkbox key={p.id} checked={value.includes(p.id)} onChange={(v) => toggle(p.id, v)} label={<span className="text-sm">{p.title}</span>} />
            ))}
            {q.data && !q.data.items.length && <p className="p-2 text-sm text-muted">{t('No hay productos publicados que coincidan.')}</p>}
            {q.data?.total > q.data?.items.length && <p className="p-2 text-xs text-muted">{t('Se muestran {n} de {m}: usa el buscador para encontrar los demás.', { n: q.data.items.length, m: q.data.total })}</p>}
          </div>
          <p className={cn('border-t border-line px-3 py-2 text-xs', incomplete ? 'font-semibold text-amber-700' : 'text-muted')} data-picker-count>{incomplete ? t('Elige al menos un producto o marca «Todos mis productos».') : t('{n} producto(s) seleccionado(s).', { n: value.length })}</p>
        </div>
      )}
    </div>
  );
}
