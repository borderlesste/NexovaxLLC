'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Wallet } from 'lucide-react';
import { get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn, fmtDate, money } from '@/lib/utils';
import { HUB_DEBT_KINDS, hubClaimLabel, hubEarningState, hubMovementLabel, type HubEarning, type HubMovement } from '@/lib/hubs';
import { payoutMethodLabel } from '@/lib/payout-profile';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/misc';
import { PagedList } from '@/components/ui/paged-list';
import { useSellerStatsRows } from '@/lib/config';

/** What each package left to the Hub. `admin`: links to the package. */
export function HubEarnings({ rows, currency, admin }: { rows: HubEarning[]; currency: string; admin?: boolean }) {
  const size = useSellerStatsRows();
  if (!rows.length) return <Empty icon={<Wallet />} title={t('Todavía no hay ganancias')} description={t('Aparecen cuando se entrega un paquete.')} />;
  return (
    <PagedList always items={rows} pageSize={admin ? size.adminListRows : size.accountListRows} label="ganancias">{(page) => <ul className="divide-y divide-line" data-hub-earnings>
      {page.map((e) => {
        const [label, tone] = hubEarningState(e.state);
        const detail = e.state === 'BLOCKED' ? hubClaimLabel(e.claim) : e.state === 'HELD' ? t('Se libera el {d}', { d: fmtDate(e.availableAt) }) : '';
        return (
          <li key={e.packageId} className="flex items-start gap-3 px-5 py-3 text-sm" data-hub-earning={e.state}>
            <div className="min-w-0 flex-1">
              <p className="font-mono font-bold tracking-wider">{admin ? <Link href={`/admin/hubs/paquetes/${e.packageId}`} className="text-brand-700 hover:underline">{e.boxCode}</Link> : e.boxCode}</p>
              <p className="text-xs text-muted">{fmtDate(e.at)} · {e.delivered ? t('Entregado') : t('No lo retiraron')} · {t('Tarifa: {a}', { a: money(e.fee, currency) })}</p>
              {detail && <p className="text-xs text-muted">{detail}</p>}
            </div>
            <div className="shrink-0 text-right"><p className="mb-1 font-bold">{money(e.amount, currency)}</p><Badge tone={tone}>{label}</Badge></div>
          </li>
        );
      })}
    </ul>}</PagedList>
  );
}

/** Payments and debts. */
export function HubMovements({ rows, currency, admin }: { rows: HubMovement[]; currency: string; admin?: boolean }) {
  const size = useSellerStatsRows();
  if (!rows.length) return <Empty icon={<Wallet />} title={t('Todavía no hay pagos')} />;
  return (
    <PagedList always items={rows} pageSize={admin ? size.adminListRows : size.accountListRows} label="movimientos">{(page) => <ul className="divide-y divide-line" data-hub-movements>
      {page.map((m) => (
        <li key={m.id} className="flex items-start gap-3 px-5 py-3 text-sm" data-hub-movement={m.kind}>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{hubMovementLabel(m.kind)}{m.boxCode && <span className="font-mono font-normal text-muted"> · {m.boxCode}</span>}</p>
            <p className="break-words text-xs text-muted">{[m.number, fmtDate(m.at), m.method && payoutMethodLabel(m.method), m.destination, m.reference && t('Ref. {r}', { r: m.reference }), m.by].filter(Boolean).join(' · ')}</p>
            {m.note && <p className="text-xs text-muted">«{m.note}»</p>}
          </div>
          <p className={cn('shrink-0 font-bold', HUB_DEBT_KINDS.includes(m.kind) && 'text-red-600')}>{money(m.amount, currency)}</p>
        </li>
      ))}
    </ul>}</PagedList>
  );
}

/** Mi cuenta → Punto Hub: way in to what the Hub earns. Nothing while the API or its tables are older than the site. */
export function HubMoneyLink() {
  const d = useQuery({ queryKey: ['my-hub-money'], queryFn: () => get('/me/hub/money'), retry: false }).data;
  if (!d?.ready) return null;
  return <Button variant="secondary" asChild><Link href="/cuenta/hub/cobros" data-hub-money-open><Wallet /> {t('Cobros')}: {money(d.balance.payable, d.balance.currency)} <ChevronRight /></Link></Button>;
}
