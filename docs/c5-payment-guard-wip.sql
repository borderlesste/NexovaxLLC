-- WIP: prueba local solamente; no desplegar. No cubre configuracion ni rutas externas.
-- Protege cambios TEST/LIVE que pueden alterar saldos anteriores a un cierre.
CREATE OR REPLACE FUNCTION public.c5_guard_payment_classification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $c5$
DECLARE
    affected uuid[] := ARRAY[]::uuid[];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.order_id IS NOT DISTINCT FROM NEW.order_id AND OLD.environment IS NOT DISTINCT FROM NEW.environment THEN RETURN NULL; END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        IF OLD.environment = 'TEST' AND OLD.order_id IS NOT NULL THEN affected := array_append(affected, OLD.order_id); END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        IF NEW.environment = 'TEST' AND NEW.order_id IS NOT NULL THEN affected := array_append(affected, NEW.order_id); END IF;
    END IF;
    IF cardinality(affected) = 0 THEN RETURN NULL; END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'PERIOD_ISOLATION_UNSUPPORTED' USING ERRCODE = 'P0001';
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtext('nexovax:period-close'));
    IF EXISTS (SELECT 1 FROM public.ledger_batches lb JOIN public.nx_accounting_periods cp ON cp.status = 'CLOSED' AND lb.posted_at < cp.ends_at WHERE lb.status = 'POSTED' AND lb.order_id = ANY(affected)) THEN
        RAISE EXCEPTION 'ACCOUNTING_PERIOD_CLOSED' USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
END;
$c5$;
REVOKE ALL ON FUNCTION public.c5_guard_payment_classification() FROM PUBLIC;
CREATE TRIGGER trg_c5_payment_classification AFTER INSERT OR UPDATE OR DELETE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.c5_guard_payment_classification();
