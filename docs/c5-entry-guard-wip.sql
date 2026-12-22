-- WIP: isolated tests only; not a complete C5 migration.
-- Preserve the source batch guard when an entry changes batches.
CREATE OR REPLACE FUNCTION public.enforce_ledger_entry_draft_batch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_batch_ids uuid[];
  v_batch_id uuid;
  v_status text;
  v_account_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_batch_ids := ARRAY[NEW.batch_id];
  ELSIF TG_OP = 'DELETE' THEN
    v_batch_ids := ARRAY[OLD.batch_id];
  ELSE
    SELECT array_agg(id ORDER BY id) INTO v_batch_ids
    FROM (SELECT DISTINCT unnest(ARRAY[OLD.batch_id, NEW.batch_id]) AS id) AS refs;
  END IF;
  FOREACH v_batch_id IN ARRAY v_batch_ids LOOP
    SELECT status INTO v_status
    FROM public.ledger_batches
    WHERE id = v_batch_id
    FOR SHARE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'LEDGER_BATCH_NOT_FOUND' USING ERRCODE = '23503';
    END IF;
    IF v_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'LEDGER_ENTRIES_MUTABLE_ONLY_IN_DRAFT_BATCH' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_account_status
    FROM public.ledger_accounts
    WHERE id = NEW.account_id;
    IF v_account_status = 'CLOSED' THEN
      RAISE EXCEPTION 'CANNOT_POST_TO_CLOSED_LEDGER_ACCOUNT' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

