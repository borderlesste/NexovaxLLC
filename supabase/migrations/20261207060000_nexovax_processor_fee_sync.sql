-- NEXOVAX: persistent state of the Stripe/PayPal fee sync (ProcessorFeesService, job every 30 min).
-- One row per captured charge once the job has looked at it:
--   PENDING        the provider hasn't settled it yet, or the lookup failed: retried at next_attempt_at
--                  (backoff grows with each attempt), so a stuck charge never blocks the others.
--   DONE           fee evidence stored and, when the fee is not zero, posted to the ledger.
--   MANUAL_REVIEW  settled in another currency, PayPal amounts that don't add up, or too many failed
--                  attempts: shown in Admin → Finanzas with a «Reintentar» button.
-- A charge with no row yet is pending and never tried. Tunables: security.controls
-- (processorFeeBatchSize, processorFeeRetryMinutes, processorFeeMaxAttempts).
-- Idempotent: safe to run more than once.

create table if not exists public.processor_fee_sync (
  payment_charge_id uuid primary key references public.payment_charges(id) on delete cascade,
  status text not null default 'PENDING' check (status in ('PENDING','DONE','MANUAL_REVIEW')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
create index if not exists ix_processor_fee_sync_due on public.processor_fee_sync (next_attempt_at) where status = 'PENDING';
create index if not exists ix_processor_fee_sync_review on public.processor_fee_sync (status) where status = 'MANUAL_REVIEW';

alter table public.processor_fee_sync enable row level security;
revoke all on public.processor_fee_sync from anon, authenticated;
grant select, insert, update on public.processor_fee_sync to nexovax_api_runtime;

-- Charges already booked before this table existed (evidence stored and posted, or a zero fee).
insert into public.processor_fee_sync (payment_charge_id, status)
select distinct bt.payment_charge_id, 'DONE'
  from public.payment_provider_balance_transactions bt
 where bt.transaction_type = 'CHARGE' and bt.payment_charge_id is not null
   and (bt.fee_amount = 0 or exists (select 1 from public.ledger_batches lb
         where lb.provider_balance_transaction_id = bt.id and lb.batch_type = 'PROCESSOR_FEE' and lb.status = 'POSTED'))
on conflict (payment_charge_id) do nothing;
