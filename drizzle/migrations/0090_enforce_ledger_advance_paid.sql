-- Enforce bookings.advance_paid as strictly ledger-derived from booking_payments.
-- Only recompute_booking_advance() may write non-zero/updated values by setting
-- the transaction-local flag heos.allow_advance_paid_write = '1' and resetting
-- it immediately afterward.
-- No historical booking rows are modified or backfilled by this migration.

CREATE OR REPLACE FUNCTION public.recompute_booking_advance(p_booking_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM set_config('heos.allow_advance_paid_write', '1', true);
  UPDATE public.bookings b
  SET advance_paid = COALESCE((
    SELECT
      SUM(CASE WHEN COALESCE(is_refund, false) THEN -amount ELSE amount END)
    FROM public.booking_payments
    WHERE booking_id = p_booking_id
  ), 0)
  WHERE b.id = p_booking_id;
  PERFORM set_config('heos.allow_advance_paid_write', '0', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('heos.allow_advance_paid_write', '0', true);
    RAISE;
END $function$;

CREATE OR REPLACE FUNCTION public.guard_booking_advance_paid()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('heos.allow_advance_paid_write', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.advance_paid, 0) <> 0 THEN
      RAISE EXCEPTION 'Direct non-zero advance_paid on INSERT is not permitted; insert booking_payments instead (recompute_booking_advance).'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.advance_paid IS DISTINCT FROM OLD.advance_paid THEN
      RAISE EXCEPTION 'Direct update to bookings.advance_paid is not permitted; modify booking_payments instead (recompute_booking_advance).'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_guard_booking_advance_paid ON public.bookings;
CREATE TRIGGER trg_guard_booking_advance_paid
  BEFORE INSERT OR UPDATE OF advance_paid ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_booking_advance_paid();
