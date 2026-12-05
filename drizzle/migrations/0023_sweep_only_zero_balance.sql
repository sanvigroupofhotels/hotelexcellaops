CREATE OR REPLACE FUNCTION public.sweep_stay_completed()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  WITH due AS (
    SELECT b.id
    FROM public.bookings b
    WHERE b.status = 'Checked-In'::booking_status
      AND (b.check_out::timestamp + interval '17 hours') < now()
      AND COALESCE(b.amount,0)
          + COALESCE((SELECT sum(c.amount) FROM public.booking_charges c WHERE c.booking_id = b.id),0)
          - COALESCE(b.advance_paid,0) = 0
  ), upd AS (
    UPDATE public.bookings b SET status = 'Checked-Out'::booking_status
    FROM due WHERE b.id = due.id
    RETURNING b.id
  ), items AS (
    UPDATE public.booking_items i SET item_status = 'Checked-Out'
    FROM upd WHERE i.booking_id = upd.id AND i.item_status = 'Checked-In'
    RETURNING 1
  )
  SELECT count(*) INTO n FROM upd;
  RETURN COALESCE(n, 0);
END $$;