-- Reverts supabase/migrations/20261222010000_nexovax_accounting_period_guards.sql.
-- NOT a migration: keep it out of supabase/migrations. Run by hand, in one transaction (psql -1 -v ON_ERROR_STOP=1 -f ...).
-- Restores both functions exactly as they were (20261210090000 and the original schema) and removes the payments guard.
-- No data is touched: closed months stay closed. The race and the two gaps described in the migration come back.
set lock_timeout = '5s';

drop trigger if exists trg_payments_closed_period on public.payments;
drop function if exists public.nx_guard_payment_classification();

CREATE OR REPLACE FUNCTION public.nx_guard_closed_accounting_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.enforce_ledger_entry_draft_batch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_batch_id UUID;
    v_status TEXT;
    v_account_status TEXT;
BEGIN
    v_batch_id := COALESCE(NEW.batch_id, OLD.batch_id);

    SELECT status
      INTO v_status
      FROM public.ledger_batches
     WHERE id = v_batch_id
     FOR SHARE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'LEDGER_BATCH_NOT_FOUND'
            USING ERRCODE = '23503';
    END IF;

    IF v_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'LEDGER_ENTRIES_MUTABLE_ONLY_IN_DRAFT_BATCH'
            USING ERRCODE = 'P0001';
    END IF;

    IF TG_OP <> 'DELETE' THEN
        SELECT status
          INTO v_account_status
          FROM public.ledger_accounts
         WHERE id = NEW.account_id;

        IF v_account_status = 'CLOSED' THEN
            RAISE EXCEPTION 'CANNOT_POST_TO_CLOSED_LEDGER_ACCOUNT'
                USING ERRCODE = 'P0001';
        END IF;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$function$;

reset lock_timeout;
