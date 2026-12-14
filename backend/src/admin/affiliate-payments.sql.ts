// AffiliatesService.pay assigns one correlation ID to all earnings in a payment.
// A bank reference can be reused. Keep legacy reservations without a correlation ID separate.
export const affiliatePaymentsSql = `
  select min(r.reservation_id::text) as id, sr.owner_user_id, sr.currency_code, sum(sr.amount) as amount,
         max(r.paid_at) as paid_at, max(r.approval_reference) as reference, max(r.actor_user_id::text)::uuid as actor_user_id
    from public.referral_user_settlement_results r
    join public.referral_user_settlement_reservations sr on sr.id = r.reservation_id
   where r.result = 'SETTLED'
   group by sr.owner_user_id, sr.currency_code, coalesce(r.correlation_id::text, r.reservation_id::text)`;
