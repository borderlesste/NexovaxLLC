'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronLeft, Package, Receipt, Wallet } from 'lucide-react';
import { ApiError, errorMessage, get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { money, num } from '@/lib/utils';
import { PayoutProfileForm } from '@/components/account/payout-profile-form';
import { HubEarnings, HubMovements } from '@/components/hubs/hub-money';
import { Card, CardHeader } from '@/components/ui/card';
import { Empty, ErrorBox, PageLoader } from '@/components/ui/misc';

const Stat = ({ label, value, hint, name }: { label: string; value: string; hint: string; name: string }) => (
  <div className="card p-5" data-hub-stat={name}><p className="text-sm text-muted">{label}</p><p className="mt-1 text-2xl font-extrabold">{value}</p><p className="mt-1 text-xs text-muted">{hint}</p></div>
);

/** Mi cuenta → Punto Hub → Cobros: what the Hub earns, when it is paid, what it owes and where the money goes. */
export default function MyHubMoneyPage() {
  const q = useQuery({ queryKey: ['my-hub-money'], queryFn: () => get('/me/hub/money'), retry: false });
  const back = <Link href="/cuenta/hub" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700"><ChevronLeft className="size-4" /> {t('Punto Hub')}</Link>;
  if (q.isLoading) return <PageLoader />;
  const d = q.data;
  if (!d?.ready)
    return (
      <div className="space-y-4">{back}
        <h1 className="text-3xl font-extrabold">{t('Cobros de tu Hub')}</h1>
        {d || (q.error instanceof ApiError && [404, 503].includes(q.error.status))
          ? <Card><Empty icon={<Wallet />} title={t('Todavía no tienes cobros')} description={t('Aquí verás lo que gana tu Hub cuando empiece a entregar paquetes.')} /></Card>
          : <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />}
      </div>
    );
  const { hub, terms, balance: b } = d;
  const m = (v: string | number) => money(v, b.currency);
  const closed = hub.status === 'CLOSED';
  const missing = Number(b.minimum) - Number(b.payable);
  return (
    <div className="space-y-5" data-hub-money>
      {back}
      <div>
        <h1 className="text-3xl font-extrabold">{t('Cobros de tu Hub')}</h1>
        <p className="text-muted">{t('{name}: ganas el {n} % de la tarifa de cada paquete que entregas.', { name: hub.name, n: num(terms.hubSharePercent) })}</p>
      </div>
      {Number(b.debt) > 0 && <p className="flex gap-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-800" data-hub-debt><AlertTriangle className="size-4 shrink-0" /> <span><b>{t('Tu Hub debe {a}.', { a: m(b.debt) })}</b> {t('Es el valor de paquetes que se perdieron o se dañaron en tu punto. Lo descontamos de lo que vayas ganando.')}</span></p>}
      {Number(b.blocked) > 0 && <p className="flex gap-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-800" data-hub-blocked><AlertTriangle className="size-4 shrink-0" /> {t('{a} están detenidos por reclamos abiertos. Se liberan cuando el reclamo se cierre.', { a: m(b.blocked) })}</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat name="payable" label={t('Disponible para cobrar')} value={m(b.payable)} hint={
          !d.payoutProfile ? t('Indica abajo cómo quieres cobrar.')
          : b.canPay ? t('Te lo pagamos a tu método de cobro.')
          : missing > 0 ? t('Te pagamos desde {a}. Te faltan {b}; lo que tienes se sigue acumulando.', { a: m(b.minimum), b: m(missing) })
          : t('Te lo pagamos a tu método de cobro.')} />
        <Stat name="held" label={t('En espera')} value={m(b.held)} hint={terms.holdDays ? t('Se libera {n} días después de cada entrega, si no hay reclamos.', { n: terms.holdDays }) : t('Se libera con cada entrega, si no hay reclamos.')} />
        <Stat name="guarantee" label={t('Garantía')} value={m(b.guarantee)} hint={closed ? t('Tu Hub está cerrado: ya no guardamos garantía.') : t('Guardamos el {n} % de lo que ganas hasta llegar a {a}. Te lo devolvemos al cerrar tu Hub.', { n: num(terms.guaranteePercent), a: m(terms.guaranteeAmount) })} />
        <Stat name="paid" label={t('Cobrado')} value={m(b.paid)} hint={t('Todo lo que ya te pagamos.')} />
      </div>
      <PayoutProfileForm profile={d.payoutProfile} description={t('Dónde te enviamos lo que gana tu Hub. Si también eres afiliado, es el mismo método.')} onSaved={() => q.refetch()} />
      <div className="grid gap-5 xl:grid-cols-2">
        <Card><CardHeader icon={<Package />} title={t('Ganancias por paquete')} /><HubEarnings rows={d.earnings} currency={b.currency} /></Card>
        <Card><CardHeader icon={<Receipt />} title={t('Pagos y descuentos')} /><HubMovements rows={d.movements} currency={b.currency} /></Card>
      </div>
    </div>
  );
}
