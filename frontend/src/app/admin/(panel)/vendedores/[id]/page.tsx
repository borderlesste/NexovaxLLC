'use client';
import { entityLabel } from '@/lib/entities';
import { countryName, t } from '@/lib/i18n';
import { cityLine } from '@/components/shop/geo-fields';
import Link from 'next/link';
import { use, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Ban, Check, Eye, ExternalLink, Landmark, RotateCcw, ShieldCheck, ShieldOff, X } from 'lucide-react';
import { SellerTrustBadges } from '@/components/shop/seller-trust';
import { PayoutDestination, PAYOUT_METHOD_NAMES } from '@/components/admin/payout-destination';
import { toast } from 'sonner';
import { ApiError, errorMessage, get, post } from '@/lib/api';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader, StatCard } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Dialog, Empty, ErrorBox, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Textarea } from '@/components/ui/input';
import { statusInfo } from '@/lib/status';
import { ReasonDialog } from '@/components/admin/reason-dialog';
import { SellerCommissionCard } from '@/components/admin/seller-commission-card';
import { SellerBalanceCard } from '@/components/admin/seller-balance-card';
import { SellerReserveCard } from '@/components/admin/seller-reserve-card';

export default function SellerAdminPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { isAdmin } = useAuth();
  const q = useQuery({ queryKey: ['admin-seller', id], queryFn: () => get(`/admin/sellers/${id}`) });
  const [dlg, setDlg] = useState<null | 'REJECT' | 'SUSPEND' | 'REJECT_VERIFICATION' | 'REVOKE_IDENTITY'>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<{ account: any; approve: boolean } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  if (q.isLoading) return <PageLoader />;
  if (queryFailed(q)) return q.error instanceof ApiError && q.error.status === 404 ? <ErrorBox message="Vendedor no encontrado." /> : <QueryError q={q} />;
  const { store, owner, finance, payoutAccounts, commission, history } = q.data;
  const act = async (action: string, r?: string) => {
    setBusy(action);
    try {
      await post(`/admin/sellers/${id}/action`, { action, reason: r || undefined });
      toast.success(t('Tienda actualizada.'));
      setDlg(null); setReason('');
      q.refetch();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const verify = async (accId: string, approve: boolean, why: string) => {
    try { await post(`/admin/payout-accounts/${accId}/verify`, { approve, reason: why || undefined }); toast.success(approve ? t('Método verificado.') : t('Método rechazado.')); q.refetch(); return true; } catch (e) { toast.error(errorMessage(e)); return false; }
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Vendedores'), href: '/admin/vendedores' }, { label: store.displayName }]} title={store.displayName} description={t('{a} · registrada el {b}', { a: store.legalName || t('Sin datos fiscales'), b: fmtDate(store.createdAt) })}
        actions={<>
          {store.status === 'ACTIVE' && <Button variant="secondary" asChild><Link href={`/tienda/${store.slug}`} target="_blank"><ExternalLink /> {t('Ver tienda')}</Link></Button>}
          {['PENDING_VERIFICATION', 'DRAFT', 'REJECTED'].includes(store.status) && <Button onClick={() => act('APPROVE')} loading={busy === 'APPROVE'}><Check /> {t('Aprobar tienda')}</Button>}
          {['PENDING_VERIFICATION', 'DRAFT'].includes(store.status) && <Button variant="danger" onClick={() => setDlg('REJECT')}><X /> {t('Rechazar')}</Button>}
          {store.status === 'ACTIVE' && store.verificationStatus !== 'VERIFIED' && store.legalName && <Button onClick={() => act('VERIFY')} loading={busy === 'VERIFY'}><ShieldCheck /> {t('Verificar datos fiscales')}</Button>}
          {store.status === 'ACTIVE' && store.verificationStatus !== 'VERIFIED' && store.verificationStatus !== 'FAILED' && store.legalName && <Button variant="danger" onClick={() => setDlg('REJECT_VERIFICATION')}><X /> {t('Rechazar verificación')}</Button>}
          {store.identityVerifiedAt && isAdmin && <Button variant="danger" onClick={() => setDlg('REVOKE_IDENTITY')}><ShieldOff /> {t('Retirar identidad verificada')}</Button>}
          {store.status === 'ACTIVE' && <Button variant="danger" onClick={() => setDlg('SUSPEND')}><Ban /> {t('Suspender')}</Button>}
          {store.status === 'SUSPENDED' && <Button onClick={() => act('REACTIVATE')} loading={busy === 'REACTIVATE'}><RotateCcw /> {t('Reactivar')}</Button>}
        </>} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Estado')} value={<StatusBadge status={store.status} className="text-sm" />} />
        {finance && <>
          <StatCard label={t('Ventas (12 meses)')} value={money(finance.period.gross)} />
          <StatCard label={t('Saldo disponible')} value={money(finance.balances.available)} tone={Number(finance.balances.receivable) > 0 ? 'red' : 'brand'}
            hint={[t('Pendiente: {a}', { a: money(finance.balances.pending) }), Number(finance.balances.receivable) > 0 ? t('Saldo a deber: {a}', { a: money(finance.balances.receivable) }) : ''].filter(Boolean).join(' · ')} />
          <StatCard label={t('Comisión generada')} value={money(finance.period.commission)} />
        </>}
      </div>
      <div className={`mt-5 grid gap-5 ${payoutAccounts ? 'xl:grid-cols-2' : ''}`}>
        <Card>
          <CardHeader title={t('Propietario y tienda')} />
          <dl className="grid grid-cols-1 gap-3 p-5 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">{t('Propietario')}</dt><dd className="font-semibold">{owner.name}</dd></div>
            <div><dt className="text-muted">{t('Correo')}</dt><dd className="font-semibold">{owner.email}</dd></div>
            <div><dt className="text-muted">{t('Teléfono')}</dt><dd className="font-semibold">{owner.phone ?? store.supportPhone ?? '—'}</dd></div>
            <div><dt className="text-muted">{t('Tipo de entidad')}</dt><dd className="font-semibold">{entityLabel(store.entityType)}{store.countryCode ? ` · ${countryName(store.countryCode)}` : ''}</dd></div>
            <div><dt className="text-muted">{t('Datos fiscales (revisión interna)')}</dt><dd><StatusBadge status={store.verificationStatus === 'VERIFIED' ? 'VERIFIED' : store.verificationStatus === 'FAILED' ? 'FAILED' : 'PENDING'} /></dd></div>
            <div className="sm:col-span-2"><dt className="text-muted">{t('Insignias públicas')}</dt><dd className="mt-1"><SellerTrustBadges trust={store.trust} />
              {!store.identityVerifiedAt && <p className="mt-1 text-xs text-muted">{t('«Identidad verificada» se concede al aprobar una solicitud con documentos en')}{' '}<Link href="/admin/identidad" className="font-semibold text-brand-700">{t('Verificación de identidad')}</Link>.</p>}
              {store.identityVerifiedAt && <p className="mt-1 text-xs text-muted">{t('Identidad verificada el {d} con {m}.', { d: fmtDate(store.identityVerifiedAt), m: store.identityVerificationMethod === 'GOVERNMENT_ID' ? t('un documento de identidad oficial') : t('un registro oficial de empresas') })}</p>}</dd></div>
            {(q.data.locations?.length ?? 0) > 1 ? (
              <div className="sm:col-span-2" data-seller-locations><dt className="text-muted">{t('Direcciones de la tienda')}</dt><dd><ul className="mt-1 space-y-1">
                {q.data.locations.map((l: any) => <li key={l.id}><b>{l.label}</b>{l.main && <> <Badge tone="violet">{t('Principal')}</Badge></>}<span className="block text-xs text-muted">{l.line1} · {cityLine(l)}</span></li>)}
              </ul></dd></div>
            ) : <div><dt className="text-muted">{t('Despacho')}</dt><dd className="font-semibold">{store.shipFrom ? `${store.shipFrom.line1} · ${cityLine(store.shipFrom)}` : '—'}</dd></div>}
            {store.shortDescription && <div className="sm:col-span-2"><dt className="text-muted">{t('Descripción')}</dt><dd>{store.shortDescription}</dd></div>}
          </dl>
        </Card>
        {payoutAccounts && <Card>
          <CardHeader icon={<Landmark />} title={t('Métodos de cobro')} subtitle={t('Verifica las cuentas antes de habilitar retiros.')} />
          {payoutAccounts.length ? (
            <ul className="divide-y divide-line">
              {payoutAccounts.map((a: any) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                  <div className="flex-1"><b>{a.label}</b> {a.last4 && <span className="text-muted">**** {a.last4}</span>}<p className="text-xs text-muted">{a.metadata?.holder_name} · {t(PAYOUT_METHOD_NAMES[a.methodCode] ?? a.methodCode)} · {a.metadata?.currency}</p></div>
                  {isAdmin && <Button size="sm" variant="ghost" onClick={() => setShown(shown === a.id ? null : a.id)}><Eye /> {shown === a.id ? t('Ocultar datos') : t('Ver datos')}</Button>}
                  {a.verificationStatus === 'VERIFIED' ? <Badge tone="green"><ShieldCheck className="size-3" /> {t('Verificado')}</Badge> : a.verificationStatus === 'FAILED' ? <Badge tone="red">{t('Rechazado')}</Badge> : isAdmin ? (
                    <span className="flex gap-1"><Button size="sm" onClick={() => setReview({ account: a, approve: true })}><Check /> {t('Verificar')}</Button><Button size="sm" variant="danger" onClick={() => setReview({ account: a, approve: false })} aria-label={t('Rechazar')} title={t('Rechazar')}><X /></Button></span>
                  ) : <Badge tone="amber">{t('Pendiente')}</Badge>}
                  {shown === a.id && <div className="w-full"><PayoutDestination accountId={a.id} /></div>}
                </li>
              ))}
            </ul>
          ) : <Empty title={t('Sin métodos de cobro registrados')} />}
        </Card>}
      </div>
      {finance && isAdmin && <SellerBalanceCard sellerId={id} onChanged={() => q.refetch()} />}
      {finance && isAdmin && <SellerReserveCard sellerId={id} onChanged={() => q.refetch()} />}
      {commission && <SellerCommissionCard sellerId={id} data={commission} onChanged={() => q.refetch()} />}
      <Card className="mt-5">
        <CardHeader title={t('Historial de estado')} />
        {history.length ? (
          <ul className="divide-y divide-line text-sm">{history.map((h: any, i: number) => (
            <li key={i} className="flex flex-wrap items-center gap-3 px-5 py-3"><span className="text-muted">{fmtDateTime(h.created_at)}</span><span>{statusInfo(h.from_status)[0]} → <b>{statusInfo(h.to_status)[0]}</b></span><span className="text-muted">{h.reason}</span></li>
          ))}</ul>
        ) : <Empty title={t('Sin cambios registrados')} />}
      </Card>
      <Dialog open={!!dlg} onOpenChange={(o) => !o && setDlg(null)} title={dlg === 'REJECT' ? t('Rechazar solicitud') : dlg === 'REJECT_VERIFICATION' ? t('Rechazar verificación') : dlg === 'REVOKE_IDENTITY' ? t('Retirar identidad verificada') : t('Suspender tienda')} description={dlg === 'REJECT_VERIFICATION' || dlg === 'REVOKE_IDENTITY' ? t('El motivo queda registrado en la auditoría.') : t('El motivo se registra en el historial.')}
        footer={<><Button variant="secondary" onClick={() => setDlg(null)}>{t('Cancelar')}</Button><Button variant="dangerSolid" onClick={() => act(dlg!, reason)} loading={!!busy} disabled={!reason.trim()}>{t('Confirmar')}</Button></>}>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Motivo…')} maxLength={300} />
        {dlg === 'SUSPEND' && <p className="mt-2 text-xs text-muted">{t('Los productos publicados de la tienda quedarán pausados.')}</p>}
        {dlg === 'REVOKE_IDENTITY' && <p className="mt-2 text-xs text-muted">{t('La insignia «Identidad verificada» deja de mostrarse en la tienda y sus productos.')}</p>}
      </Dialog>
      {review && (
        <ReasonDialog title={review.approve ? t('Verificar método de cobro') : t('Rechazar método de cobro')} description={[review.account.label, review.account.last4 && `**** ${review.account.last4}`].filter(Boolean).join(' ')}
          confirmLabel={review.approve ? t('Verificar') : t('Rechazar')} reason={review.approve ? 'none' : 'required'} danger={!review.approve}
          onClose={() => setReview(null)} onConfirm={(why) => verify(review.account.id, review.approve, why)}>
          <p className="mb-3 text-sm text-muted">{review.approve ? t('La tienda podrá pedir retiros a esta cuenta. Comprueba antes el titular y los datos.') : t('La tienda verá el motivo y tendrá que agregar el método de nuevo.')}</p>
        </ReasonDialog>
      )}
    </>
  );
}
