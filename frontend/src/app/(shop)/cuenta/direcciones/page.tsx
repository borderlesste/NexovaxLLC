'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Home, MapPin, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PagedList } from '@/components/ui/paged-list';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { cityLine } from '@/components/shop/geo-fields';
import { AddressDialog, type Address } from '@/components/shop/address-form';
import { useSellerStatsRows } from '@/lib/config';
import { t } from '@/lib/i18n';

export default function AddressesPage() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().accountListRows;
  const q = useQuery({ queryKey: ['addresses'], queryFn: () => get<Address[]>('/me/addresses') });
  const [dlg, setDlg] = useState<{ open: boolean; address?: Address | null }>({ open: false });
  const remove = async (id: string) => {
    if (!confirm(t('¿Eliminar esta dirección?'))) return;
    try {
      await del(`/me/addresses/${id}`);
      qc.invalidateQueries({ queryKey: ['addresses'] });
      toast.success(t('Dirección eliminada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  if (q.isLoading) return <PageLoader />;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-3xl font-extrabold">{t('Direcciones')}</h1><p className="text-muted">{t('Administra dónde recibes tus pedidos.')}</p></div>
        <Button onClick={() => setDlg({ open: true, address: null })}><Plus /> {t('Agregar dirección')}</Button>
      </div>
      {queryFailed(q) ? <div className="card mt-6"><QueryError q={q} /></div> : !q.data?.length ? (
        <div className="card mt-6"><Empty icon={<MapPin />} title={t('No tienes direcciones guardadas')} action={<Button onClick={() => setDlg({ open: true, address: null })}>{t('Agregar dirección')}</Button>} /></div>
      ) : (
        <div className="mt-6"><PagedList always items={q.data} pageSize={pageSize} label="direcciones" className="grid grid-cols-1 gap-4 pb-4 md:grid-cols-2">{(page) => page.map((a) => (
            <div key={a.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <p className="flex items-center gap-2 font-bold"><Home className="size-4 text-brand-600" /> {a.label ?? t('Dirección')}</p>
                {a.isDefaultShipping && <Badge>{t('Predeterminada')}</Badge>}
              </div>
              <p className="mt-2 text-sm font-semibold">{a.recipientName}</p>
              <p className="text-sm text-muted">{a.line1}{a.line2 ? `, ${a.line2}` : ''}</p>
              <p className="text-sm text-muted">{cityLine(a)}</p>
              {a.phone && <p className="text-sm text-muted">{a.phone}</p>}
              <div className="mt-4 flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setDlg({ open: true, address: a })}><Pencil /> {t('Editar')}</Button>
                <Button size="sm" variant="danger" onClick={() => remove(a.id)}><Trash2 /> {t('Eliminar')}</Button>
              </div>
            </div>
          ))}</PagedList></div>
      )}
      {dlg.open && <AddressDialog open onOpenChange={(o) => setDlg({ open: o })} address={dlg.address} onSaved={() => qc.invalidateQueries({ queryKey: ['addresses'] })} />}
    </div>
  );
}
