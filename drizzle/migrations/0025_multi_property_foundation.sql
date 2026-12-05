-- Phase 1: multi-property foundation. Existing Hotel Excella data remains
-- attached to hotel-excella; Sunrise Inn is added as a separate property.

CREATE TABLE IF NOT EXISTS public.properties (
  id text PRIMARY KEY,
  name text NOT NULL,
  code text NOT NULL UNIQUE,
  booking_prefix text NOT NULL DEFAULT 'HEXB-',
  invoice_prefix text NOT NULL DEFAULT 'INV-',
  phone text DEFAULT '+91 9985908131',
  address text DEFAULT 'Visakhapatnam, Andhra Pradesh',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.properties ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.properties TO authenticated;
GRANT ALL ON public.properties TO service_role;

DROP POLICY IF EXISTS "Allow authenticated read properties" ON public.properties;
CREATE POLICY "Allow authenticated read properties"
  ON public.properties FOR SELECT TO authenticated
  USING (active OR public.is_admin());

DROP POLICY IF EXISTS "Allow admin write properties" ON public.properties;
CREATE POLICY "Allow admin write properties"
  ON public.properties FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP TRIGGER IF EXISTS properties_set_updated_at ON public.properties;
CREATE TRIGGER properties_set_updated_at
  BEFORE UPDATE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.properties (id, name, code, booking_prefix, invoice_prefix, phone)
VALUES
  ('hotel-excella', 'Hotel Excella', 'HEX', 'HEXB-', 'INV-', '+91 9985908131'),
  ('hotel-the-sunrise-inn', 'Hotel The Sunrise Inn', 'TSI', 'TSIB-', 'INV-TSI-', '+91 9985908131')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  code = EXCLUDED.code,
  booking_prefix = EXCLUDED.booking_prefix,
  invoice_prefix = EXCLUDED.invoice_prefix,
  phone = EXCLUDED.phone,
  updated_at = now();

-- Existing records are Hotel Excella records. The property-aware unique keys
-- allow both hotels to use the same room category or room number in future.
ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella'
  REFERENCES public.properties(id);
ALTER TABLE public.rooms DROP CONSTRAINT IF EXISTS rooms_room_number_key;
ALTER TABLE public.rooms DROP CONSTRAINT IF EXISTS rooms_property_room_number_key;
ALTER TABLE public.rooms
  ADD CONSTRAINT rooms_property_room_number_key UNIQUE (property_id, room_number);

ALTER TABLE public.room_rates
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella'
  REFERENCES public.properties(id);
ALTER TABLE public.room_rates DROP CONSTRAINT IF EXISTS room_rates_pkey;
ALTER TABLE public.room_rates DROP CONSTRAINT IF EXISTS room_rates_property_room_type_key;
ALTER TABLE public.room_rates
  ADD CONSTRAINT room_rates_property_room_type_key PRIMARY KEY (property_id, room_type);

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella'
  REFERENCES public.properties(id);

ALTER TABLE public.booking_items
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella'
  REFERENCES public.properties(id);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS assigned_property_id text
  REFERENCES public.properties(id);

CREATE INDEX IF NOT EXISTS rooms_property_id_idx ON public.rooms(property_id);
CREATE INDEX IF NOT EXISTS bookings_property_id_idx ON public.bookings(property_id);
CREATE INDEX IF NOT EXISTS booking_items_property_id_idx ON public.booking_items(property_id);

-- `room_rates` has default/weekday/weekend rates in this schema; it does not
-- have `base_rate` or `max_occupancy` columns.
INSERT INTO public.room_rates (property_id, room_type, default_rate)
VALUES
  ('hotel-the-sunrise-inn', 'Deluxe Single', 2250),
  ('hotel-the-sunrise-inn', 'Deluxe Double', 2500)
ON CONFLICT (property_id, room_type) DO UPDATE SET
  default_rate = EXCLUDED.default_rate,
  updated_at = now();

-- rooms.user_id is required by the existing room schema. Attribute Sunrise
-- inventory to the first owner/admin, falling back to an existing profile.
DO $$
DECLARE
  v_owner_id uuid;
BEGIN
  SELECT ur.user_id INTO v_owner_id
  FROM public.user_roles ur
  WHERE ur.role::text IN ('admin', 'owner')
  ORDER BY ur.created_at NULLS LAST
  LIMIT 1;

  IF v_owner_id IS NULL THEN
    SELECT id INTO v_owner_id FROM public.profiles ORDER BY created_at LIMIT 1;
  END IF;

  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Cannot seed Sunrise Inn rooms until an admin/owner profile exists';
  END IF;

  INSERT INTO public.rooms (property_id, user_id, room_number, floor, room_type, active)
  VALUES
    ('hotel-the-sunrise-inn', v_owner_id, '101', 1, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '103', 1, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '104', 1, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '201', 2, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '202', 2, 'Deluxe Single', true),
    ('hotel-the-sunrise-inn', v_owner_id, '203', 2, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '204', 2, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '205', 2, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '206', 2, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '301', 3, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '302', 3, 'Deluxe Single', true),
    ('hotel-the-sunrise-inn', v_owner_id, '303', 3, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '304', 3, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '305', 3, 'Deluxe Double', true),
    ('hotel-the-sunrise-inn', v_owner_id, '306', 3, 'Deluxe Double', true)
  ON CONFLICT (property_id, room_number) DO UPDATE SET
    floor = EXCLUDED.floor,
    room_type = EXCLUDED.room_type,
    active = EXCLUDED.active,
    updated_at = now();
END $$;
