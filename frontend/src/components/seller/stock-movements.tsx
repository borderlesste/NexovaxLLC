'use client';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight } from 'lucide-react';
import { ApiError, errorMessage, get } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { cn, fmtDate, fmtTime, num } from '@/lib/utils';
import { pageOf } from '@/lib/pager';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Empty, ErrorBox, Spinner } from '@/components/ui/misc';
import { PagedArea } from '@/components/ui/paged-list';

interface Movement { id: string; movement_type: string; delta: number; created_at: string; sku: string; title: string; variant_title?: string | null; location?: string | null }
interface MovementsPage { items: Movement[]; total: number; page: number; pageSize: number }

const IN = 'text-emerald-700 bg-emerald-50', OUT = 'text-red-600 bg-red-50', FIX = 'text-brand-700 bg-brand-50';
const KINDS: Record<string, [string, typeof ArrowUpRight, string]> = {
  STOCK_IN: ['Ingreso', ArrowUpRight, IN],
  RETURN_RESTOCK: ['Devolución', ArrowUpRight, IN],
  TRANSFER_IN: ['Traslado', ArrowUpRight, IN],
  SALE_COMMIT: ['Salida', ArrowDownRight, OUT],
  DAMAGE: ['Daño', ArrowDownRight, OUT],
  LOSS: ['Pérdida', ArrowDownRight, OUT],
  TRANSFER: ['Traslado', ArrowLeftRight, FIX],
  TRANSFER_OUT: ['Traslado', ArrowDownRight, OUT],
  MANUAL_ADJUSTMENT: ['Ajuste', ArrowLeftRight, FIX],
  CYCLE_COUNT_CORRECTION: ['Ajuste', ArrowLeftRight, FIX],
  SYSTEM_CORRECTION: ['Ajuste', ArrowLeftRight, FIX],
};

/**
 * «Movimientos recientes»: every stock movement of the store, one page at a time from the API.
 * `byPlace`: the store has several addresses, so each movement says where.
 * `latest` (the last few, sent with the inventory) covers an API that does not have the paged list yet.
 */
export function StockMovements({ latest, byPlace }: { latest: Movement[]; byPlace?: boolean }) {
  const [page, setPage] = useState(1);
  const rows = useSellerStatsRows().movementRows;
  const q = useQuery({ queryKey: ['inventory-movements', page], queryFn: () => get<MovementsPage>(`/seller/inventory/movements?page=${page}`), placeholderData: keepPreviousData });
  const missing = q.error instanceof ApiError && q.error.status === 404;
  const local = pageOf(latest, page, rows);
  const view: MovementsPage | undefined = missing ? { ...local, items: local.rows } : q.data;
  return (
    <Card className="@container flex min-w-0 flex-col" data-stock-movements>
      <CardHeader title={t('Movimientos recientes')} subtitle={t('Últimos ajustes y cambios de inventario')} />
      {!view ? (
        q.isError ? <div className="p-5"><ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div> : <div className="grid flex-1 place-items-center p-10"><Spinner /></div>
      ) : !view.total ? <Empty title={t('Sin movimientos')} /> : (
        <PagedArea always label="movimientos" pager={{ page: view.page, pages: Math.max(1, Math.ceil(view.total / view.pageSize)), pageSize: view.pageSize, total: view.total, resetKey: '', setPage }}>
          <table className={cn('w-full text-sm transition-opacity', q.isPlaceholderData && 'opacity-60')}>
            <thead className="bg-surface text-left text-xs text-muted">
              <tr><th className="py-2 pl-5">{t('Movimiento')}</th><th className="px-3">{t('Producto / Variante')}</th><th className="pr-5 text-right @md:pr-3">{t('Cantidad')}</th><th className="hidden pr-5 @md:table-cell">{t('Fecha')}</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {view.items.map((m) => {
                const [label, Icon, cls] = KINDS[m.movement_type] ?? [m.movement_type, ArrowLeftRight, 'text-muted bg-surface'];
                return (
                  <tr key={m.id}>
                    <td className="py-2.5 pl-5"><span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold', cls)}><Icon className="size-3.5" /> {t(label)}</span></td>
                    {/* w-full + max-w-0: the name takes the space the other columns leave and is cut there, never wider than the card. */}
                    <td className="w-full max-w-0 px-3 py-2.5">
                      <span className="block truncate font-medium" title={m.title}>{m.title}</span>
                      <span className="block truncate text-xs text-muted"><span className="@md:hidden">{fmtDate(m.created_at)} · </span>{m.variant_title ?? t('Única')}{byPlace && m.location ? ` · ${t(m.location)}` : ''}</span>
                    </td>
                    <td className={cn('whitespace-nowrap pr-5 text-right font-bold @md:pr-3', m.delta > 0 ? 'text-emerald-700' : 'text-red-600')}>{m.delta > 0 ? '+' : ''}{num(m.delta)}</td>
                    <td className="hidden whitespace-nowrap pr-5 @md:table-cell">{fmtDate(m.created_at)}<span className="block text-xs text-muted">{fmtTime(m.created_at)}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </PagedArea>
      )}
    </Card>
  );
}
