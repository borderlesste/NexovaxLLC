-- =============================================================================
-- BovedaNegra · Fase 2b · Índices OPCIONALES del flujo de compra
-- BORRADOR PARA REVISIÓN. NO APLICADO. Redactado el 2026-12-11 (solo lectura).
--
-- Mismo aviso "unindexed_foreign_keys" y mismas tablas que la fase 2, pero aquí
-- van las 80 claves que apuntan a datos de referencia o a usuarios que actúan:
-- currencies, countries, users (actor_user_id, approved_by, requested_by...),
-- business_rule_versions, *_configurations, referral_programs, funding_sources,
-- ledger_*, inventory_locations, seller_ship_from_addresses, plantillas, etc.
--
-- Para qué sirven: evitan recorrer tablas grandes cuando se borra o se cambia la
-- clave de una fila de esas tablas de referencia, o cuando se filtra por esas
-- columnas (por ejemplo, "reembolsos aprobados por X"). Como esas filas casi
-- nunca se borran, el beneficio es menor y cada índice cuesta escritura y
-- espacio. Recomendación: aplicar la fase 2 primero y decidir esta después,
-- quitando los que no tengan consultas que los usen.
--
-- Mismas notas de aplicación que la fase 2 (sin CONCURRENTLY, "if not exists",
-- nombres verificados sin choques).
-- =============================================================================

-- ---------------------------------------------------------------- CHECKOUT --

-- checkout_applied_rules
create index if not exists idx_checkout_applied_rules_business_rule_version_id_fk on public.checkout_applied_rules (business_rule_version_id);
create index if not exists idx_checkout_applied_rules_currency_code_fk on public.checkout_applied_rules (currency_code);

-- checkout_calculation_runs
create index if not exists idx_checkout_calculation_runs_currency_code_fk on public.checkout_calculation_runs (currency_code);

-- checkout_financial_snapshots
create index if not exists idx_checkout_financial_snapshots_currency_code_fk on public.checkout_financial_snapshots (currency_code);

-- checkout_fulfillment_groups
create index if not exists idx_checkout_fulfillment_groups_inventory_location_id__0e94a_fk on public.checkout_fulfillment_groups (inventory_location_id, seller_id);
create index if not exists idx_checkout_fulfillment_groups_ship_from_address_id_s_5ae10_fk on public.checkout_fulfillment_groups (ship_from_address_id, seller_id);

-- checkout_item_financial_snapshots
create index if not exists idx_checkout_item_financial_snapshots_currency_code_fk on public.checkout_item_financial_snapshots (currency_code);

-- checkout_items
create index if not exists idx_checkout_items_country_of_origin_code_fk on public.checkout_items (country_of_origin_code);
create index if not exists idx_checkout_items_currency_code_fk on public.checkout_items (currency_code);

-- checkout_packages
create index if not exists idx_checkout_packages_declared_value_currency_fk on public.checkout_packages (declared_value_currency);
create index if not exists idx_checkout_packages_package_template_id_seller_id_fk on public.checkout_packages (package_template_id, seller_id);

-- checkout_promotion_applications
create index if not exists idx_checkout_promotion_applications_business_rule_version_id_fk on public.checkout_promotion_applications (business_rule_version_id);
create index if not exists idx_checkout_promotion_applications_currency_code_fk on public.checkout_promotion_applications (currency_code);

-- checkout_referral_applications
create index if not exists idx_checkout_referral_applications_currency_code_fk on public.checkout_referral_applications (currency_code);
create index if not exists idx_checkout_referral_applications_program_id_fk on public.checkout_referral_applications (program_id);
create index if not exists idx_checkout_referral_applications_referrer_id_fk on public.checkout_referral_applications (referrer_id);

-- checkout_seller_financial_snapshots
create index if not exists idx_checkout_seller_financial_snapshots_currency_code_fk on public.checkout_seller_financial_snapshots (currency_code);

-- checkout_seller_groups
create index if not exists idx_checkout_seller_groups_currency_code_fk on public.checkout_seller_groups (currency_code);

-- checkout_sessions
create index if not exists idx_checkout_sessions_currency_code_fk on public.checkout_sessions (currency_code);

-- checkout_shipping_selections
create index if not exists idx_checkout_shipping_selections_currency_code_fk on public.checkout_shipping_selections (currency_code);
create index if not exists idx_checkout_shipping_selections_selected_by_user_id_fk on public.checkout_shipping_selections (selected_by_user_id);

-- checkout_status_history
create index if not exists idx_checkout_status_history_actor_user_id_fk on public.checkout_status_history (actor_user_id);

-- ----------------------------------------------------------------- PEDIDOS --

-- orders
create index if not exists idx_orders_currency_code_fk on public.orders (currency_code);

-- order_address_snapshots
create index if not exists idx_order_address_snapshots_country_code_fk on public.order_address_snapshots (country_code);

-- order_applied_rules
create index if not exists idx_order_applied_rules_business_rule_version_id_fk on public.order_applied_rules (business_rule_version_id);
create index if not exists idx_order_applied_rules_currency_code_fk on public.order_applied_rules (currency_code);

-- order_cancellation_requests
create index if not exists idx_order_cancellation_requests_reviewed_by_fk on public.order_cancellation_requests (reviewed_by);

-- order_financial_snapshots
create index if not exists idx_order_financial_snapshots_currency_code_fk on public.order_financial_snapshots (currency_code);

-- order_item_snapshots
create index if not exists idx_order_item_snapshots_country_of_origin_code_fk on public.order_item_snapshots (country_of_origin_code);

-- order_items
create index if not exists idx_order_items_currency_code_fk on public.order_items (currency_code);

-- order_promotion_snapshots
create index if not exists idx_order_promotion_snapshots_business_rule_version_id_fk on public.order_promotion_snapshots (business_rule_version_id);
create index if not exists idx_order_promotion_snapshots_currency_code_fk on public.order_promotion_snapshots (currency_code);

-- order_referral_snapshots
create index if not exists idx_order_referral_snapshots_currency_code_fk on public.order_referral_snapshots (currency_code);
create index if not exists idx_order_referral_snapshots_program_id_fk on public.order_referral_snapshots (program_id);
create index if not exists idx_order_referral_snapshots_referrer_id_fk on public.order_referral_snapshots (referrer_id);

-- order_shipping_groups
create index if not exists idx_order_shipping_groups_inventory_location_id_seller_id_fk on public.order_shipping_groups (inventory_location_id, seller_id);
create index if not exists idx_order_shipping_groups_ship_from_address_id_seller_id_fk on public.order_shipping_groups (ship_from_address_id, seller_id);
create index if not exists idx_order_shipping_groups_currency_code_fk on public.order_shipping_groups (currency_code);

-- order_state_history
create index if not exists idx_order_state_history_actor_user_id_fk on public.order_state_history (actor_user_id);

-- seller_orders
create index if not exists idx_seller_orders_currency_code_fk on public.seller_orders (currency_code);

-- seller_order_state_history
create index if not exists idx_seller_order_state_history_actor_user_id_fk on public.seller_order_state_history (actor_user_id);

-- ------------------------------------------------------------------- PAGOS --

-- payments
create index if not exists idx_payments_currency_code_fk on public.payments (currency_code);
create index if not exists idx_payments_platform_provider_account_id_fk on public.payments (platform_provider_account_id);
create index if not exists idx_payments_provider_configuration_id_fk on public.payments (provider_configuration_id);

-- payment_attempts
create index if not exists idx_payment_attempts_payment_method_reference_id_fk on public.payment_attempts (payment_method_reference_id);

-- payment_charges
create index if not exists idx_payment_charges_currency_code_fk on public.payment_charges (currency_code);

-- payment_provider_balance_transactions
create index if not exists idx_payment_provider_balance_transactions_currency_code_fk on public.payment_provider_balance_transactions (currency_code);

-- payment_provider_intents
create index if not exists idx_payment_provider_intents_currency_code_fk on public.payment_provider_intents (currency_code);
create index if not exists idx_payment_provider_intents_provider_configuration_id_fk on public.payment_provider_intents (provider_configuration_id);

-- payment_reconciliation_records
create index if not exists idx_payment_reconciliation_records_expected_currency_code_fk on public.payment_reconciliation_records (expected_currency_code);
create index if not exists idx_payment_reconciliation_records_provider_currency_code_fk on public.payment_reconciliation_records (provider_currency_code);

-- payment_seller_allocations
create index if not exists idx_payment_seller_allocations_currency_code_fk on public.payment_seller_allocations (currency_code);

-- payment_state_history
create index if not exists idx_payment_state_history_actor_user_id_fk on public.payment_state_history (actor_user_id);

-- ------------------------------------------------------------- REEMBOLSOS --

-- refunds
create index if not exists idx_refunds_approved_by_fk on public.refunds (approved_by);
create index if not exists idx_refunds_cancelled_by_fk on public.refunds (cancelled_by);
create index if not exists idx_refunds_currency_code_fk on public.refunds (currency_code);
create index if not exists idx_refunds_customer_id_fk on public.refunds (customer_id);
create index if not exists idx_refunds_integration_webhook_receipt_id_fk on public.refunds (integration_webhook_receipt_id);
create index if not exists idx_refunds_provider_configuration_id_fk on public.refunds (provider_configuration_id);
create index if not exists idx_refunds_requested_by_fk on public.refunds (requested_by);

-- refund_attempts
create index if not exists idx_refund_attempts_currency_code_fk on public.refund_attempts (currency_code);

-- refund_ledger_plan_lines
create index if not exists idx_refund_ledger_plan_lines_account_definition_code_fk on public.refund_ledger_plan_lines (account_definition_code);
create index if not exists idx_refund_ledger_plan_lines_owner_user_id_fk on public.refund_ledger_plan_lines (owner_user_id);

-- refund_platform_promotion_reversals
create index if not exists idx_refund_platform_promotion_reversals_actor_user_id_fk on public.refund_platform_promotion_reversals (actor_user_id);

-- refund_platform_seller_allocations
create index if not exists idx_refund_platform_seller_allocations_actor_user_id_fk on public.refund_platform_seller_allocations (actor_user_id);
create index if not exists idx_refund_platform_seller_allocations_ledger_batch_id_fk on public.refund_platform_seller_allocations (ledger_batch_id);
create index if not exists idx_refund_platform_seller_allocations_policy_rule_ver_a74c9_fk on public.refund_platform_seller_allocations (policy_rule_version_id);

-- refund_provider_event_records
create index if not exists idx_refund_provider_event_records_currency_code_fk on public.refund_provider_event_records (currency_code);

-- refund_status_history
create index if not exists idx_refund_status_history_actor_user_id_fk on public.refund_status_history (actor_user_id);

-- ---------------------------------------------------------- LIQUIDACIONES --

-- payouts
create index if not exists idx_payouts_approved_by_fk on public.payouts (approved_by);
create index if not exists idx_payouts_cancelled_by_fk on public.payouts (cancelled_by);
create index if not exists idx_payouts_currency_code_fk on public.payouts (currency_code);
create index if not exists idx_payouts_payout_policy_rule_version_id_fk on public.payouts (payout_policy_rule_version_id);
create index if not exists idx_payouts_provider_fee_funding_source_code_fk on public.payouts (provider_fee_funding_source_code);
create index if not exists idx_payouts_requested_by_fk on public.payouts (requested_by);

-- payout_approval_decisions
create index if not exists idx_payout_approval_decisions_actor_user_id_fk on public.payout_approval_decisions (actor_user_id);

-- payout_eligibility_records
create index if not exists idx_payout_eligibility_records_currency_code_fk on public.payout_eligibility_records (currency_code);
create index if not exists idx_payout_eligibility_records_payout_policy_rule_version_id_fk on public.payout_eligibility_records (payout_policy_rule_version_id);

-- payout_provider_event_records
create index if not exists idx_payout_provider_event_records_observed_currency_code_fk on public.payout_provider_event_records (observed_currency_code);

-- payout_status_history
create index if not exists idx_payout_status_history_actor_user_id_fk on public.payout_status_history (actor_user_id);
