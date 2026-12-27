#!/usr/bin/env bash
# Migracion C5 con COMMIT, carreras entre dos sesiones y reversion, en un clon desechable de la base sintetica.
# Crea y borra solo c5_migration_check. Nunca contra Render, Supabase ni produccion.
set -euo pipefail
c="${1:-c5-service2-20261222}"; src=c5_tx_test_20261222; db=c5_migration_check
sb="$(cd "$(dirname "$0")/../../supabase" && pwd)"; v=20261222010000_nexovax_accounting_period_guards
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$c")" = "none 0" ] || { echo "El contenedor $c no esta aislado" >&2; exit 1; }
sql() { docker exec -i "$c" psql -XqAt -v ON_ERROR_STOP=1 -v VERBOSITY=terse -h /var/run/postgresql -U supabase_admin -d "$db" "$@" 2>&1; }
admin() { docker exec "$c" psql -XqAt -v ON_ERROR_STOP=1 -h /var/run/postgresql -U supabase_admin -d postgres -c "$1"; }
schema() { docker exec "$c" pg_dump -s -h /var/run/postgresql -U supabase_admin -d "$db" | grep -vE '^\\(un)?restrict '; }
apply() { { echo 'set role postgres;'; cat "$1"; } | sql -1; }
ok() { echo "PASS $1"; }; fail() { echo "FAIL $1: $2" >&2; exit 1; }
like() { case "$2" in *"$3"*) ok "$1: $3";; *) fail "$1" "$2 (esperado $3)";; esac; }
[ -z "$(admin "select 1 from pg_database where datname='$db'")" ] || { echo "$db ya existe: revisala antes de repetir" >&2; exit 1; }
admin "create database $db template $src"
tmp="$(mktemp -d)"; trap 'wait; admin "drop database if exists $db"; rm -rf "$tmp"' EXIT

sql <<'S'
grant create on schema public to postgres;
insert into public.currencies(code, name, decimal_places, is_active) values ('XTS', 'C5 test', 2, true);
insert into public.ledger_account_definitions(code, account_class, normal_side, owner_scope, description) values ('C5D','ASSET','DEBIT','PLATFORM','C5'), ('C5C','LIABILITY','CREDIT','PLATFORM','C5');
insert into public.ledger_accounts(id, definition_code, currency_code) values (md5('d')::uuid,'C5D','XTS'), (md5('c')::uuid,'C5C','XTS');
insert into public.ledger_batches(id, batch_type, currency_code, source_type, idempotency_key) select md5('b'||n)::uuid,'C5_TEST','XTS','C5_TEST','c5-'||n from generate_series(1,4) n;
insert into public.ledger_entries(batch_id, line_number, account_id, currency_code, side, amount, entry_key)
select md5('b'||n)::uuid, l, md5(a)::uuid, 'XTS', s, 5, n||a from generate_series(1,4) n, (values (1,'d','DEBIT'),(2,'c','CREDIT')) x(l,a,s);
insert into public.nx_accounting_periods(period_month, time_zone, starts_at, ends_at, status) values ('2001-01-01','UTC', now()-interval '1 day', now()+interval '1 day','REOPENED');
S
sql <<'S'
-- Pedido con asientos y pago TEST sin vincular; sin su cadena de checkout.
begin;
set local session_replication_role = replica;
insert into public.orders(id, checkout_session_id, customer_id, currency_code, creation_idempotency_key, source_calculation_run_id) values (md5('o')::uuid, gen_random_uuid(), gen_random_uuid(), 'XTS', 'c5-o', gen_random_uuid());
insert into public.payments(id, checkout_session_id, customer_id, provider_configuration_id, platform_provider_account_id, provider_code, environment, source_calculation_run_id, expected_amount, currency_code, capture_method, charge_strategy, transfer_timing, idempotency_key)
values (md5('p')::uuid, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'STRIPE', 'TEST', gen_random_uuid(), 5, 'XTS', 'AUTOMATIC', 'PLATFORM_CHARGE', 'DEFERRED', 'c5-p');
commit;
insert into public.ledger_batches(id, batch_type, currency_code, source_type, idempotency_key, order_id) values (md5('b5')::uuid,'C5_TEST','XTS','C5_TEST','c5-5', md5('o')::uuid);
insert into public.ledger_entries(batch_id, line_number, account_id, currency_code, side, amount, entry_key) values (md5('b5')::uuid,1,md5('d')::uuid,'XTS','DEBIT',5,'5d'),(md5('b5')::uuid,2,md5('c')::uuid,'XTS','CREDIT',5,'5c');
S
lock="select 1 from pg_advisory_xact_lock(hashtext('nexovax:period-close'));"
set_status() { echo "update public.nx_accounting_periods set status='$1' where period_month='2001-01-01';"; }
post() { echo "select 'posted' from public.post_ledger_batch(md5('b$1')::uuid);"; }
# El cierre sigue abierto (sin COMMIT) mientras otra sesion postea.
link="update public.payments set order_id=md5('o')::uuid where id=md5('p')::uuid returning 'linked';"
close_then() { { echo "begin; $lock $(set_status CLOSED) select pg_sleep(2); commit;" | sql >/dev/null; } & sleep 0.7; echo "$1" | sql || true; wait $!; set_status REOPENED | sql; }

post 5 | sql >/dev/null
schema > "$tmp/before"
like 'antes: el lote se cuela durante un cierre' "$(close_then "$(post 1)")" 'posted'
apply "$sb/migrations/$v.sql"; schema > "$tmp/up1"; ok 'migracion aplicada'
apply "$sb/migrations/$v.sql"; schema > "$tmp/up2"; cmp -s "$tmp/up1" "$tmp/up2" && ok 'migracion repetible' || fail 'migracion repetible' 'el esquema cambia'
cmp -s "$tmp/before" "$tmp/up1" && fail 'migracion' 'no cambio nada'
like 'despues: el lote espera al cierre y se rechaza' "$(close_then "$(post 2)")" 'ACCOUNTING_PERIOD_CLOSED'
{ echo "begin; $(post 3) select pg_sleep(2); commit;" | sql >/dev/null; } & sleep 0.7
like 'despues: el cierre espera al lote y lo ve' "$(echo "begin; $lock select 'b3='||status from public.ledger_batches where id=md5('b3')::uuid; rollback;" | sql)" 'b3=POSTED'; wait
like 'despues: el pago TEST espera al cierre y se rechaza' "$(close_then "$link")" 'ACCOUNTING_PERIOD_CLOSED'
{ echo "begin; $link select pg_sleep(2); commit;" | sql >/dev/null; } & sleep 0.7
like 'despues: el cierre espera al pago y lo ve' "$(echo "begin; $lock select 'vinculado='||(order_id is not null) from public.payments where id=md5('p')::uuid; rollback;" | sql)" 'vinculado=true'; wait
like 'REPEATABLE READ se rechaza' "$(echo "begin isolation level repeatable read; $(post 4)" | sql || true)" 'PERIOD_ISOLATION_UNSUPPORTED'
apply "$sb/rollbacks/$v.down.sql"; schema > "$tmp/down"
diff "$tmp/before" "$tmp/down" >&2 && ok 'reversion: esquema identico al inicial' || fail 'reversion' 'el esquema difiere'
apply "$sb/rollbacks/$v.down.sql"; ok 'reversion repetible'
