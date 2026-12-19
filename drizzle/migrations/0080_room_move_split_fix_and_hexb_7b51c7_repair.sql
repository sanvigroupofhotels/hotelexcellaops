-- Migration 0080: Fix split_room_assignment zero-night bug, disable sweep_stay_completed, and repair HEXB-7B51C7

-- 1. Fix split_room_assignment RPC to prevent zero-night/negative segments and expand end_date to booking.check_out
CREATE OR REPLACE FUNCTION public.split_room_assignment(
  p_booking_id uuid,
  p_old_assignment_id uuid,
  p_new_room_id uuid,
  p_effective_date date DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_old public.booking_room_assignments%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
  v_effective date;
  v_new_end date;
  v_new_id uuid;
BEGIN
  SELECT * INTO v_old
  FROM public.booking_room_assignments
  WHERE id = p_old_assignment_id AND booking_id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found for booking %', p_old_assignment_id, p_booking_id;
  END IF;

  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking % not found', p_booking_id;
  END IF;

  v_effective := COALESCE(p_effective_date, (now() AT TIME ZONE 'Asia/Kolkata')::date);

  -- Pre-arrival move: replace in place when the segment hasn't started yet
  IF v_effective <= v_old.start_date THEN
    UPDATE public.booking_room_assignments
    SET room_id = p_new_room_id
    WHERE id = v_old.id;

    IF v_old.booking_item_id IS NOT NULL THEN
      UPDATE public.booking_items
      SET assigned_room_id = p_new_room_id
      WHERE id = v_old.booking_item_id;
    END IF;

    RETURN v_old.id;
  END IF;

  v_new_end := GREATEST(COALESCE(v_old.end_date, v_booking.check_out), v_booking.check_out);

  IF v_new_end <= v_effective THEN
    v_new_end := v_booking.check_out;
  END IF;

  IF v_new_end <= v_effective THEN
    RAISE EXCEPTION 'Cannot split room assignment: effective date (%) must be strictly before departure date (%)', v_effective, v_new_end;
  END IF;

  -- Close the old segment at v_effective
  UPDATE public.booking_room_assignments
  SET end_date = v_effective,
      ended_reason = 'room_change',
      released_at = now()
  WHERE id = v_old.id;

  -- Insert the new active segment from v_effective through v_new_end
  INSERT INTO public.booking_room_assignments (
    booking_id,
    booking_item_id,
    room_id,
    start_date,
    end_date,
    ended_reason,
    occupant_name,
    occupant_phone,
    property_id
  )
  VALUES (
    v_old.booking_id,
    v_old.booking_item_id,
    p_new_room_id,
    v_effective,
    v_new_end,
    NULL,
    v_old.occupant_name,
    v_old.occupant_phone,
    v_old.property_id
  )
  RETURNING id INTO v_new_id;

  IF v_old.booking_item_id IS NOT NULL THEN
    UPDATE public.booking_items
    SET assigned_room_id = p_new_room_id
    WHERE id = v_old.booking_item_id;
  END IF;

  RETURN v_new_id;
END;
$$;

-- 2. Disable sweep_stay_completed permanently (checkouts must be manual and auditable)
CREATE OR REPLACE FUNCTION public.sweep_stay_completed()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  -- Automated stay checkout disabled per policy: checkouts must be manual and auditable
  RETURN 0;
END;
$$;

-- 3. Data repair for HEXB-7B51C7
DELETE FROM public.booking_item_activities WHERE booking_item_id = '13fd6f1c-3313-4c7a-8f67-045d2c88b0ed';
DELETE FROM public.booking_items WHERE id = '13fd6f1c-3313-4c7a-8f67-045d2c88b0ed';

UPDATE public.booking_items
SET
  item_status = 'Checked-In',
  removed_at = NULL,
  removed_reason = NULL,
  assigned_room_id = '6f40edd0-628b-4478-aafa-62b8f9981ba4',
  subtotal = 12000,
  nights = 4,
  check_in = '2026-12-15',
  check_out = '2026-12-19'
WHERE id = 'aba58fe2-54e1-49bf-9d76-3973418ee31f';

UPDATE public.booking_room_assignments
SET
  room_id = '862e3ff0-6a7c-4dbc-938e-6dcc9e1a4bdc',
  start_date = '2026-12-15',
  end_date = '2026-12-18',
  ended_reason = 'room_change'
WHERE id = '2b29bd2b-e268-4a07-8e47-8c6a9fb0c4f9';

UPDATE public.booking_room_assignments
SET
  booking_item_id = 'aba58fe2-54e1-49bf-9d76-3973418ee31f',
  room_id = '6f40edd0-628b-4478-aafa-62b8f9981ba4',
  start_date = '2026-12-18',
  end_date = '2026-12-19',
  ended_reason = NULL
WHERE id = '84b7a2f9-f0a7-471f-b33e-44d4f7fee7f7';

UPDATE public.bookings
SET
  status = 'Checked-In',
  total_amount = 12000,
  check_in = '2026-12-15',
  check_out = '2026-12-19'
WHERE id = 'a32fbd20-0081-46be-a7fe-419b48f654b9';
