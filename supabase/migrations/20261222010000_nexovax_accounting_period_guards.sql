-- NEXOVAX: database guards that keep a closed accounting month closed.
--
-- 20261210090000 blocks posting inside a closed month, but the check could race with a close in progress, fails for
-- service_role (no access to nx_accounting_periods) and does not cover two other ways to change a closed balance.
--
-- * nx_guard_closed_accounting_period (ledger_batches): takes the lock of the period close in shared mode, so a batch
--   and a close can no longer cross; refuses any posting dated before the end of a closed month (opening balances add
--   up every earlier batch); runs as its owner, so it works for every role that posts.
-- * enforce_ledger_entry_draft_batch (ledger_entries): an entry moved to another batch needs BOTH batches in DRAFT.
--   Until now only the destination was checked, so an entry could be taken out of a POSTED batch.
-- * nx_guard_payment_classification (payments, new): linking a TEST payment to an order removes the order from the
--   trial balance (finance.period_close.excludeTestOrders); refused when the order has batches before a closed month end.
--
-- The guards only accept READ COMMITTED (the default): a longer snapshot would not see a close committed meanwhile.
-- Works with the API before and after this change; run it at any time, preferably outside a month close.
-- Idempotent. Revert with supabase/rollbacks/20261222010000_nexovax_accounting_period_guards.down.sql.

-- Give up instead of queueing behind a long transaction and blocking checkout.
set lock_timeout = '5s';

-- The original entry guard is older than this repository: do not overwrite a version we have not seen.
do $$
begin
  if not exists (
    select 1 from pg_proc
     where oid = to_regprocedure('public.enforce_ledger_entry_draft_batch()')
       and (md5(prosrc) = '833e9f62eed6bc3fe1338a8608a722fa' or prosrc like '%v_batch_ids uuid[]%')
  ) then
    raise exception 'ENTRY_GUARD_UNKNOWN_VERSION: review public.enforce_ledger_entry_draft_batch() before applying this migration';
  end if;
end;
$$;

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
      raise exception 'PERIOD_ISOLATION_UNSUPPORTED' using errcode = 'P0001';
    end if;
    -- Same key as AccountingPeriodsService.close/reopen, which take it in exclusive mode.
    perform pg_advisory_xact_lock_shared(hashtext('nexovax:period-close'));
    select p.period_month into v_month from public.nx_accounting_periods p
     where p.status = 'CLOSED' and coalesce(new.posted_at, now()) < p.ends_at
     order by p.ends_at limit 1;
    if v_month is not null then
      raise exception 'ACCOUNTING_PERIOD_CLOSED: el periodo % está cerrado; registra la corrección en el mes en curso.', to_char(v_month, 'YYYY-MM')
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.nx_guard_closed_accounting_period() from public;

create or replace function public.enforce_ledger_entry_draft_batch()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_batch_ids uuid[];
  v_batch_id uuid;
  v_status text;
  v_account_status text;
begin
  if tg_op = 'INSERT' then
    v_batch_ids := array[new.batch_id];
  elsif tg_op = 'DELETE' then
    v_batch_ids := array[old.batch_id];
  else
    -- Always in the same order, so two moves in opposite directions cannot deadlock.
    select array_agg(id order by id) into v_batch_ids
      from (select distinct unnest(array[old.batch_id, new.batch_id]) as id) refs;
  end if;

  foreach v_batch_id in array v_batch_ids loop
    select status into v_status from public.ledger_batches where id = v_batch_id for share;
    if v_status is null then
      raise exception 'LEDGER_BATCH_NOT_FOUND' using errcode = '23503';
    end if;
    if v_status <> 'DRAFT' then
      raise exception 'LEDGER_ENTRIES_MUTABLE_ONLY_IN_DRAFT_BATCH' using errcode = 'P0001';
    end if;
  end loop;

  if tg_op <> 'DELETE' then
    select status into v_account_status from public.ledger_accounts where id = new.account_id;
    if v_account_status = 'CLOSED' then
      raise exception 'CANNOT_POST_TO_CLOSED_LEDGER_ACCOUNT' using errcode = 'P0001';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

create or replace function public.nx_guard_payment_classification()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_orders uuid[] := array[]::uuid[];
  v_month date;
begin
  if tg_op = 'UPDATE' then
    if old.order_id is not distinct from new.order_id and old.environment is not distinct from new.environment then
      return null;
    end if;
    if old.environment = 'TEST' and old.order_id is not null then
      v_orders := array_append(v_orders, old.order_id);
    end if;
  end if;
  if new.environment = 'TEST' and new.order_id is not null then
    v_orders := array_append(v_orders, new.order_id);
  end if;
  if cardinality(v_orders) = 0 then
    return null;
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'PERIOD_ISOLATION_UNSUPPORTED' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock_shared(hashtext('nexovax:period-close'));
  select p.period_month into v_month
    from public.ledger_batches lb
    join public.nx_accounting_periods p on p.status = 'CLOSED' and lb.posted_at < p.ends_at
   where lb.status = 'POSTED' and lb.order_id = any (v_orders)
   order by p.ends_at limit 1;
  if v_month is not null then
    raise exception 'ACCOUNTING_PERIOD_CLOSED: el pedido tiene asientos en el periodo cerrado %; no se puede vincular ni reclasificar un pago de prueba.', to_char(v_month, 'YYYY-MM')
      using errcode = 'P0001';
  end if;
  return null;
end;
$$;
revoke all on function public.nx_guard_payment_classification() from public;

-- Deleting payments is already refused by trg_payments_prevent_delete.
drop trigger if exists trg_payments_closed_period on public.payments;
create trigger trg_payments_closed_period
  after insert or update of order_id, environment on public.payments
  for each row execute function public.nx_guard_payment_classification();

reset lock_timeout;
