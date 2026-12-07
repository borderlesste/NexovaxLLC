-- NEXOVAX: card and PayPal refunds leave through the processor, not the bank.
-- The capture is booked DEBIT PROCESSOR_CLEARING (post_payment_capture_to_ledger) and Stripe/PayPal fees
-- CREDIT PROCESSOR_CLEARING, but refunds were booked CREDIT BANK_CASH, so the processor balance stayed too
-- high and the bank account went negative by every refund. From now on:
--   * Stripe / PayPal payments: the customer refund line is CREDIT PROCESSOR_CLEARING.
--   * Any other payment (bank transfer, refunded by hand from the bank): CREDIT BANK_CASH, as before.
-- Refunds already posted against BANK_CASH for Stripe/PayPal payments are reclassified with one batch each
-- (DEBIT BANK_CASH / CREDIT PROCESSOR_CLEARING, type REFUND_RECLASSIFICATION, idempotent per refund).
-- The function bodies live only in the database, so they are patched in place: each replaced fragment must
-- appear exactly once or the migration stops without changing anything.
-- Idempotent: safe to run more than once.

do $mig$
declare
  def text;
  old_line constant text := $q$IF r.refund_amount>0 THEN PERFORM public.add_refund_ledger_plan_line(r.id,'BANK_CASH','CREDIT',r.refund_amount,'CUSTOMER_REFUND'); END IF;$q$;
  new_line constant text := $q$IF r.refund_amount>0 THEN PERFORM public.add_refund_ledger_plan_line(r.id,COALESCE((SELECT CASE WHEN pr.provider_code IN ('STRIPE','PAYPAL') THEN 'PROCESSOR_CLEARING' END FROM public.payments pr WHERE pr.id=r.payment_id),'BANK_CASH'),'CREDIT',r.refund_amount,'CUSTOMER_REFUND'); END IF;$q$;
  old_keys constant text := $q$unnest(ARRAY['BANK_CASH','PLATFORM_COMMISSION_REVENUE',$q$;
  new_keys constant text := $q$unnest(ARRAY['BANK_CASH','PROCESSOR_CLEARING','PLATFORM_COMMISSION_REVENUE',$q$;
  old_guard constant text := $q$la.definition_code='BANK_CASH' AND le.side='CREDIT' AND le.amount=r.refund_amount$q$;
  new_guard constant text := $q$la.definition_code IN ('BANK_CASH','PROCESSOR_CLEARING') AND le.side='CREDIT' AND le.amount=r.refund_amount$q$;
begin
  -- 1) Refund engine: customer refund line from the processor for Stripe/PayPal.
  def := pg_get_functiondef('public.execute_referral_refund(uuid,uuid,uuid,text,text,uuid)'::regprocedure);
  if position(new_line in def) = 0 then
    if (length(def) - length(replace(def, old_line, ''))) / length(old_line) <> 1 then
      raise exception 'execute_referral_refund: refund line not found exactly once';
    end if;
    if (length(def) - length(replace(def, old_keys, ''))) / length(old_keys) <> 1 then
      raise exception 'execute_referral_refund: account lock list not found exactly once';
    end if;
    def := replace(replace(def, old_line, new_line), old_keys, new_keys);
    execute def;
  end if;

  -- 2) Proof check for FULL platform-commission reversals: accept the processor as the refund source.
  def := pg_get_functiondef('public.guard_full_platform_seller_allocation()'::regprocedure);
  if position(new_guard in def) = 0 then
    if (length(def) - length(replace(def, old_guard, ''))) / length(old_guard) <> 1 then
      raise exception 'guard_full_platform_seller_allocation: refund check not found exactly once';
    end if;
    execute replace(def, old_guard, new_guard);
  end if;
end
$mig$;

-- 3) Reclassify refunds already posted against BANK_CASH for Stripe/PayPal payments.
do $mig$
declare
  x record;
  b uuid;
begin
  for x in
    select r.id, r.payment_id, r.currency_code, le.amount
      from public.refunds r
      join public.payments p on p.id = r.payment_id and p.provider_code in ('STRIPE','PAYPAL')
      join public.ledger_batches lb on lb.id = r.ledger_batch_id and lb.status = 'POSTED'
      join public.ledger_entries le on le.batch_id = lb.id and le.side = 'CREDIT'
      join public.ledger_accounts la on la.id = le.account_id and la.definition_code = 'BANK_CASH'
     where not exists (select 1 from public.ledger_batches x2 where x2.idempotency_key = 'refund-reclass:' || r.id::text)
  loop
    insert into public.ledger_batches (batch_type, currency_code, source_type, source_id, idempotency_key, payment_id, description, metadata)
    values ('REFUND_RECLASSIFICATION', x.currency_code, 'REFUND_RECLASSIFICATION', x.id, 'refund-reclass:' || x.id::text, x.payment_id,
            'Refund paid by the processor, first booked against bank cash.', jsonb_build_object('refund_id', x.id))
    returning id into b;
    perform public.add_ledger_entry(b, public.get_or_create_ledger_account('BANK_CASH', x.currency_code), 'DEBIT', x.amount,
            'bank_cash_reversal', null, null, 'Undo bank cash credit of a processor refund.', '{}'::jsonb);
    perform public.add_ledger_entry(b, public.get_or_create_ledger_account('PROCESSOR_CLEARING', x.currency_code), 'CREDIT', x.amount,
            'processor_clearing_refund', null, null, 'Refund paid out of processor clearing.', '{}'::jsonb);
    perform public.post_ledger_batch(b);
  end loop;
end
$mig$;
