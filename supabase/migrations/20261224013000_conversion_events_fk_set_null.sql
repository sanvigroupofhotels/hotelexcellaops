-- Ensure existing databases created before PR #213's FK fix replace any
-- ON DELETE CASCADE single-column FK on public.conversion_events(booking_id) -> public.bookings(id)
-- with ON DELETE SET NULL, while leaving composite or unrelated constraints untouched.
DO $$
DECLARE
  rec record;
  v_has_valid_fk boolean := false;
  v_valid_count int := 0;
BEGIN
  IF to_regclass('public.conversion_events') IS NULL OR to_regclass('public.bookings') IS NULL THEN
    RETURN;
  END IF;

  FOR rec IN
    SELECT c.conname, c.confdeltype
    FROM pg_constraint c
    JOIN pg_attribute a_src
      ON a_src.attrelid = c.conrelid
     AND a_src.attnum = c.conkey[1]
    JOIN pg_attribute a_tgt
      ON a_tgt.attrelid = c.confrelid
     AND a_tgt.attnum = c.confkey[1]
    WHERE c.conrelid = 'public.conversion_events'::regclass
      AND c.confrelid = 'public.bookings'::regclass
      AND c.contype = 'f'
      AND array_length(c.conkey, 1) = 1
      AND array_length(c.confkey, 1) = 1
      AND a_src.attname = 'booking_id'
      AND a_tgt.attname = 'id'
    ORDER BY c.conname
  LOOP
    -- Keep at most one canonical ON DELETE SET NULL constraint; drop CASCADE or duplicates.
    IF rec.confdeltype = 'n' AND NOT v_has_valid_fk THEN
      v_has_valid_fk := true;
    ELSE
      EXECUTE format('ALTER TABLE public.conversion_events DROP CONSTRAINT %I', rec.conname);
    END IF;
  END LOOP;

  IF NOT v_has_valid_fk THEN
    ALTER TABLE public.conversion_events
      ADD CONSTRAINT conversion_events_booking_id_fkey
      FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL;
  END IF;

  SELECT count(*)
    INTO v_valid_count
  FROM pg_constraint c
  JOIN pg_attribute a_src
    ON a_src.attrelid = c.conrelid
   AND a_src.attnum = c.conkey[1]
  JOIN pg_attribute a_tgt
    ON a_tgt.attrelid = c.confrelid
   AND a_tgt.attnum = c.confkey[1]
  WHERE c.conrelid = 'public.conversion_events'::regclass
    AND c.confrelid = 'public.bookings'::regclass
    AND c.contype = 'f'
    AND c.confdeltype = 'n'
    AND array_length(c.conkey, 1) = 1
    AND array_length(c.confkey, 1) = 1
    AND a_src.attname = 'booking_id'
    AND a_tgt.attname = 'id';

  IF v_valid_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 ON DELETE SET NULL FK on conversion_events(booking_id) -> bookings(id), found %', v_valid_count;
  END IF;
END $$;
