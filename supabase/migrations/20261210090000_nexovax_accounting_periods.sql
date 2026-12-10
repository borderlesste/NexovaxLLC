-- NEXOVAX: monthly accounting period close.
--
-- Admin → Finanzas → Cierre contable shows the trial balance of a month (opening balance, debits, credits and
-- closing balance per ledger account) and lets the finance team close it once the month has ended. Closing
-- stores a snapshot of the trial balance and locks the period: no ledger batch can be posted with a date inside
-- a closed period (trigger below). Batches always post with the current time, so in practice the lock is a
-- safety net; corrections after a close go in the current month (an adjusting entry), never in the closed one.
-- A period can be reopened by an admin with a reason; both actions are audited.
--
-- * nx_accounting_periods: one row per closed (or reopened) month, with its exact start/end instants in the
--   time zone chosen in setting finance.period_close (kept on the row so a later time-zone change does not
--   move closed months).
-- * Setting finance.period_close (Admin → Configuración → Comisiones → Cierre contable).
-- Only the API (role nexovax_api_runtime) reads and writes the table. Idempotent: safe to run more than once.

create table if not exists public.nx_accounting_periods (
  period_month date primary key check (extract(day from period_month) = 1),
  time_zone text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  status text not null check (status in ('CLOSED', 'REOPENED')),
  closed_at timestamptz,
  closed_by uuid,
  close_note text,
  snapshot jsonb,
  reopened_at timestamptz,
  reopened_by uuid,
  reopen_note text,
  close_count integer not null default 0,
  updated_at timestamptz not null default now()
);
create index if not exists nx_accounting_periods_closed on public.nx_accounting_periods (starts_at, ends_at) where status = 'CLOSED';

alter table public.nx_accounting_periods enable row level security;
revoke all on public.nx_accounting_periods from anon, authenticated;
grant select, insert, update on public.nx_accounting_periods to nexovax_api_runtime;

-- No batch is posted inside a closed month.
create or replace function public.nx_guard_closed_accounting_period()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_month date;
begin
  if new.status = 'POSTED' and old.status is distinct from 'POSTED' then
    select p.period_month into v_month from public.nx_accounting_periods p
     where p.status = 'CLOSED' and coalesce(new.posted_at, now()) >= p.starts_at and coalesce(new.posted_at, now()) < p.ends_at
     limit 1;
    if v_month is not null then
      raise exception 'ACCOUNTING_PERIOD_CLOSED: el periodo % está cerrado; registra la corrección en el mes en curso.', to_char(v_month, 'YYYY-MM')
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_ledger_batches_closed_period on public.ledger_batches;
create trigger trg_ledger_batches_closed_period
  before update of status on public.ledger_batches
  for each row execute function public.nx_guard_closed_accounting_period();

insert into public.system_setting_definitions (key, description, value_type, allowed_scopes, security_class, is_runtime_mutable, is_active)
values ('finance.period_close', 'Cierre contable mensual: zona horaria de los meses, días de espera tras fin de mes y reglas para cerrar.', 'OBJECT', '["GLOBAL"]', 'INTERNAL', true, true)
on conflict (key) do update set description = excluded.description, value_type = excluded.value_type, is_active = true;
