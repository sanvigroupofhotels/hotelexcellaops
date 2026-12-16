-- Guarded, idempotent one-time data repair for confirmed booking HEXB-93832B.
-- Aligns the single Oak Room line item (3 nights x Rs. 4,000 = Rs. 12,000)
-- with the agreed all-inclusive package total of Rs. 12,000 and clears the
-- conflicting total_override. Preserves Rs. 3,000 advance (Rs. 9,000 balance).
-- Does not modify any other booking or table.

DO $$
DECLARE
  v_booking_count integer;
  v_booking record;
  v_nights integer;
  v_item_count integer;
  v_item record;
  v_subtotal numeric := round(12000.0 / 1.05); -- 11429 (matches applyTaxes in src/lib/pricing.ts)
  v_taxes numeric := 12000 - round(12000.0 / 1.05); -- 571
BEGIN
  SELECT count(*) INTO v_booking_count
  FROM public.bookings
  WHERE booking_reference = 'HEXB-93832B'
    AND deleted_at IS NULL;

  IF v_booking_count = 0 THEN
    RAISE NOTICE 'HEXB-93832B repair skipped: booking not found.';
    RETURN;
  END IF;

  IF v_booking_count > 1 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected 1 booking, found %.', v_booking_count;
  END IF;

  SELECT id, check_in, check_out, amount, total_override, advance_paid, tax_rate, taxes_included
  INTO v_booking
  FROM public.bookings
  WHERE booking_reference = 'HEXB-93832B'
    AND deleted_at IS NULL
  FOR UPDATE;

  v_nights := (v_booking.check_out::date - v_booking.check_in::date);
  IF v_nights <> 3 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected 3 nights, found %.', v_nights;
  END IF;

  IF coalesce(v_booking.amount, 0) <> 12000 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected booking amount 12000, found %.', v_booking.amount;
  END IF;

  IF coalesce(v_booking.advance_paid, 0) <> 3000 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected advance_paid 3000, found %.', v_booking.advance_paid;
  END IF;

  SELECT count(*) INTO v_item_count
  FROM public.booking_items
  WHERE booking_id = v_booking.id
    AND removed_at IS NULL;

  IF v_item_count <> 1 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected 1 active booking_item, found %.', v_item_count;
  END IF;

  SELECT id, room_type, rooms, rate, subtotal
  INTO v_item
  FROM public.booking_items
  WHERE booking_id = v_booking.id
    AND removed_at IS NULL
  FOR UPDATE;

  IF lower(v_item.room_type) NOT LIKE '%oak%' OR coalesce(v_item.rooms, 0) <> 1 THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: expected 1 Oak Room item, found % x %.', v_item.room_type, v_item.rooms;
  END IF;

  -- Idempotency check
  IF v_booking.total_override IS NULL
     AND coalesce(v_item.rate, 0) = 4000
     AND coalesce(v_item.subtotal, 0) = 12000
     AND coalesce(v_booking.taxes_included, false) = true THEN
    RAISE NOTICE 'HEXB-93832B repair skipped: already reconciled.';
    RETURN;
  END IF;

  -- Guard expected prior state before mutating
  IF coalesce(v_item.subtotal, 0) NOT IN (9000, 12000) THEN
    RAISE EXCEPTION 'HEXB-93832B repair aborted: unexpected prior item subtotal %.', v_item.subtotal;
  END IF;

  UPDATE public.booking_items
  SET rate = 4000,
      subtotal = 12000,
      updated_at = now()
  WHERE id = v_item.id
    AND booking_id = v_booking.id;

  UPDATE public.bookings
  SET amount = 12000,
      total_override = NULL,
      taxes_included = true,
      tax_rate = 0.05,
      subtotal = v_subtotal,
      taxes = v_taxes,
      updated_at = now()
  WHERE id = v_booking.id
    AND booking_reference = 'HEXB-93832B';
END $$;
