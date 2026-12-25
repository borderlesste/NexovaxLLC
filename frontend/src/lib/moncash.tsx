'use client';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import { usePublicConfig } from './config';
import { getIntlLocale, t } from './i18n';
import { num } from './utils';

/** «6,562 HTG»: MonCash only works with gourdes. Cents are written only when there are some. */
export function gourdes(v: number | string) {
  const n = Number(v);
  const digits = Number.isInteger(n) ? 0 : 2;
  return `${new Intl.NumberFormat(getIntlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)}\u00a0HTG`;
}

/** Haitian phone accounts people can be paid in. */
export const HAITI_WALLETS: Record<string, { label: string; account: string; hint: string }> = {
  MONCASH: { label: 'MonCash', account: 'Teléfono de tu cuenta MonCash', hint: 'Solo para cuentas de Haití. Recibes el valor en gourdes.' },
  NATCASH: { label: 'NatCash', account: 'Teléfono de tu cuenta NatCash', hint: 'Solo para cuentas de Haití. Recibes el valor en gourdes.' },
};

/** The ones open now, and the one the person already uses. */
export function useHaitiWallets(current?: string | null) {
  const open = usePublicConfig()?.mobileWallets ?? [];
  return Object.fromEntries(Object.entries(HAITI_WALLETS).filter(([k]) => open.includes(k) || k === current));
}

/** Payment method of an order, as people read it. */
export function paymentLabel(payment: any) {
  if (!payment?.method) return payment?.status === 'PAID' ? t('Pagado') : t('Pendiente');
  if (payment.method === 'BANK_TRANSFER') return t('Transferencia bancaria');
  if (payment.method === 'PAYPAL') return 'PayPal';
  if (payment.method === 'MONCASH') return payment.amountHtg ? `MonCash · ${gourdes(payment.amountHtg)}` : 'MonCash';
  return payment.brand ? `${payment.brand} •••• ${payment.last4}` : t('Tarjeta');
}

export interface MoncashStatus {
  ready: boolean; configured: boolean; usable: boolean; environment: 'TEST' | 'LIVE'; enabled: boolean;
  rate: { rate: string; market: string; at: string | null; provider: string | null } | null;
  toReturn: number; returnUrl: string; alertPath: string;
}
export const useMoncashStatus = (enabled = true) => useQuery({ queryKey: ['admin-moncash-status'], queryFn: () => get<MoncashStatus>('/admin/moncash/status'), enabled, staleTime: 60_000 });

/** Admin, paying to MonCash or NatCash: the balance is in the marketplace currency and what is sent is gourdes. */
export function GourdesToSend({ method, amount, currency }: { method?: string | null; amount: string | number; currency?: string }) {
  const base = usePublicConfig()?.currency;
  const on = !!HAITI_WALLETS[method ?? ''];
  const q = useMoncashStatus(on);
  if (!on || !q.data || !base || (currency && currency !== base)) return null;
  const rate = q.data.rate?.market;
  return (
    <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-gourdes-to-send>
      {rate ? t('Envía {a}. Tasa de hoy: 1 {b} = {r} HTG.', { a: gourdes(Math.round(Number(amount) * Number(rate))), b: base, r: num(rate) }) : t('No hay una tasa vigente del gourde (HTG): actualízala en Admin → Monedas.')}
    </p>
  );
}

/** Admin, refunding a MonCash payment: what to send back, to whom. */
export function MoncashRefundNote({ phone, transactionId, amountHtg }: { phone: string | null; transactionId: string | null; amountHtg: string | null | undefined }) {
  return (
    <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-moncash-refund>
      <p>{t('Este pedido se pagó con MonCash, que no devuelve pagos desde aquí. Envía el dinero desde la cuenta MonCash de la empresa y escribe la referencia.')}</p>
      <dl className="mt-2 space-y-0.5">
        <div><dt className="inline">{t('Enviar')}: </dt><dd className="inline select-all font-bold">{amountHtg ? gourdes(amountHtg) : '—'}</dd></div>
        <div><dt className="inline">{t('Al teléfono')}: </dt><dd className="inline select-all font-bold">{phone ?? t('MonCash no dijo quién pagó: pídeselo al comprador.')}</dd></div>
        {transactionId && <div><dt className="inline">{t('Transacción del pago')}: </dt><dd className="inline select-all font-mono">{transactionId}</dd></div>}
      </dl>
    </div>
  );
}
