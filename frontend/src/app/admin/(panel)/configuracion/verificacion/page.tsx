'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ErrorBox, PageLoader } from '@/components/ui/misc';
import { ENVIRONMENT_LABEL, PAYMENT_METHOD_LABEL, READINESS_AREA, READINESS_CHECK } from '@/components/admin/readiness-labels';

const ORDER = ['PAYMENTS', 'PAYOUTS', 'COMMISSIONS', 'SHIPPING', 'EMAIL', 'SECURITY', 'OPERATIONS'];

/**
 * Admin → Configuración → Verificación de producción: everything the marketplace needs to take and pay out real
 * money, checked by the API on start-up, every hour and on demand. Admins also get a bell notice and the team a
 * Sentry alert when something blocks real operations.
 */
export default function ReadinessPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-readiness'], queryFn: () => get('/admin/readiness') });
  const [busy, setBusy] = useState(false);
  const r = q.data;
  const rerun = async () => {
    setBusy(true);
    try {
      qc.setQueryData(['admin-readiness'], await post('/admin/readiness/run', {}));
      toast.success(t('Verificación actualizada.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const params = (p: Record<string, string> = {}) => ({
    ...p,
    environment: p.environment ? t(ENVIRONMENT_LABEL[p.environment] ?? p.environment) : '',
    methods: p.methods ? p.methods.split(', ').map((m) => t(PAYMENT_METHOD_LABEL[m] ?? m)).join(', ') : '',
  });
  return (
    <>
      <PageHeader crumbs={[{ label: t('Ajustes') }, { label: t('Configuración'), href: '/admin/configuracion' }, { label: t('Verificación de producción') }]} title={t('Verificación de producción')}
        description={t('Comprueba que existe todo lo necesario para cobrar y pagar dinero real. Se revisa sola al arrancar el servidor y cada hora; si algo falla, recibes un aviso.')}
        actions={<Button variant="secondary" onClick={rerun} loading={busy}><RefreshCw /> {t('Comprobar de nuevo')}</Button>} />
      {q.isLoading ? <PageLoader /> : q.error || !r ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="grid gap-5">
          <Card className={r.ok ? 'border-emerald-200' : 'border-red-200'}>
            <div className="flex flex-wrap items-center gap-3 p-5">
              {r.ok ? <CheckCircle2 className="size-7 text-emerald-600" /> : <XCircle className="size-7 text-red-600" />}
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{r.ok ? t('Todo listo para operar.') : t('{n} problema(s) bloquean operaciones.', { n: r.errors })}</p>
                <p className="text-sm text-muted">{t('Revisado el {d}', { d: fmtDateTime(r.checkedAt) })}{r.warnings ? ` · ${t('{n} aviso(s)', { n: r.warnings })}` : ''}</p>
              </div>
              <Badge tone={r.live ? 'green' : 'amber'}>{r.live ? t('Cobrando dinero real') : t('Modo de prueba')}</Badge>
            </div>
          </Card>
          {ORDER.filter((a) => r.checks.some((c: any) => c.area === a)).map((area) => (
            <Card key={area}>
              <CardHeader title={t(READINESS_AREA[area] ?? area)} />
              <ul className="divide-y divide-line">{r.checks.filter((c: any) => c.area === area).map((c: any, i: number) => {
                const L = READINESS_CHECK[c.code];
                const p = params(c.params);
                return (
                  <li key={`${c.code}-${i}`} className="flex items-start gap-3 px-5 py-3 text-sm">
                    {c.status === 'OK' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : c.status === 'ERROR' ? <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />}
                    <div className="min-w-0">
                      <p className="font-semibold">{L ? t(L.title, p) : c.code}</p>
                      {L && <p className={c.status === 'OK' ? 'text-muted' : c.status === 'ERROR' ? 'text-red-700' : 'text-amber-700'}>{t(c.status === 'OK' ? L.ok : L.fail, p)}</p>}
                      {L && c.status !== 'OK' && <p className="mt-1 text-xs text-muted">{t('Cómo resolverlo:')} {t(L.fix, p)}</p>}
                    </div>
                  </li>
                );
              })}</ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
