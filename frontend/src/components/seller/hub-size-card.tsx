'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardHeader } from '@/components/ui/card';
import { errorMessage, get, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { HUB_SIZES, hubSizeHint, hubSizeLabel, type HubSize } from '@/lib/hubs';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type ProductHubSize = { available: boolean; open?: boolean; size: HubSize | null; unitsPerSize: number };

/** Box size of a product, so its buyers can collect it at a pickup point («Hub»). Nothing is shown until a country is open. */
export function HubSizeCard({ productId }: { productId: string }) {
  const { seller } = useAuth();
  const qc = useQueryClient();
  const path = `/seller/products/${productId}/hub-size`;
  const key = ['seller-hub-size', seller?.id, productId];
  const q = useQuery({ queryKey: key, queryFn: () => get<ProductHubSize>(path), enabled: !!seller, retry: false });
  const save = useMutation({
    mutationFn: (size: HubSize | null) => put<ProductHubSize>(path, { size }),
    onSuccess: (r) => { qc.setQueryData(key, r); toast.success(t('Tamaño guardado.')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!q.data?.available) return null;
  const current = save.isPending ? save.variables : q.data.size;
  const option = (size: HubSize | null, title: string, hint: string) => (
    <label key={size ?? 'none'} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm', current === size ? 'border-brand-400 bg-brand-50/60 ring-1 ring-brand-200' : 'border-line')}>
      <input type="radio" name="hub-size" className="mt-0.5 size-4 accent-brand-600" checked={current === size} disabled={save.isPending} onChange={() => save.mutate(size)} />
      <span><b className="block">{title}</b><span className="text-muted">{hint}</span></span>
    </label>
  );
  return (
    <Card data-hub-size>
      <CardHeader icon={<Warehouse />} title={t('Retiro en Hubs')} subtitle={t('Elige el tamaño de la caja para que tus compradores puedan retirarla en un Hub de su país.')} />
      <div className="space-y-2 p-5">
        {q.data.open === false && <p className="rounded-lg bg-brand-50 p-3 text-sm text-brand-800" data-hub-size-preparing>{t('Tus compradores todavía no lo ven: les aparecerá cuando abramos los Hubs en tu país.')}</p>}
        {option(null, t('No ofrecer'), t('Este producto no se puede retirar en un Hub.'))}
        {HUB_SIZES.map((s) => option(s, hubSizeLabel(s), hubSizeHint(s)))}
        <p className="pt-1 text-xs text-muted">{t('El comprador paga la tarifa del Hub. Si en una compra van más de {n} unidades, la caja cuenta como el tamaño siguiente.', { n: q.data.unitsPerSize })}</p>
      </div>
    </Card>
  );
}
