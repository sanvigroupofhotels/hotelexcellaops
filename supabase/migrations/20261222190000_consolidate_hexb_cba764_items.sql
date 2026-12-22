-- Data repair for HEXB-CBA764: consolidate 4 fragmented 1-night Oak Room items
-- (two for 2026-12-22..23 and two for 2026-12-23..24) into two 2-night items
-- (2026-12-22..24, Oak Room, subtotal 3500 each, total 7000).
-- Idempotent: safely no-ops if HEXB-CBA764 does not exist or is already consolidated.
DO $$
DECLARE
  v_booking_id uuid;
  v_item_ids uuid[];
  v_keep_1 uuid;
  v_keep_2 uuid;
  v_drop_ids uuid[];
BEGIN
  SELECT id
    INTO v_booking_id
    FROM public.bookings
   WHERE booking_reference = 'HEXB-CBA764'
     AND deleted_at IS NULL
   LIMIT 1;

  IF v_booking_id IS NULL THEN
    RETURN;
  END IF;

  SELECT array_agg(id ORDER BY check_in ASC, position ASC, created_at ASC)
    INTO v_item_ids
    FROM public.booking_items
   WHERE booking_id = v_booking_id
     AND COALESCE(item_status, 'Confirmed') NOT IN ('Removed', 'Cancelled')
     AND nights = 1
     AND check_in IN ('2026-12-22', '2026-12-23');

  IF v_item_ids IS NULL OR array_length(v_item_ids, 1) <> 4 THEN
    RETURN;
  END IF;

  v_keep_1 := v_item_ids[1];
  v_keep_2 := v_item_ids[2];
  v_drop_ids := ARRAY[v_item_ids[3], v_item_ids[4]];

  DELETE FROM public.booking_room_assignments
   WHERE booking_id = v_booking_id
     AND booking_item_id = ANY(v_drop_ids);

  DELETE FROM public.booking_items
   WHERE id = ANY(v_drop_ids);

  UPDATE public.booking_items
     SET check_in = '2026-12-22',
         check_out = '2026-12-24',
         nights = 2,
         room_type = 'Oak Room',
         rooms = 1,
         rate = 1750,
         subtotal = 3500,
         position = CASE WHEN id = v_keep_1 THEN 0 ELSE 1 END,
         updated_at = now()
   WHERE id IN (v_keep_1, v_keep_2);
END $$;
