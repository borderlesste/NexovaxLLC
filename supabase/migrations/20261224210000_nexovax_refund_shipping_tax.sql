-- Refunds of purchases whose shipping carried tax.
-- When the tax of a country also applies to shipping (Admin → Impuestos), the order keeps the detail needed to give
-- that tax back. The refund then asked for a record of an external tax service that this marketplace does not use, so
-- every refund, cancellation or return of those purchases was refused. The amounts were, and still are, checked by the
-- refund functions; orders that do have such a record keep every check.
-- Additive: changes one line of one function, no data. Stops without changing anything if the installed function is
-- not the version this file knows. Safe to run more than once.

set lock_timeout = '5s';

do $$
declare
  def text := pg_get_functiondef('public.guard_tax_refund_lifecycle()'::regprocedure);
  old_line constant text := 'IF NOT versioned THEN RETURN NEW; END IF;';
  new_line constant text := 'IF NOT versioned OR NOT EXISTS(SELECT 1 FROM public.tax_transactions WHERE order_id=NEW.order_id) THEN RETURN NEW; END IF;';
begin
  if position(new_line in def) > 0 then return; end if; -- this file already ran
  if length(def) - length(replace(def, old_line, '')) <> length(old_line) then
    raise exception 'FUNCTION_CHANGED: guard_tax_refund_lifecycle is not the version this migration knows. Nothing was changed.';
  end if;
  execute replace(def, old_line, new_line);
end $$;
