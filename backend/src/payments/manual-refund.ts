import { badRequest } from '../common/errors';
import { paymentsLive } from '../common/live-orders';
import { fromMinor, toMinor } from '../common/money';
import type { DbService } from '../db/db.service';
import { gourdesOfRefund, haitianPhoneText } from './moncash-settings';

/** Stripe and PayPal send the money back when asked. Any other payment is returned by hand and its reference recorded. */
export const returnedByProvider = (provider: string) => provider === 'STRIPE' || provider === 'PAYPAL';

/** A MonCash payment of the test environment took no real money: once payments are live its refund is only booked. */
export const moncashRefundMode = (environment: string | null | undefined): 'PROVIDER' | 'BOOK_ONLY' => (environment !== 'LIVE' && paymentsLive() ? 'BOOK_ONLY' : 'PROVIDER');

/** Reference of the money sent back by hand, or the reason it is needed. */
export function manualRefundReference(provider: string, reference: string | null | undefined): string {
  const ref = reference?.trim();
  if (ref) return ref;
  throw badRequest('REFUND_REFERENCE_REQUIRED', provider === 'MONCASH'
    ? 'Este pedido se pagó con MonCash: envía el dinero a la cuenta que pagó y escribe la referencia.'
    : 'Este pedido se pagó por transferencia: indica la referencia de la devolución del dinero.');
}

/** What the team has to send for refunds of `amounts` (marketplace currency): gourdes, and the MonCash account that paid. Null for any other payment. */
export async function moncashRefund(db: Pick<DbService, 'one'>, orderId: string, amounts: (string | null | undefined)[]) {
  const p = await db.one<{ id: string; environment: string | null; before: string }>(
    `select id, environment, refunded_amount::text as before from public.payments where order_id = $1 and provider_code = 'MONCASH' and status in ('PAID','PARTIALLY_REFUNDED') order by created_at desc limit 1`,
    [orderId],
  );
  if (!p || moncashRefundMode(p.environment) === 'BOOK_ONLY') return null;
  const m = await db.one<{ base: string; htg: string; phone: string | null; tx: string | null }>(
    `select base_amount::text as base, coalesce(paid_htg, amount_htg)::text as htg, payer_phone as phone, transaction_id as tx from public.nx_moncash_payments where payment_id = $1`,
    [p.id],
  );
  if (!m) return null;
  return {
    phone: m.phone ? haitianPhoneText(m.phone) : null,
    transactionId: m.tx,
    amountsHtg: amounts.map((a) => (a == null ? null : fromMinor(gourdesOfRefund({ baseMinor: toMinor(m.base), htgMinor: toMinor(m.htg) }, toMinor(a), toMinor(p.before))))),
  };
}
