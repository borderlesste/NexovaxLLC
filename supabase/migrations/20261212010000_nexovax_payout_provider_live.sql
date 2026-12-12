-- NEXOVAX: payout provider configuration for the LIVE environment.
--
-- Payout methods added since live payments were turned on are LIVE, but the platform setup only created the
-- manual payout provider (RD_MANUAL) for TEST. request_seller_payout then failed with
-- ACTIVE_PAYOUT_PROVIDER_CONFIGURATION_NOT_FOUND and no store could request a withdrawal.
--
-- For every provider used by a payout method in an environment that has no active configuration, this copies the
-- newest configuration of that provider from the other environment (same execution mode and settlement account).
-- Idempotent: safe to run more than once.

insert into public.payout_provider_configurations (
  provider_code, environment, version, name, execution_mode, settlement_ledger_account_code,
  webhook_confirmation_required, supports_idempotency, status, public_configuration, activated_at)
select distinct on (need.provider_code, need.environment)
       need.provider_code, need.environment,
       coalesce((select max(v.version) from public.payout_provider_configurations v
                  where v.provider_code = need.provider_code and v.environment = need.environment), 0) + 1,
       src.name, src.execution_mode, src.settlement_ledger_account_code,
       src.webhook_confirmation_required, src.supports_idempotency, 'ACTIVE', src.public_configuration, now()
  from (select distinct a.provider_code, a.environment from public.seller_payout_accounts a where a.status <> 'DISABLED') need
  join public.payout_provider_configurations src on src.provider_code = need.provider_code and src.environment <> need.environment and src.status = 'ACTIVE'
 where not exists (select 1 from public.payout_provider_configurations c
                    where c.provider_code = need.provider_code and c.environment = need.environment and c.status = 'ACTIVE')
 order by need.provider_code, need.environment, src.version desc;
