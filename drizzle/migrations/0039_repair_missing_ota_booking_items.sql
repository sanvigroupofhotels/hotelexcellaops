-- Migration 0039: Repair missing booking_items for OTA email bookings that suffered schema mismatch during import
INSERT INTO public.booking_items (
  booking_id, position, room_type, rooms, adults, children, check_in, check_out, rate, subtotal, breakfast_included, extra_bed, extra_adults, drivers, pet_size, notes, property_id
)
SELECT
  b.id,
  0,
  'Oak Room',
  1,
  COALESCE(b.adults, 2),
  COALESCE(b.children, 0),
  b.check_in,
  b.check_out,
  COALESCE(b.subtotal, b.amount, 1651) / GREATEST(1, (b.check_out - b.check_in)),
  COALESCE(b.subtotal, b.amount, 1651),
  false,
  0,
  0,
  0,
  'none',
  'Repaired OTA imported room',
  COALESCE(b.property_id, 'hotel-excella')
FROM public.bookings b
WHERE b.booking_reference IN ('HEXB-6C3CBD', 'HEXB-BEC3C5')
  AND NOT EXISTS (SELECT 1 FROM public.booking_items bi WHERE bi.booking_id = b.id);
