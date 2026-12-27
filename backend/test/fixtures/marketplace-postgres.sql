-- Minimal base tables used by the migrations and the two admin queries.
-- Each test rolls back its data, schemas and roles.
create role anon;
create role authenticated;
create role nexovax_api_runtime;
create table public.users (id uuid primary key, email text, status text);
create table public.user_profiles (user_id uuid, display_name text);
create table public.sellers (id uuid primary key, slug text);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.payment_provider_configurations (provider_code text, environment text, status text);
create table public.platform_payment_provider_accounts (provider_code text, environment text, status text, charges_enabled boolean);
create table public.seller_payout_accounts (
  id uuid primary key default gen_random_uuid(), provider_code text, environment text,
  status text, display_label text, display_last4 text
);
create table public.payout_provider_configurations (
  provider_code text, environment text, version int, name text, execution_mode text,
  settlement_ledger_account_code text, webhook_confirmation_required boolean, supports_idempotency boolean,
  status text, public_configuration jsonb, activated_at timestamptz, starts_at timestamptz, ends_at timestamptz,
  primary key (provider_code, environment, version)
);
create table public.payouts (
  id uuid primary key, seller_id uuid, seller_payout_account_id uuid, status text, public_number bigint,
  requested_amount numeric(18,2), currency_code text, paid_at timestamptz
);
create table public.payout_attempts (
  id uuid primary key default gen_random_uuid(), payout_id uuid, environment text, provider_code text,
  external_transfer_id text, provider_evidence jsonb, created_at timestamptz, submitted_at timestamptz
);
create table public.referral_user_settlement_reservations (
  id uuid primary key, owner_user_id uuid, amount numeric(18,2), currency_code text
);
create table public.referral_user_settlement_results (
  reservation_id uuid, actor_user_id uuid, paid_at timestamptz, correlation_id uuid, approval_reference text, result text
);
create table public.orders (id uuid primary key, public_number bigint);
create table public.payments (
  id uuid primary key, order_id uuid, customer_id uuid, status text, environment text, currency_code text, expected_amount numeric(18,2) default 10, paid_at timestamptz
);
create table public.payment_charges (
  id uuid primary key default gen_random_uuid(), payment_id uuid, provider_code text, environment text, external_charge_id text,
  amount numeric, amount_captured numeric, currency_code text, created_at timestamptz, captured_at timestamptz
);
create table public.payment_provider_balance_transactions (
  id uuid primary key, payment_charge_id uuid, transaction_type text, fee_amount numeric
);
create table public.ledger_batches (
  id uuid primary key, actor_user_id uuid, source_id uuid, provider_balance_transaction_id uuid, batch_type text,
  status text, debit_total numeric, currency_code text, metadata jsonb, posted_at timestamptz
);
create table public.refunds (
  id uuid primary key, order_id uuid, customer_id uuid, payment_id uuid, public_number bigint, approved_by uuid,
  provider_code text, provider_refund_id text, refund_amount numeric, currency_code text, status text,
  completed_at timestamptz, updated_at timestamptz
);
create table public.shipments (id uuid primary key, order_id uuid);
create table public.shipping_labels (
  id uuid primary key, shipment_id uuid, shipping_provider_code text, actual_cost_amount numeric, currency_code text,
  provider_transaction_id text, provider_messages jsonb, carrier_name text, carrier_code text, service_name text,
  purchased_at timestamptz, voided_at timestamptz
);
