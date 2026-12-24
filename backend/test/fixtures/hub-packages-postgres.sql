-- Fixture shared by test/hub-packages-postgres.spec.ts and test/hub-money-postgres.spec.ts: what pickup-postgres.sql leaves out.
-- Load it after pickup-postgres.sql. The three shipment functions are simplified stand-ins.

create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
alter table public.users add email text, add locale text default 'es', add status text default 'ACTIVE', add created_at timestamptz default now(), add email_verified_at timestamptz;
create table public.user_profiles (user_id uuid, first_name text, last_name text, display_name text);
create table public.roles (id uuid primary key, code text);
create table public.user_roles (user_id uuid, role_id uuid, revoked_at timestamptz);
alter table public.sellers add slug text, add identity_verified_at timestamptz;
create table public.seller_store_profiles (seller_id uuid, display_name text, support_email text);
create table public.countries (alpha2 text primary key, name text, is_active boolean default true, phone_prefix text, postal_format text, postal_regex text);
create table public.geo_regions (code text, country_code text, name text, ascii_name text, short_code text);
create table public.city_references (country_code text, name text, ascii_name text, admin1_code text, population int);
insert into public.countries (alpha2, name, phone_prefix) values ('DO', 'Dominican Republic', '1'), ('HT', 'Haiti', '509');
create table public.products (id uuid primary key, seller_id uuid);
create table public.checkout_sessions (id uuid primary key, status text not null default 'COMPLETED');
alter table public.payments add checkout_session_id uuid;
create sequence public.order_number start 100001;
alter table public.orders add public_number bigint default nextval('public.order_number'), add lifecycle_status text default 'OPEN';
create table public.order_address_snapshots (order_id uuid, address_type text, recipient_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text, status text not null default 'ACTIVE');
create table public.nx_order_cancellations (seller_order_id uuid, status text);
create table public.seller_ship_from_addresses (id uuid primary key, seller_id uuid, contact_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text, status text not null default 'ACTIVE');
create table public.order_shipping_groups (id uuid primary key default gen_random_uuid(), seller_order_id uuid, service_token text, service_name text, carrier_code text, carrier_name text, shipping_provider_code text,
  ship_from_address_id uuid, source_checkout_fulfillment_group_id uuid, created_at timestamptz default now());
create table public.fulfillments (id uuid primary key default gen_random_uuid(), seller_order_id uuid, order_shipping_group_id uuid, status text default 'READY');
create table public.fulfillment_items (fulfillment_id uuid, order_item_id uuid, quantity int);
create table public.checkout_package_plans (id uuid, fulfillment_group_id uuid, status text);
create table public.checkout_packages (package_plan_id uuid, package_sequence int, weight_value numeric, weight_unit text, length_value numeric, width_value numeric, height_value numeric, dimension_unit text, declared_value_amount numeric, declared_value_currency text);
alter table public.shipments alter id set default gen_random_uuid(), alter status set default 'PENDING', alter quantities_shipped_applied_at drop default, add created_at timestamptz default clock_timestamp(), add fulfillment_id uuid,
  add order_shipping_group_id uuid, add shipping_provider_code text, add requested_carrier_code text, add requested_service_token text, add requested_service_name text, add actual_carrier_name text, add actual_service_token text, add actual_service_name text;
create table public.shipment_address_snapshots (shipment_id uuid, address_type text, recipient_name text, company_name text, line1 text, line2 text, city text, region text, postal_code text, country_code text, phone text, email text);
create table public.shipment_packages (id uuid primary key default gen_random_uuid(), shipment_id uuid, package_sequence int, weight_value numeric, weight_unit text, length_value numeric, width_value numeric, height_value numeric,
  dimension_unit text, declared_value_amount numeric, declared_value_currency text);
create table public.shipment_package_items (shipment_package_id uuid, shipment_id uuid, order_item_id uuid, quantity int);
alter table public.shipment_trackings alter id set default gen_random_uuid(), alter current_status set default 'UNKNOWN', add tracking_number text, add carrier_code text;
create function public.mark_shipment_ready(p uuid) returns void language sql as $$ update public.shipments set status = 'READY_TO_SHIP' where id = p $$;
create function public.register_external_tracking(p uuid, p_provider text, p_carrier text, p_number text, p_url text, p_source text) returns uuid language sql as $$
  insert into public.shipment_trackings (shipment_id, tracking_number, carrier_code) values (p, p_number, p_carrier) returning id $$;
create function public.dispatch_shipment(p uuid) returns void language sql as $$ update public.shipments set status = 'SHIPPED', shipped_at = now() where id = p $$;
