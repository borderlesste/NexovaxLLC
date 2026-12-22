#!/usr/bin/env bash
# Backend local y backend anterior a C5, commit c1bf214 (en paralelo), contra clones desechables con la migracion C5 aplicada.
# Crea y borra solo c5_service_check_local y c5_service_check_head. Nunca contra Render, Supabase ni produccion.
set -euo pipefail
c="${1:-c5-service2-20261222}"; image="${2:-public.ecr.aws/supabase/studio:2026.08.17-sha-0c1da8f}"
base=c1bf2146505301bee9082abdb8778e3a548314f4
root="$(cd "$(dirname "$0")/../.." && pwd)"
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$c")" = "none 0" ] || { echo "El contenedor $c no esta aislado" >&2; exit 1; }
sock="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/run/postgresql"}}{{.Name}}{{end}}{{end}}' "$c")"
pg() { docker exec -i "$c" psql -XqAt -v ON_ERROR_STOP=1 -h /var/run/postgresql -U supabase_admin "$@"; }
tmp="$(mktemp -d)"; made=()
trap 'for d in "${made[@]}"; do pg -d postgres -c "drop database if exists $d"; done; rm -rf "$tmp"' EXIT
for f in admin/accounting-periods.service.ts admin/accounting-periods.controller.ts common/live-orders.ts; do git -C "$root" show "$base:backend/src/$f" > "$tmp/$(basename "$f")"; done
chmod -R a+rX "$tmp"
for b in local head; do
  d="c5_service_check_$b"
  pg -d postgres -c "create database $d template c5_service_test"; made+=("$d")
  pg -d "$d" -c 'grant create on schema public to postgres'
  { echo 'set role postgres;'; cat "$root/supabase/migrations/20261222010000_nexovax_accounting_period_guards.sql"; } | pg -1 -d "$d" 2>/dev/null
done
run() {
  local b="$1"; shift; local w=/w/backend
  docker run --rm --pull=never --network none --read-only --tmpfs /tmp --entrypoint node -w $w -e C5_DB="c5_service_check_$b" -e C5_BACKEND="$b" \
    -v "$sock:/var/run/postgresql" -v "$root/node_modules:/w/node_modules:ro" -v "$root/backend/node_modules:$w/node_modules:ro" \
    -v "$root/backend/src:$w/src:ro" -v "$root/backend/package.json:$w/package.json:ro" -v "$root/backend/tsconfig.json:$w/tsconfig.json:ro" \
    -v "$root/docs/c5-service-integration:$w/test:ro" "$@" "$image" \
    node_modules/jest/bin/jest.js accounting-periods-guards-db --runInBand --cacheDirectory /tmp/jest --transform '{"^.+\\.ts$":["ts-jest",{"isolatedModules":true,"diagnostics":false}]}' > "$tmp/$b.log" 2>&1
}
s=/w/backend/src; rc=0
run local & a=$!
run head -v "$tmp/accounting-periods.service.ts:$s/admin/accounting-periods.service.ts:ro" -v "$tmp/accounting-periods.controller.ts:$s/admin/accounting-periods.controller.ts:ro" -v "$tmp/live-orders.ts:$s/common/live-orders.ts:ro" & h=$!
wait $a || rc=1; wait $h || rc=1
cat "$tmp/local.log" "$tmp/head.log"; exit $rc
