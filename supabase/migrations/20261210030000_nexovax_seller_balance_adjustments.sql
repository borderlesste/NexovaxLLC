-- NEXOVAX: store debt recovery, manual balance adjustments and account statements.
--
-- * Two platform ledger accounts for adjustments the team makes to a store's balance
--   (Admin → Vendedores → tienda → Saldo y ajustes):
--     SELLER_ADJUSTMENT_EXPENSE  credit given to a store (compensation, corrections in its favour)
--     SELLER_ADJUSTMENT_REVENUE  charge made to a store (corrections against it, policy fines)
--   A charge larger than the available balance becomes SELLER_RECEIVABLE (debt), which the API
--   recovers from the store's next available balance (setting finance.seller_balance.autoRecoverDebt).
-- * Setting finance.seller_balance (Admin → Configuración → Comisiones): automatic debt recovery,
--   largest single adjustment, the reasons offered and whether the store is notified.
-- No table changes: adjustments, debt payments and recoveries are posted ledger batches
-- (SELLER_BALANCE_ADJUSTMENT, SELLER_DEBT_PAYMENT, SELLER_DEBT_RECOVERY) and show up in the
-- store's statement through seller_balance_transactions like every other movement.
-- Idempotent: safe to run more than once.

insert into public.ledger_account_definitions (code, account_class, normal_side, owner_scope, enforce_nonnegative_balance, description)
values
  ('SELLER_ADJUSTMENT_EXPENSE', 'EXPENSE', 'DEBIT', 'PLATFORM', false,
   'Manual credit given by the marketplace team to a store balance (compensation or correction in the store''s favour).'),
  ('SELLER_ADJUSTMENT_REVENUE', 'REVENUE', 'CREDIT', 'PLATFORM', false,
   'Manual charge made by the marketplace team to a store balance (correction against the store or policy fine).')
on conflict (code) do nothing;

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.seller_balance', 'Saldo de las tiendas: recuperación automática de deudas, ajuste máximo, motivos de ajuste y aviso a la tienda.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;

-- Adjustment lookups by store (the statement uses idx_seller_balance_transactions_seller).
create index if not exists ix_ledger_batches_seller_adjustments
  on public.ledger_batches (source_id, posted_at desc)
  where batch_type in ('SELLER_BALANCE_ADJUSTMENT', 'SELLER_DEBT_PAYMENT', 'SELLER_DEBT_RECOVERY');