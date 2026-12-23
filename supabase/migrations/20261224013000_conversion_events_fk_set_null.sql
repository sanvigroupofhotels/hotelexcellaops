-- Ensure existing databases created before PR #213's FK fix replace any
-- ON DELETE CASCADE foreign key on public.conversion_events(booking_id) with ON DELETE SET NULL.
DO $$
DECLARE
  v_conname text;
  v_deltype "char";
BEGIN
  SELECT c.conname, c.confdeltype
    INTO v_conname, v_deltype
  FROM pg_constraint c
  JOIN pg_attribute a
    ON a.attrelid = c.conrelid
   AND a.attnum = ANY (c.conkey)
  WHERE c.conrelid = 'public.conversion_events'::regclass
    AND c.contype = 'f'
    AND a.attname = 'booking_id'
  LIMIT 1;

  IF v_conname IS NOT NULL AND v_deltype <> 'n' THEN
    EXECUTE format('ALTER TABLE public.conversion_events DROP CONSTRAINT %I', v_conname);
    EXECUTE 'ALTER TABLE public.conversion_events ADD CONSTRAINT conversion_events_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL';
  ELSIF v_conname IS NULL AND to_regclass('public.conversion_events') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.conversion_events ADD CONSTRAINT conversion_events_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL';
  END IF;
END $$;
