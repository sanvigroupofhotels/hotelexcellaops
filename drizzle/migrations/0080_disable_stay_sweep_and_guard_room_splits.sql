CREATE OR REPLACE FUNCTION public.sweep_stay_completed()
RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RETURN 0;
END;
$$;
COMMENT ON FUNCTION public.sweep_stay_completed() IS 'DEPRECATED: automatic checkout disabled; staff must perform an auditable manual checkout.';
DO $migration$
DECLARE original text; patched text;
BEGIN
  SELECT pg_get_functiondef('public.split_room_assignment(uuid,uuid,uuid,date)'::regprocedure) INTO original;
  patched := replace(original, '  v_new_id uuid;', '  v_new_id uuid;
  v_new_end date;');
  patched := replace(patched, 'SELECT id, check_in, check_out INTO v_booking', 'SELECT id, check_in, check_out, property_id INTO v_booking');
  patched := replace(patched, '  IF v_old.start_date < v_business', '  IF NOT EXISTS (SELECT 1 FROM public.rooms WHERE id = p_new_room_id AND property_id = v_booking.property_id) THEN
    RAISE EXCEPTION ''Target room must belong to the booking property'';
  END IF;
  IF v_old.ended_reason IS NOT NULL THEN
    RAISE EXCEPTION ''Cannot move an ended room assignment'';
  END IF;
  v_new_end := GREATEST(COALESCE(v_old.end_date, v_booking.check_out), v_booking.check_out);
  IF v_new_end <= v_effective AND v_booking.check_in <> v_booking.check_out THEN
    RAISE EXCEPTION ''Cannot move room: effective date (%) must be before departure date (%)'', v_effective, v_new_end;
  END IF;

  IF v_old.start_date < v_business');
  patched := replace(patched, 'v_user, v_effective, v_old.end_date, v_old.item_id', 'v_user, v_effective, v_new_end, v_old.item_id');
  IF patched = original OR position('v_user, v_effective, v_new_end, v_old.item_id' in patched) = 0 THEN
    RAISE EXCEPTION 'Room split definition does not match the verified migration preconditions';
  END IF;
  EXECUTE patched;
END;
$migration$;