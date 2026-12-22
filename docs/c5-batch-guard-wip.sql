-- WIP ONLY: partial C5 candidate. Do not deploy.
-- Requires coordinated locks for every writer and validation of TEST/LIVE.
-- It does not protect direct period changes or unrelated ledger mutations.
create or replace function public.nx_guard_closed_accounting_period()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_month date;
begin
  if new.status = 'POSTED' and old.status is distinct from 'POSTED' then
    if current_setting('transaction_isolation') <> 'read committed' then
      raise exception 'PERIOD_ISOLATION_UNSUPPORTED'
        using errcode = 'P0001';
    end if;
    perform pg_advisory_xact_lock_shared(hashtext('nexovax:period-close'));
    select p.period_month into v_month
    from public.nx_accounting_periods p
    where p.status = 'CLOSED'
      and coalesce(new.posted_at, now()) < p.ends_at
    order by p.ends_at limit 1;
    if v_month is not null then
      raise exception 'ACCOUNTING_PERIOD_CLOSED: existe un cierre hasta %; registra la correccion en el mes en curso', to_char(v_month, 'YYYY-MM')
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;