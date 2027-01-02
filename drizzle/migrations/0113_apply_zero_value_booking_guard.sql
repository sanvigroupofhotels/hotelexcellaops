-- Enforce ₹0 booking / 100% discount restriction at the database boundary
-- so direct PostgREST inserts/updates cannot bypass the client-side guard.
CREATE OR REPLACE FUNCTION public.enforce_zero_value_booking_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_uid uuid;
  caller_email text;
  is_super_admin boolean := false;
BEGIN
  -- Only restrict zero or negative booking amounts
  IF COALESCE(NEW.amount, 0) > 0 THEN
    RETURN NEW;
  END IF;

  -- Trusted server-side service_role writes remain allowed
  IF current_setting('request.jwt.claim.role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  caller_uid := auth.uid();
  IF caller_uid IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = caller_uid
        AND ur.role = 'admin'::public.app_role
    ) INTO is_super_admin;

    IF NOT is_super_admin THEN
      SELECT lower(u.email) INTO caller_email
      FROM auth.users u
      WHERE u.id = caller_uid;
      is_super_admin := (caller_email = 'shobhan.india@gmail.com');
    END IF;
  END IF;

  IF NOT is_super_admin THEN
    RAISE EXCEPTION 'Only Super Admin is authorized to create a ₹0 booking or grant 100%% discount.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_zero_value_booking_guard ON public.bookings;
CREATE TRIGGER trg_enforce_zero_value_booking_guard
  BEFORE INSERT OR UPDATE OF amount ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_zero_value_booking_guard();
