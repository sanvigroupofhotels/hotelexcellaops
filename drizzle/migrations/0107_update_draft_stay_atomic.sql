-- Atomic PostgreSQL transaction RPC for updateDraftStay so parent bookings
-- and child booking_items never diverge on partial update failure.
CREATE OR REPLACE FUNCTION public.update_draft_stay_atomic(
  p_booking_id uuid,
  p_booking jsonb,
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_updated_count integer;
BEGIN
  UPDATE public.bookings
  SET
    check_in = (p_booking->>'check_in')::date,
    check_out = (p_booking->>'check_out')::date,
    adults = COALESCE((p_booking->>'adults')::integer, adults),
    guests = COALESCE((p_booking->>'guests')::integer, guests),
    room_details = COALESCE(p_booking->>'room_details', room_details),
    amount = COALESCE((p_booking->>'amount')::numeric, amount),
    subtotal = COALESCE((p_booking->>'subtotal')::numeric, subtotal),
    taxes = COALESCE((p_booking->>'taxes')::numeric, taxes),
    tax_rate = COALESCE((p_booking->>'tax_rate')::numeric, tax_rate),
    draft_expires_at = COALESCE((p_booking->>'draft_expires_at')::timestamptz, draft_expires_at),
    updated_at = now()
  WHERE id = p_booking_id
    AND status = 'Draft';

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;
  IF v_updated_count <> 1 THEN
    RAISE EXCEPTION 'Draft booking % not found or no longer in Draft status', p_booking_id;
  END IF;

  IF p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
      UPDATE public.booking_items
      SET
        check_in = (v_item->>'check_in')::date,
        check_out = (v_item->>'check_out')::date,
        room_type = COALESCE(v_item->>'room_type', room_type),
        rate = COALESCE((v_item->>'rate')::numeric, rate),
        adults = COALESCE((v_item->>'adults')::integer, adults),
        children = COALESCE((v_item->>'children')::integer, children),
        extra_adults = COALESCE((v_item->>'extra_adults')::integer, extra_adults),
        subtotal = COALESCE((v_item->>'subtotal')::numeric, subtotal),
        updated_at = now()
      WHERE id = (v_item->>'id')::uuid
        AND booking_id = p_booking_id;

      GET DIAGNOSTICS v_updated_count = ROW_COUNT;
      IF v_updated_count <> 1 THEN
        RAISE EXCEPTION 'Draft booking item % not found for booking %', v_item->>'id', p_booking_id;
      END IF;
    END LOOP;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.update_draft_stay_atomic(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_draft_stay_atomic(uuid, jsonb, jsonb) TO service_role;
