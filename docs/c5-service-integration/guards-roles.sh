#!/usr/bin/env bash
# Ensayo de guardas C5 en la base sintetica aislada. Nunca contra Render, Supabase ni produccion.
set -euo pipefail
c="${1:-c5-service2-20261222}"; db=c5_tx_test_20261222
docs="$(cd "$(dirname "$0")/.." && pwd)"
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$c")" = "none 0" ] || { echo "El contenedor $c no esta aislado" >&2; exit 1; }
state() { docker exec "$c" psql -XAt -h /var/run/postgresql -U supabase_admin -d "$db" -c "select (select count(*) from public.nx_accounting_periods), (select count(*) from public.ledger_batches), (select count(*) from public.ledger_entries), (select count(*) from public.orders), (select count(*) from public.payments), (select count(*) from pg_roles where rolname like 'c5\_api%'), (select md5(string_agg(prosrc, '' order by proname)) from pg_proc where proname in ('nx_guard_closed_accounting_period','enforce_ledger_entry_draft_batch','nx_guard_payment_classification'))"; }
before="$(state)"
sb="$docs/../supabase"; v=20261222010000_nexovax_accounting_period_guards
sed -e "/^@@GUARDS@@\$/{r $sb/migrations/$v.sql
d}" -e "/^@@DOWN@@\$/{r $sb/rollbacks/$v.down.sql
d}" "$docs/c5-service-integration/guards-roles.sql" | docker exec -i "$c" psql -Xq -h /var/run/postgresql -U supabase_admin -d "$db" 2>&1
after="$(state)"
[ "$before" = "$after" ] || { echo "La base cambio: $before -> $after" >&2; exit 1; }
echo "Base sin cambios: $after"
