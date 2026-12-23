-- Backfill canonical lead_source values for existing bookings:
--   FabHotels -> 'FabHotels'
--   Hotelzify -> 'Hotelzify'
--   Shobhan   -> 'Shobhan'
--   Dileep    -> 'Dileep' (including legacy 'Dilip')
--   FO Staff  -> 'Walk-In'

-- 1. Normalize legacy 'Dilip' spelling to canonical 'Dileep'
UPDATE public.bookings
SET lead_source = 'Dileep'
WHERE lead_source = 'Dilip';

-- 2. Backfill FabHotels bookings
UPDATE public.bookings
SET lead_source = 'FabHotels'
WHERE (lead_source IS NULL OR TRIM(lead_source) = '' OR LOWER(TRIM(lead_source)) = 'direct')
  AND (
    LOWER(COALESCE(source_channel, '')) LIKE '%fab%'
    OR LOWER(COALESCE(booking_reference, '')) LIKE '%fab%'
    OR LOWER(COALESCE(notes, '')) LIKE '%fabhotel%'
    OR LOWER(COALESCE(internal_notes, '')) LIKE '%fabhotel%'
  );

-- 3. Backfill Hotelzify bookings
UPDATE public.bookings
SET lead_source = 'Hotelzify'
WHERE (lead_source IS NULL OR TRIM(lead_source) = '' OR LOWER(TRIM(lead_source)) = 'direct')
  AND (
    LOWER(COALESCE(source_channel, '')) LIKE '%hotelzify%'
    OR LOWER(COALESCE(notes, '')) LIKE '%hotelzify%'
    OR LOWER(COALESCE(internal_notes, '')) LIKE '%hotelzify%'
  );

-- 4. Backfill Shobhan bookings
UPDATE public.bookings b
SET lead_source = 'Shobhan'
FROM public.profiles p
WHERE b.user_id = p.id
  AND (b.lead_source IS NULL OR TRIM(b.lead_source) = '' OR LOWER(TRIM(b.lead_source)) = 'direct')
  AND (
    LOWER(COALESCE(p.email, '')) = 'shobhan.india@gmail.com'
    OR LOWER(COALESCE(p.username, '')) = 'shobhan.india'
  );

-- 5. Backfill Dileep bookings
UPDATE public.bookings b
SET lead_source = 'Dileep'
FROM public.profiles p
WHERE b.user_id = p.id
  AND (b.lead_source IS NULL OR TRIM(b.lead_source) = '' OR LOWER(TRIM(b.lead_source)) = 'direct')
  AND (
    LOWER(COALESCE(p.email, '')) = 'killamsetti.kumar@gmail.com'
    OR LOWER(COALESCE(p.username, '')) IN ('dileep', 'dilip')
  );

-- 6. Backfill Front Office (fo_staff / reception) bookings as 'Walk-In'
UPDATE public.bookings b
SET lead_source = 'Walk-In'
FROM public.user_roles ur
WHERE b.user_id = ur.user_id
  AND ur.role IN ('fo_staff', 'reception')
  AND (b.lead_source IS NULL OR TRIM(b.lead_source) = '' OR LOWER(TRIM(b.lead_source)) = 'direct')
  AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = b.user_id
      AND (
        LOWER(COALESCE(p.email, '')) IN ('shobhan.india@gmail.com', 'killamsetti.kumar@gmail.com')
        OR LOWER(COALESCE(p.username, '')) IN ('shobhan.india', 'dileep', 'dilip')
      )
  );
