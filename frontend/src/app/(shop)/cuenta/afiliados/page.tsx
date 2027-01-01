'use client';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Handshake, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { get } from '@/lib/api';
import { useSellerStatsRows } from '@/lib/config';
import { fmtDate, money } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PagedList } from '@/components/ui/paged-list';
import { Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { PayoutProfileForm } from '@/components/account/payout-profile-form';
import { affiliateUrl } from '@/lib/affiliates';

const STATUS: Record<string, [string, 'amber' | 'green' | 'blue' | 'gray']> = {
  PENDING: ['Pendiente', 'amber'], AVAILABLE: ['Disponible', 'blue'], PAID: ['Pagada', 'green'], REVERSED: ['Revertida', 'gray'],
};

export default function AffiliatePage() {
  const qc = useQueryClient();
  const pageSize = useSellerStatsRows().accountListRows;
  const q = useQuery({ queryKey: ['my-affiliates'], queryFn: () => get<any>('/me/affiliates') });
  if (queryFailed(q)) return <QueryError q={q} />;
  if (q.isLoading || !q.data) return <PageLoader />;
  const d = q.data;
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success(t('Enlace copiado.')));
  return (
    <div data-affiliate-dashboard>
      <h1 className="text-3xl font-extrabold">{t('Afiliados')}</h1>
      <p className="text-muted">{t('Recomienda productos con tu enlace y gana una comisión por cada compra. La paga la tienda; la plataforma te la transfiere.')}</p>
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="card p-5"><p className="text-sm text-muted">{t('Pendiente')}</p><p className="mt-1 text-2xl font-extrabold" data-aff-pending>{money(d.balances.pending)}</p><p className="text-xs text-muted">{t('Hasta la entrega y el plazo de devolución')}</p></div>
        <div className="card p-5"><p className="text-sm text-muted">{t('Disponible para cobrar')}</p><p className="mt-1 text-2xl font-extrabold text-brand-700" data-aff-available>{money(d.balances.available)}</p><p className="text-xs text-muted" data-aff-minimum>{!d.payoutMinimum ? t('Te lo pagamos a tu método de cobro')
          : Number(d.balances.available) >= Number(d.payoutMinimum) ? t('Llegaste al mínimo de {a}: te lo pagamos a tu método de cobro.', { a: money(d.payoutMinimum) })
          : t('Te pagamos desde {a}. Te faltan {b}; lo que tienes se sigue acumulando.', { a: money(d.payoutMinimum), b: money(Number(d.payoutMinimum) - Number(d.balances.available)) })}</p></div>
        <div className="card p-5"><p className="text-sm text-muted">{t('Cobrado')}</p><p className="mt-1 text-2xl font-extrabold text-emerald-700">{money(d.balances.paid)}</p></div>
      </div>

      <div className="card mt-6">
        <div className="border-b border-line p-5"><p className="flex items-center gap-2 font-bold"><Handshake className="size-5 text-brand-600" /> {t('Mis enlaces')}</p><p className="text-sm text-muted">{t('Obtén un enlace desde la página de cualquier producto con programa de afiliados.')}</p></div>
        {d.links.length ? (
          <PagedList always items={d.links as any[]} pageSize={pageSize} label="enlaces">{(page) => <ul className="divide-y divide-line">
            {page.map((l) => (
              <li key={l.code} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm" data-aff-link>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold"><Link href={`/tienda/${l.slug}`} className="hover:text-brand-700">{l.store}</Link> {!l.active && <Badge tone="gray">{t('Pausado')}</Badge>}</p>
                  <p className="truncate text-muted">{affiliateUrl(`/tienda/${l.slug}`, l.code)}</p>
                  <p className="text-xs text-muted">{t('{r} % de comisión · enlace válido {d} días · {v} visitas · {o} pedidos', { r: l.ratePercent ?? '—', d: l.windowDays, v: l.visitors, o: l.orders })}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => copy(affiliateUrl(`/tienda/${l.slug}`, l.code))}><Copy /> {t('Copiar enlace')}</Button>
              </li>
            ))}
          </ul>}</PagedList>
        ) : <Empty icon={<Handshake />} title={t('Aún no tienes enlaces')} description={t('Busca productos con «Gana recomendando» y genera tu enlace.')} />}
      </div>

      <div className="card mt-6">
        <div className="border-b border-line p-5 font-bold">{t('Comisiones')}</div>
        {d.earnings.length ? (
          <PagedList always items={d.earnings as any[]} pageSize={pageSize} label="comisiones" className="overflow-x-auto">{(page) => <table className="w-full min-w-[620px] text-sm [&_:is(th,td):not(:first-child)]:px-3 [&_:is(th,td):last-child]:pr-5!" data-aff-earnings>
              <thead className="bg-surface text-left text-xs text-muted"><tr><th className="px-5 py-2.5">{t('Fecha')}</th><th>{t('Tienda')}</th><th>{t('Producto')}</th><th>{t('Comisión')}</th><th>{t('Estado')}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {page.map((e) => (
                  <tr key={e.id}>
                    <td className="px-5 py-3 text-muted">{fmtDate(e.createdAt)}</td>
                    <td>{e.store}</td>
                    <td className="max-w-[220px] truncate">{e.product}</td>
                    <td className="font-semibold">{money(e.amount, e.currency)}{Number(e.reversed) > 0 && <span className="block text-xs font-normal text-muted">{t('Revertido: {a}', { a: money(e.reversed, e.currency) })}</span>}</td>
                    <td><Badge tone={STATUS[e.status]?.[1] ?? 'gray'}>{t(STATUS[e.status]?.[0] ?? e.status)}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>}</PagedList>
        ) : <Empty icon={<Wallet />} title={t('Todavía no tienes comisiones')} />}
      </div>

      <div className="mt-6"><PayoutProfileForm profile={d.payoutProfile} description={t('Dónde te enviamos tus comisiones disponibles.')} onSaved={() => qc.invalidateQueries({ queryKey: ['my-affiliates'] })} /></div>
    </div>
  );
}
