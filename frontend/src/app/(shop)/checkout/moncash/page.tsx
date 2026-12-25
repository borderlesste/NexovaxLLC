'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, RefreshCw, Undo2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, errorMessage, get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { gourdes } from '@/lib/moncash';
import { Button } from '@/components/ui/button';
import { PageLoader } from '@/components/ui/misc';

interface Answer { checkoutId: string; status: 'PAID' | 'PENDING' | 'CLOSED' | 'TO_RETURN'; orderId: string | null }
/** While nothing has arrived, MonCash is asked this often and this many times before leaving it to the buyer. */
const EVERY_MS = 6_000;
const TIMES = 20;

/** MonCash sends the buyer back here. Only the answer of MonCash to our server says whether the purchase was paid. */
function MoncashReturn() {
  const { session, loading } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const params = useSearchParams();
  const transactionId = params.get('transactionId')?.replace(/\D/g, '').slice(0, 40) || undefined;
  const asked = useRef(0);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (!loading && !session) router.replace(`/auth/iniciar-sesion?next=${encodeURIComponent(`/checkout/moncash${transactionId ? `?transactionId=${transactionId}` : ''}`)}`);
  }, [loading, session, router, transactionId]);
  const q = useQuery({
    queryKey: ['moncash-return', transactionId ?? ''],
    queryFn: () => { asked.current++; return post<Answer>('/checkout/moncash/return', { transactionId }); },
    enabled: !!session, retry: false, gcTime: 0, staleTime: 0,
    refetchInterval: (x) => (asked.current < TIMES && (x.state.error ? !(x.state.error instanceof ApiError && x.state.error.status === 404) : x.state.data?.status === 'PENDING') ? EVERY_MS : false),
  });
  const r = q.data;
  const pending = r?.status === 'PENDING';
  const checkout = useQuery({ queryKey: ['checkout', r?.checkoutId], queryFn: () => get(`/checkout/${r!.checkoutId}`), enabled: pending });
  const action = checkout.data?.paymentAction;
  useEffect(() => {
    if (r?.status !== 'PAID') return;
    qc.invalidateQueries({ queryKey: ['cart'] });
    qc.invalidateQueries({ queryKey: ['me'] });
    router.replace(`/checkout/confirmacion/${r.checkoutId}`);
  }, [r, qc, router]);
  const other = async () => {
    setCancelling(true);
    try {
      const c = await post<{ status: string }>(`/checkout/${r!.checkoutId}/cancel`);
      if (c.status === 'PAID') return void q.refetch();
      router.push('/checkout');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  };
  if (loading || !session || q.isLoading || r?.status === 'PAID') return <PageLoader />;
  const none = q.error instanceof ApiError && q.error.status === 404;
  const waiting = !none && (!r || pending);
  const again = <Button variant={action?.payUrl ? 'outline' : 'primary'} disabled={q.isFetching} onClick={() => { asked.current = 0; void q.refetch(); }} data-moncash-check><RefreshCw className={q.isFetching ? 'animate-spin' : undefined} /> {t('Ya pagué, comprobar')}</Button>;
  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <div className="card p-6 text-center sm:p-8" data-moncash-return={none ? 'NONE' : r?.status ?? 'UNKNOWN'}>
        {waiting ? <Clock className="mx-auto size-16 text-amber-500" /> : r?.status === 'TO_RETURN' ? <Undo2 className="mx-auto size-16 text-amber-500" /> : <XCircle className="mx-auto size-16 text-red-500" />}
        <h1 className="mt-4 text-2xl font-extrabold sm:text-3xl">
          {waiting ? t('Todavía no vemos tu pago') : none ? t('No encontramos ningún pago de MonCash') : r?.status === 'TO_RETURN' ? t('Te devolveremos tu dinero') : t('Esta compra ya se cerró')}
        </h1>
        <p className="mt-2 text-muted" role="status">
          {waiting
            ? q.error ? t('MonCash no respondió. Si ya pagaste, tu pedido se confirmará solo en unos minutos.') : t('Si ya pagaste, espera un momento: tu pedido se confirma en cuanto MonCash nos responda.')
            : none ? t('Si acabas de pagar, revisa que entraste con la misma cuenta con la que hiciste la compra.')
              : r?.status === 'TO_RETURN' ? t('Tu pago de MonCash llegó cuando la compra ya estaba cerrada, así que no se creó el pedido. Te enviaremos el dinero a tu cuenta de MonCash y te avisaremos.')
                : t('Pasó el tiempo para pagarla y no se te cobró. Tus productos siguen en el carrito.')}
        </p>
        {waiting && action?.charge && <p className="mt-4 text-2xl font-extrabold">{gourdes(action.charge.amount)}</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {waiting ? (
            <>
              {action?.payUrl && <Button asChild><a href={action.payUrl} data-moncash-open>{t('Pagar en MonCash')}</a></Button>}
              {again}
              {r && <Button variant="ghost" loading={cancelling} onClick={other} data-moncash-cancel>{t('Elegir otro método de pago')}</Button>}
            </>
          ) : (
            <>
              <Button asChild><Link href="/carrito">{t('Volver al carrito')}</Link></Button>
              <Button variant="outline" asChild><Link href="/cuenta/pedidos">{t('Ir a mis pedidos')}</Link></Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function MoncashReturnPage() {
  return <Suspense fallback={<PageLoader />}><MoncashReturn /></Suspense>;
}
