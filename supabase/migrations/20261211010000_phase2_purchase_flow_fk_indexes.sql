-- =============================================================================
-- BovedaNegra · Fase 2 · Índices de claves foráneas del flujo de compra (núcleo)
-- BORRADOR PARA REVISIÓN. NO APLICADO. Redactado el 2026-12-11 (solo lectura).
--
-- Origen: aviso de rendimiento de Supabase "unindexed_foreign_keys" (0001),
-- leído el 2026-12-11. Tablas incluidas: pedidos (orders, order_*, seller_orders,
-- seller_order_*), checkout (checkout_*), pagos (payments, payment_*), reembolsos
-- (refunds, refund_*) y liquidaciones (payouts, payout_*).
-- Excluidas a propósito: payment_dispute_* (contracargos), tablas *_configurations
-- y *_definitions, carritos, devoluciones y envíos (otro lote).
--
-- Este archivo trae las 62 claves que apuntan a tablas transaccionales
-- (sesión de checkout, pedido, pedido de vendedor, ítems, pagos, reembolsos).
-- Las 80 claves restantes del mismo flujo apuntan a datos de referencia o a
-- usuarios que actúan (monedas, países, versiones de reglas, configuraciones,
-- approved_by, actor_user_id...). Están en el archivo opcional
-- 20261211010100_phase2b_purchase_flow_reference_fk_indexes.sql.
-- Juntos cubren las 143 claves del aviso para estas tablas.
--
-- Notas de aplicación:
-- * Sin CONCURRENTLY: la CLI de Supabase ejecuta cada migración dentro de una
--   transacción y CREATE INDEX CONCURRENTLY no se permite ahí. Hoy estas tablas
--   están casi vacías, así que el bloqueo de escritura dura muy poco.
-- * "if not exists" hace el archivo re-ejecutable sin error.
-- * Una clave compuesta se cubre con un índice cuyas primeras columnas son
--   las de la clave, en el mismo orden.
-- * checkout_referral_applications_referral_attribution_id_fkey queda cubierta
--   por el índice compuesto de fk_checkout_referral_applications_attribution_scope.
-- * Verificado antes de redactar: ningún nombre choca con un índice existente.
-- =============================================================================

-- ---------------------------------------------------------------- CHECKOUT --

-- checkout_address_snapshots
create index if not exists idx_checkout_address_snapshots_source_address_id_fk on public.checkout_address_snapshots (source_address_id);

-- checkout_applied_rules
create index if not exists idx_checkout_applied_rules_checkout_item_id_checkout_s_18f08_fk on public.checkout_applied_rules (checkout_item_id, checkout_session_id);
create index if not exists idx_checkout_applied_rules_calculation_run_id_checkout_ce0fa_fk on public.checkout_applied_rules (calculation_run_id, checkout_session_id);

-- checkout_financial_snapshots
create index if not exists idx_checkout_financial_snapshots_calculation_run_id_ch_d1abf_fk on public.checkout_financial_snapshots (calculation_run_id, checkout_session_id);

-- checkout_fulfillment_group_items
create index if not exists idx_checkout_fulfillment_group_items_fulfillment_group_ce6f5_fk on public.checkout_fulfillment_group_items (fulfillment_group_id, checkout_session_id, seller_id);
create index if not exists idx_checkout_fulfillment_group_items_checkout_item_id__9fbf8_fk on public.checkout_fulfillment_group_items (checkout_item_id, checkout_session_id, seller_id);

-- checkout_fulfillment_groups
create index if not exists idx_checkout_fulfillment_groups_seller_group_id_checko_b6042_fk on public.checkout_fulfillment_groups (seller_group_id, checkout_session_id, seller_id);

-- checkout_inventory_reservations
create index if not exists idx_checkout_inventory_reservations_inventory_item_id__92701_fk on public.checkout_inventory_reservations (inventory_item_id, seller_id, variant_id);
create index if not exists idx_checkout_inventory_reservations_checkout_item_id_c_f1775_fk on public.checkout_inventory_reservations (checkout_item_id, checkout_session_id, seller_id, variant_id);

-- checkout_item_financial_snapshots
create index if not exists idx_checkout_item_financial_snapshots_checkout_item_id_b41b6_fk on public.checkout_item_financial_snapshots (checkout_item_id, checkout_session_id, seller_id);
create index if not exists idx_checkout_item_financial_snapshots_calculation_run__b836e_fk on public.checkout_item_financial_snapshots (calculation_run_id, checkout_session_id);

-- checkout_items
create index if not exists idx_checkout_items_cart_item_id_cart_id_fk on public.checkout_items (cart_item_id, cart_id);
create index if not exists idx_checkout_items_variant_price_version_id_variant_id_1b724_fk on public.checkout_items (variant_price_version_id, variant_id, seller_id, currency_code);
create index if not exists idx_checkout_items_product_id_seller_id_fk on public.checkout_items (product_id, seller_id);
create index if not exists idx_checkout_items_checkout_session_id_cart_id_fk on public.checkout_items (checkout_session_id, cart_id);
create index if not exists idx_checkout_items_variant_id_product_id_fk on public.checkout_items (variant_id, product_id);

-- checkout_package_items
create index if not exists idx_checkout_package_items_checkout_package_id_package_78cae_fk on public.checkout_package_items (checkout_package_id, package_plan_id);

-- checkout_package_plans
create index if not exists idx_checkout_package_plans_fulfillment_group_id_checko_d70ea_fk on public.checkout_package_plans (fulfillment_group_id, checkout_session_id, seller_id);

-- checkout_promotion_applications
create index if not exists idx_checkout_promotion_applications_promotion_code_res_72f96_fk on public.checkout_promotion_applications (promotion_code_reservation_id, promotion_code_id);
create index if not exists idx_checkout_promotion_applications_calculation_run_id_868f3_fk on public.checkout_promotion_applications (calculation_run_id, checkout_session_id);

-- checkout_referral_applications
-- (también cubre checkout_referral_applications_referral_attribution_id_fkey)
create index if not exists idx_checkout_referral_applications_referral_attributio_4091a_fk on public.checkout_referral_applications (referral_attribution_id, program_id, referrer_id);
create index if not exists idx_checkout_referral_applications_calculation_run_id__51692_fk on public.checkout_referral_applications (calculation_run_id, checkout_session_id);

-- checkout_seller_financial_snapshots
create index if not exists idx_checkout_seller_financial_snapshots_calculation_ru_cfe92_fk on public.checkout_seller_financial_snapshots (calculation_run_id, checkout_session_id);

-- checkout_sessions
create index if not exists idx_checkout_sessions_active_calculation_run_id_id_fk on public.checkout_sessions (active_calculation_run_id, id);
create index if not exists idx_checkout_sessions_cart_id_customer_id_fk on public.checkout_sessions (cart_id, customer_id);

-- checkout_shipping_selections
create index if not exists idx_checkout_shipping_selections_quote_request_id_fk on public.checkout_shipping_selections (quote_request_id);
create index if not exists idx_checkout_shipping_selections_rate_option_id_fk on public.checkout_shipping_selections (rate_option_id);
create index if not exists idx_checkout_shipping_selections_fulfillment_group_id__51360_fk on public.checkout_shipping_selections (fulfillment_group_id, checkout_session_id, seller_id);

-- ----------------------------------------------------------------- PEDIDOS --

-- orders
create index if not exists idx_orders_checkout_session_id_customer_id_fk on public.orders (checkout_session_id, customer_id);

-- order_applied_rules
create index if not exists idx_order_applied_rules_order_item_id_fk on public.order_applied_rules (order_item_id);

-- order_financial_snapshots
create index if not exists idx_order_financial_snapshots_source_calculation_run_id_fk on public.order_financial_snapshots (source_calculation_run_id);

-- order_item_financial_snapshots
create index if not exists idx_order_item_financial_snapshots_source_calculation_run_id_fk on public.order_item_financial_snapshots (source_calculation_run_id);

-- order_items
create index if not exists idx_order_items_seller_order_id_order_id_seller_id_fk on public.order_items (seller_order_id, order_id, seller_id);
create index if not exists idx_order_items_variant_id_product_id_fk on public.order_items (variant_id, product_id);

-- order_promotion_snapshots
create index if not exists idx_order_promotion_snapshots_promotion_code_reservati_8b2a8_fk on public.order_promotion_snapshots (promotion_code_reservation_id, promotion_code_id);

-- order_referral_snapshots
create index if not exists idx_order_referral_snapshots_referral_attribution_id_fk on public.order_referral_snapshots (referral_attribution_id);

-- order_shipping_groups
create index if not exists idx_order_shipping_groups_source_checkout_shipping_sel_044ac_fk on public.order_shipping_groups (source_checkout_shipping_selection_id);
create index if not exists idx_order_shipping_groups_seller_order_id_order_id_seller_id_fk on public.order_shipping_groups (seller_order_id, order_id, seller_id);

-- seller_orders
create index if not exists idx_seller_orders_order_id_currency_code_fk on public.seller_orders (order_id, currency_code);

-- seller_order_financial_snapshots
create index if not exists idx_seller_order_financial_snapshots_source_calculatio_e25df_fk on public.seller_order_financial_snapshots (source_calculation_run_id);

-- seller_order_snapshots
create index if not exists idx_seller_order_snapshots_seller_id_fk on public.seller_order_snapshots (seller_id);

-- ------------------------------------------------------------------- PAGOS --

-- payments
create index if not exists idx_payments_source_calculation_run_id_checkout_session_id_fk on public.payments (source_calculation_run_id, checkout_session_id);
create index if not exists idx_payments_checkout_session_id_customer_id_fk on public.payments (checkout_session_id, customer_id);

-- payment_attempts
create index if not exists idx_payment_attempts_provider_intent_id_fk on public.payment_attempts (provider_intent_id);

-- payment_charges
create index if not exists idx_payment_charges_provider_intent_id_payment_id_fk on public.payment_charges (provider_intent_id, payment_id);

-- payment_provider_balance_transactions
create index if not exists idx_payment_provider_balance_transactions_payment_char_a245e_fk on public.payment_provider_balance_transactions (payment_charge_id, payment_id);

-- payment_seller_allocations
create index if not exists idx_payment_seller_allocations_seller_order_id_order_i_1644e_fk on public.payment_seller_allocations (seller_order_id, order_id, seller_id);
create index if not exists idx_payment_seller_allocations_order_id_fk on public.payment_seller_allocations (order_id);

-- ------------------------------------------------------------- REEMBOLSOS --

-- refunds
create index if not exists idx_refunds_order_id_customer_id_fk on public.refunds (order_id, customer_id);
create index if not exists idx_refunds_seller_order_id_order_id_seller_id_fk on public.refunds (seller_order_id, order_id, seller_id);

-- refund_items
create index if not exists idx_refund_items_return_item_id_order_item_id_fk on public.refund_items (return_item_id, order_item_id);

-- refund_ledger_plan_lines
create index if not exists idx_refund_ledger_plan_lines_full_platform_allocation__ffd81_fk on public.refund_ledger_plan_lines (full_platform_allocation_item_id);
create index if not exists idx_refund_ledger_plan_lines_order_item_id_fk on public.refund_ledger_plan_lines (order_item_id);
create index if not exists idx_refund_ledger_plan_lines_owner_seller_id_fk on public.refund_ledger_plan_lines (owner_seller_id);

-- refund_platform_promotion_reversals
create index if not exists idx_refund_platform_promotion_reversals_order_promotio_0955b_fk on public.refund_platform_promotion_reversals (order_promotion_snapshot_id);
create index if not exists idx_refund_platform_promotion_reversals_refund_id_fk on public.refund_platform_promotion_reversals (refund_id);

-- refund_platform_seller_allocations
create index if not exists idx_refund_platform_seller_allocations_order_item_id_fk on public.refund_platform_seller_allocations (order_item_id);
create index if not exists idx_refund_platform_seller_allocations_refund_id_fk on public.refund_platform_seller_allocations (refund_id);
create index if not exists idx_refund_platform_seller_allocations_seller_id_fk on public.refund_platform_seller_allocations (seller_id);

-- refund_provider_event_records
create index if not exists idx_refund_provider_event_records_refund_attempt_id_fk on public.refund_provider_event_records (refund_attempt_id);

-- ---------------------------------------------------------- LIQUIDACIONES --

-- payouts
create index if not exists idx_payouts_seller_payout_account_id_seller_id_fk on public.payouts (seller_payout_account_id, seller_id);

-- payout_eligibility_records
create index if not exists idx_payout_eligibility_records_seller_order_id_order_i_e0e23_fk on public.payout_eligibility_records (seller_order_id, order_id, seller_id);
