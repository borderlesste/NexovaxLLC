-- 20261212010000 only covered environments with existing payout accounts.
-- A store can add its first LIVE method after that migration. Only initialize
-- manual payouts where a LIVE payment provider and platform account are active.
-- Use the original manual defaults, without copying any TEST settings.
-- An existing LIVE version (including a disabled or future one) is intentional.
insert into public.payout_provider_configurations (
  provider_code, environment, version, name, execution_mode, settlement_ledger_account_code,
  webhook_confirmation_required, supports_idempotency, status, public_configuration, activated_at)
select 'RD_MANUAL', 'LIVE', 1, 'Transferencia manual RD', 'MANUAL_EXTERNAL',
       'BANK_CASH', false, true, 'ACTIVE', '{}'::jsonb, now()
 where exists (
   select 1 from public.payment_provider_configurations p
   join public.platform_payment_provider_accounts a using (provider_code, environment)
    where p.environment = 'LIVE' and p.status = 'ACTIVE' and a.status = 'ACTIVE' and a.charges_enabled
 )
 and exists (
   select 1 from public.payout_provider_configurations
    where provider_code = 'RD_MANUAL' and environment = 'TEST' and status = 'ACTIVE'
      and execution_mode = 'MANUAL_EXTERNAL' and settlement_ledger_account_code = 'BANK_CASH'
      and not webhook_confirmation_required and supports_idempotency
      and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now())
 )
 and not exists (
   select 1 from public.payout_provider_configurations
    where provider_code = 'RD_MANUAL' and environment = 'LIVE'
 )
on conflict do nothing;
