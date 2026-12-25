import { config } from '../config';

/** True once the marketplace takes real money: LIVE payment environment or a live Stripe key. */
export const paymentsLive = () =>
  config.paymentEnvironment === 'LIVE' || !!config.stripeSecretKey?.startsWith('sk_live_') || config.paypalEnv === 'live' || config.moncashEnv === 'live' || !config.testPaymentsAllowed;

/**
 * SQL condition: the order was not paid in the TEST environment (Stripe test mode, sandbox).
 * Once payments are live, TEST orders stay in the history but never count as sales and never
 * release money to a store. While the marketplace still runs in test mode every order counts.
 * `orderId` is a SQL expression for the order id (e.g. `o.id`, `so.order_id`).
 */
export function realOrder(orderId: string, live = paymentsLive()) {
  if (!live) return 'true';
  return `coalesce((select pe.environment from public.payments pe where pe.order_id = ${orderId} order by pe.created_at desc limit 1), 'LIVE') = 'LIVE'`;
}

/**
 * SQL condition: the ledger batch does not come from the TEST environment. A batch without an order is traced through
 * its payment (refund reclassifications), the environment it was booked with (processor payouts) or the store's payout
 * account (withdrawals). What cannot be traced (balance adjustments, tax remittances, debt recovery) counts as real.
 * `lb` is the alias of public.ledger_batches in the query.
 */
export function realBatch(lb: string, live = paymentsLive()) {
  if (!live) return 'true';
  return `(${realOrder(`coalesce(${lb}.order_id, (select pb.order_id from public.payments pb where pb.id = ${lb}.payment_id))`, true)}
    and (${lb}.order_id is not null or (coalesce(${lb}.metadata->>'environment', 'LIVE') <> 'TEST'
      and not exists (select 1 from public.payouts tp join public.seller_payout_accounts ta on ta.id = tp.seller_payout_account_id
                       where ta.environment = 'TEST' and ${lb}.id in (tp.reserve_ledger_batch_id, tp.settlement_ledger_batch_id, tp.release_ledger_batch_id, tp.reversal_ledger_batch_id)))))`;
}

/** SQL: pending store balance that comes from TEST orders (subtracted from the shown balance once payments are live). */
export function TEST_PENDING(sellerId: string) {
  if (!paymentsLive()) return '0';
  return `(select coalesce(sum(public.seller_order_pending_ledger_balance(x.id)),0) from public.seller_orders x
            where x.seller_id = ${sellerId} and not ${realOrder('x.order_id')})`;
}
