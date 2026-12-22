-- Ensayo C5: migracion 20261222010000 y su reversion con roles representativos. Todo en una transaccion con ROLLBACK.
-- Ejecutar solo con guards-roles.sh (sustituye @@GUARDS@@ y @@DOWN@@ por los archivos de supabase/).
\set ON_ERROR_STOP on
\set VERBOSITY terse
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

begin;
do $$ begin
  if current_database() <> 'c5_tx_test_20261222' or inet_server_addr() is not null or current_setting('listen_addresses') <> ''
     or current_setting('cron.launch_active_jobs') <> 'off' or exists (select 1 from public.ledger_batches) or exists (select 1 from public.payments) or exists (select 1 from public.orders) then
    raise exception 'NOT_THE_EMPTY_SYNTHETIC_DATABASE';
  end if;
end $$;

-- Login de la API como en 20261118163000 (miembro de nexovax_api_runtime). BYPASSRLS confirmado en produccion el 22-12-2026.
create role c5_api_bypass nologin bypassrls in role nexovax_api_runtime;
create role c5_api_rls nologin in role nexovax_api_runtime;

create function pg_temp.try(p_role text, p_sql text) returns text language plpgsql as $$
begin
  begin
    perform set_config('role', p_role, true);
    execute p_sql;
    perform set_config('role', 'none', true);
    return 'OK';
  exception when others then
    return sqlerrm;
  end;
end $$;
create function pg_temp.expect(p_name text, p_role text, p_sql text, p_like text) returns void language plpgsql as $$
declare r text := pg_temp.try(p_role, p_sql);
begin
  if r not like p_like then raise exception 'FAIL % [%]: % (esperado %)', p_name, p_role, r, p_like; end if;
  raise notice 'PASS % [%]: %', p_name, p_role, r;
end $$;
create function pg_temp.id(p text) returns uuid language sql immutable as $$ select md5('c5-roles-' || p)::uuid $$;
create function pg_temp.post(p text) returns text language sql as $$ select format('select public.post_ledger_batch(%L)', pg_temp.id(p)) $$;
create function pg_temp.draft(p text, p_order text default null) returns void language plpgsql as $$
begin
  insert into public.ledger_batches(id, batch_type, currency_code, source_type, idempotency_key, order_id) values (pg_temp.id(p), 'C5_TEST', 'XTS', 'C5_TEST', 'c5-roles-' || p, pg_temp.id(p_order));
  insert into public.ledger_entries(batch_id, line_number, account_id, currency_code, side, amount, entry_key)
  values (pg_temp.id(p), 1, pg_temp.id('acc-d'), 'XTS', 'DEBIT', 10, p || '-d'), (pg_temp.id(p), 2, pg_temp.id('acc-c'), 'XTS', 'CREDIT', 10, p || '-c');
end $$;
create function pg_temp.period(p_status text, p_from interval, p_to interval) returns void language plpgsql as $$
begin
  delete from public.nx_accounting_periods where period_month = '2001-01-01';
  insert into public.nx_accounting_periods(period_month, time_zone, starts_at, ends_at, status, closed_at) values ('2001-01-01', 'UTC', now() + p_from, now() + p_to, p_status, now());
end $$;

insert into public.currencies(code, name, decimal_places, is_active) values ('XTS', 'C5 test', 2, true);
insert into public.ledger_account_definitions(code, account_class, normal_side, owner_scope, description) values ('C5D','ASSET','DEBIT','PLATFORM','C5 debit'), ('C5C','LIABILITY','CREDIT','PLATFORM','C5 credit');
insert into public.ledger_accounts(id, definition_code, currency_code) values (pg_temp.id('acc-d'),'C5D','XTS'), (pg_temp.id('acc-c'),'C5C','XTS');
-- Pedidos y pagos sin su cadena de checkout: FKs y triggers desactivados solo para crear el fixture.
alter table public.payments drop constraint fk_payments_calculation_checkout, drop constraint fk_payments_checkout_customer,
  drop constraint payments_platform_provider_account_id_fkey, drop constraint payments_provider_configuration_id_fkey;
set local session_replication_role = replica;
insert into public.orders(id, checkout_session_id, customer_id, currency_code, creation_idempotency_key, source_calculation_run_id)
select pg_temp.id(o), gen_random_uuid(), gen_random_uuid(), 'XTS', 'c5-' || o, gen_random_uuid() from unnest(array['o-posted','o-posted2','o-empty']) o;
insert into public.payments(id, checkout_session_id, customer_id, provider_configuration_id, platform_provider_account_id, provider_code, environment, source_calculation_run_id, expected_amount, currency_code, capture_method, charge_strategy, transfer_timing, idempotency_key)
select pg_temp.id(p), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'STRIPE', e, gen_random_uuid(), 10, 'XTS', 'AUTOMATIC', 'PLATFORM_CHARGE', 'DEFERRED', 'c5-' || p
from (values ('p-test','TEST'), ('p-test-empty','TEST'), ('p-live','LIVE')) v(p, e);
set local session_replication_role = origin;
select pg_temp.draft('b' || n) from generate_series(1, 6) n;
select pg_temp.draft('bo', 'o-posted'), pg_temp.draft('bo2', 'o-posted2');

\echo == Guarda actual (HEAD)
select pg_temp.period('CLOSED', '-1 day', '1 day');
select pg_temp.expect('actual: cierre bloquea', 'c5_api_bypass', pg_temp.post('b1'), 'ACCOUNTING_PERIOD_CLOSED%');
select pg_temp.expect('actual: sin BYPASSRLS no ve el lote', 'c5_api_rls', pg_temp.post('b1'), 'LEDGER_BATCH_NOT_FOUND%');
select pg_temp.expect('actual: service_role falla por permisos', 'service_role', pg_temp.post('b1'), 'permission denied for table nx_accounting_periods%');
select pg_temp.period('REOPENED', '-1 day', '1 day');
select pg_temp.expect('actual: service_role falla incluso abierto', 'service_role', pg_temp.post('b1'), 'permission denied for table nx_accounting_periods%');
select pg_temp.expect('actual: API postea', 'c5_api_bypass', pg_temp.post('b1'), 'OK');
select pg_temp.expect('actual: se puede sacar una entrada de un lote POSTED', 'postgres', format('do $x$ begin update public.ledger_entries set batch_id=%L, line_number=9 where batch_id=%L and line_number=1; raise exception ''HOLE''; end $x$', pg_temp.id('b2'), pg_temp.id('b1')), 'HOLE');

\echo == Migracion aplicada dos veces por postgres
-- En la copia postgres no es dueno de la base; en Supabase si. Solo dentro de esta transaccion.
grant create on schema public to postgres;
set local role postgres;
@@GUARDS@@
@@GUARDS@@
reset role;
select pg_temp.expect('nueva: API postea con mes abierto', 'c5_api_bypass', pg_temp.post('b2'), 'OK');
select pg_temp.expect('nueva: service_role postea con mes abierto', 'service_role', pg_temp.post('b3'), 'OK');
select pg_temp.expect('nueva: API postea lotes con pedido', 'c5_api_bypass', pg_temp.post('bo') || ';' || pg_temp.post('bo2'), 'OK');
select pg_temp.period('CLOSED', '-1 day', '1 day');
select pg_temp.expect('nueva: cierre bloquea', 'c5_api_bypass', pg_temp.post('b4'), 'ACCOUNTING_PERIOD_CLOSED%');
select pg_temp.expect('nueva: cierre bloquea', 'service_role', pg_temp.post('b4'), 'ACCOUNTING_PERIOD_CLOSED%');
select pg_temp.expect('nueva: entrada en lote POSTED', 'c5_api_bypass', format('insert into public.ledger_entries(batch_id,line_number,account_id,currency_code,side,amount,entry_key) values (%L,3,%L,''XTS'',''DEBIT'',1,''x'')', pg_temp.id('b2'), pg_temp.id('acc-d')), 'LEDGER_ENTRIES_MUTABLE_ONLY_IN_DRAFT_BATCH%');
select pg_temp.expect('nueva: sacar entrada de lote POSTED', 'postgres', format('update public.ledger_entries set batch_id=%L, line_number=9 where batch_id=%L and line_number=1', pg_temp.id('b5'), pg_temp.id('b2')), 'LEDGER_ENTRIES_MUTABLE_ONLY_IN_DRAFT_BATCH%');
select pg_temp.expect('nueva: vincular pago TEST a pedido ya cerrado', 'c5_api_bypass', format('update public.payments set order_id=%L where id=%L', pg_temp.id('o-posted'), pg_temp.id('p-test')), 'ACCOUNTING_PERIOD_CLOSED%');
select pg_temp.expect('nueva: vincular pago TEST a pedido sin asientos', 'c5_api_bypass', format('update public.payments set order_id=%L where id=%L', pg_temp.id('o-empty'), pg_temp.id('p-test-empty')), 'OK');
select pg_temp.expect('nueva: vincular pago LIVE a pedido ya cerrado', 'c5_api_bypass', format('update public.payments set order_id=%L where id=%L', pg_temp.id('o-posted2'), pg_temp.id('p-live')), 'OK');
select pg_temp.period('CLOSED', '1 day', '2 days');
select pg_temp.expect('nueva: bloquea antes de un cierre posterior', 'c5_api_bypass', pg_temp.post('b5'), 'ACCOUNTING_PERIOD_CLOSED%');
select pg_temp.period('CLOSED', '-2 days', '-1 day');
select pg_temp.expect('nueva: mes siguiente al cierre postea', 'c5_api_bypass', pg_temp.post('b6'), 'OK');
select pg_temp.expect('restricciones diferidas', 'none', 'set constraints all immediate', 'OK');

\echo == Reversion
set local role postgres;
@@DOWN@@
reset role;
select pg_temp.expect('revertida: definiciones originales', 'none', $q$do $x$ begin
  if (select string_agg(md5(prosrc), ',' order by proname) from pg_proc where proname in ('enforce_ledger_entry_draft_batch','nx_guard_closed_accounting_period') and not prosecdef) <> '833e9f62eed6bc3fe1338a8608a722fa,aa3808c38a036b98871342048e6109dd'
     or to_regprocedure('public.nx_guard_payment_classification()') is not null then raise exception 'DIFFERENT'; end if; end $x$ $q$, 'OK');
select pg_temp.period('REOPENED', '-1 day', '1 day');
select pg_temp.expect('revertida: API postea', 'c5_api_bypass', pg_temp.post('b4'), 'OK');
rollback;
