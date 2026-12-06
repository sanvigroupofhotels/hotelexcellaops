CREATE OR REPLACE FUNCTION public.sync_booking_room_details_from_items()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking_id uuid;
  v_summary text;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_booking_id := COALESCE(NEW.booking_id, OLD.booking_id);
  IF v_booking_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT string_agg(part, ', ' ORDER BY first_pos)
  INTO v_summary
  FROM (
    SELECT
      COALESCE(NULLIF(trim(room_type), ''), 'Room') || ' × ' || SUM(GREATEST(1, COALESCE(rooms, 1)))::text AS part,
      MIN(COALESCE(position, 0)) AS first_pos
    FROM public.booking_items
    WHERE booking_id = v_booking_id
      AND COALESCE(item_status::text, '') <> 'Removed'
    GROUP BY COALESCE(NULLIF(trim(room_type), ''), 'Room')
  ) agg;

  IF v_summary IS NOT NULL THEN
    UPDATE public.bookings
    SET room_details = v_summary
    WHERE id = v_booking_id
      AND room_details IS DISTINCT FROM v_summary;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.sync_booking_room_details_from_items() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_items_sync_room_details ON public.booking_items;
CREATE TRIGGER trg_booking_items_sync_room_details
  AFTER INSERT OR UPDATE OF item_status, room_type, rooms OR DELETE ON public.booking_items
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_booking_room_details_from_items();

DO $$
DECLARE
  v_booking_id CONSTANT uuid := '0806a014-583d-4601-bf40-1203031a9f50';
  v_restored record;
  v_items_total numeric := 0;
  v_discount numeric := 0;
  v_tax_rate numeric := 0.05;
  v_total_override numeric := NULL;
  v_taxes_included boolean := false;
  v_effective_items numeric := 0;
  v_effective_discount numeric := 0;
  v_base numeric := 0;
  v_subtotal numeric := 0;
  v_taxes numeric := 0;
  v_amount numeric := 0;
  v_room_details text := NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bookings WHERE id = v_booking_id) THEN
    RETURN;
  END IF;

  FOR v_restored IN
    UPDATE public.booking_items
    SET item_status = 'Confirmed',
        removed_at = NULL,
        removed_reason = NULL
    WHERE booking_id = v_booking_id
      AND item_status = 'Removed'
    RETURNING id, position, room_type
  LOOP
    INSERT INTO public.booking_item_activities (
      item_id, booking_id, action, field, old_value, new_value, summary, metadata
    ) VALUES (
      v_restored.id, v_booking_id, 'item_restored', 'item_status', 'Removed', 'Confirmed',
      'Room item restored (HEXB-5F30AF recovery)',
      jsonb_build_object(
        'migration', '0032_restore_hexb_5f30af_and_room_details_sync_trigger',
        'position', v_restored.position,
        'room_type', v_restored.room_type
      )
    );
  END LOOP;

  SELECT
    COALESCE(discount, 0),
    COALESCE(NULLIF(tax_rate, 0), 0.05),
    total_override,
    COALESCE(taxes_included, false)
  INTO v_discount, v_tax_rate, v_total_override, v_taxes_included
  FROM public.bookings
  WHERE id = v_booking_id;

  SELECT
    COALESCE(SUM(COALESCE(subtotal, 0)), 0),
    string_agg(part, ', ' ORDER BY first_pos)
  INTO v_items_total, v_room_details
  FROM (
    SELECT
      SUM(COALESCE(subtotal, 0)) AS subtotal,
      COALESCE(NULLIF(trim(room_type), ''), 'Room') || ' × ' || SUM(GREATEST(1, COALESCE(rooms, 1)))::text AS part,
      MIN(COALESCE(position, 0)) AS first_pos
    FROM public.booking_items
    WHERE booking_id = v_booking_id
      AND COALESCE(item_status::text, '') <> 'Removed'
    GROUP BY COALESCE(NULLIF(trim(room_type), ''), 'Room')
  ) agg;

  v_effective_items := v_items_total;
  v_effective_discount := GREATEST(0, v_discount);

  IF v_total_override IS NOT NULL THEN
    IF GREATEST(0, v_total_override) > v_items_total THEN
      v_effective_items := GREATEST(0, v_total_override);
    ELSIF GREATEST(0, v_total_override) < v_items_total THEN
      v_effective_discount := GREATEST(0, v_items_total - GREATEST(0, v_total_override));
    END IF;
  END IF;

  v_base := GREATEST(0, v_effective_items - v_effective_discount);
  IF v_taxes_included THEN
    v_subtotal := ROUND(v_base / (1 + v_tax_rate));
    v_taxes := GREATEST(0, v_base - v_subtotal);
    v_amount := v_base;
  ELSE
    v_subtotal := v_base;
    v_taxes := ROUND(v_base * v_tax_rate);
    v_amount := v_base + v_taxes;
  END IF;

  UPDATE public.bookings
  SET room_details = COALESCE(v_room_details, room_details),
      subtotal = v_subtotal,
      taxes = v_taxes,
      tax_rate = v_tax_rate,
      amount = v_amount
  WHERE id = v_booking_id;
END $$;