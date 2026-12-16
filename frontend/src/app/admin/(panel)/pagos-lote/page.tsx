'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Layers } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, put } from '@/lib/api';
import { t } from '@/lib/i18n';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Button } from '@/components/ui/button';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { PayoutBatchSettingsCard } from '@/components/admin/payout-batch-settings';

const KEY = 'finance.payout_batches';

/**
 * Admin → Pagos por lote: setting finance.payout_batches (batch limits and the company data for bank files).
 * Saved through PUT /admin/settings like the rest of the settings; the API requires administrator role and,
 * for this setting, the second factor (aal2).
 */
export default function PayoutBatchesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get('/admin/settings') });
  const saved = q.data?.settings?.[KEY];
  const [v, setV] = useState<any>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) setV(structuredClone(q.data.settings[KEY] ?? null)); }, [q.data]);
  const dirty = v !== undefined && JSON.stringify(v) !== JSON.stringify(saved ?? null);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  // The first read failed (after the client's retries): show the error with a retry instead of an endless spinner.
  if (q.isError && !q.isFetching && v === undefined) return <div className="card p-6"><ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /></div>;
  if (v === undefined) return <PageLoader />;
  const reset = () => setV(structuredClone(saved ?? null));
  const save = async () => {
    setBusy(true);
    try {
      const r = await put('/admin/settings', { settings: { [KEY]: v } });
      qc.setQueryData(['admin-settings'], r);
      toast.success(t('Configuración guardada. Cada cambio queda versionado y auditado.'));
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel de administración') }, { label: t('Pagos por lote') }]} title={t('Pagos por lote')}
        description={t('Cómo se agrupan los retiros de las tiendas en lotes y los datos de tu empresa para los archivos del banco o PayPal.')}
        actions={<><Button variant="ghost" asChild><Link href="/admin/finanzas/lotes"><Layers /> {t('Ver los lotes')}</Link></Button><Button variant="secondary" onClick={reset} disabled={!dirty}>{t('Cancelar')}</Button><Button onClick={save} loading={busy} disabled={!dirty}><Check /> {t('Guardar cambios')}</Button></>} />
      <PayoutBatchSettingsCard value={v} onChange={setV} />
      {dirty && (
        <div className="sticky bottom-4 z-30 mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 shadow-lg" role="status">
          <span className="text-sm font-semibold text-amber-800">{t('Tienes cambios sin guardar. Si sales de la página se pierden.')}</span>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={reset}>{t('Descartar')}</Button>
            <Button size="sm" onClick={save} loading={busy}><Check /> {t('Guardar cambios')}</Button>
          </span>
        </div>
      )}
    </>
  );
}
