CREATE OR REPLACE FUNCTION public.bookings_apply_property_prefix()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_prefix text;
BEGIN
  IF NEW.property_id IS NULL OR NEW.property_id = 'hotel-excella' THEN RETURN NEW; END IF;
  SELECT booking_prefix INTO v_prefix FROM public.properties WHERE id = NEW.property_id;
  IF v_prefix IS NOT NULL AND NEW.booking_reference LIKE 'HEXB-%' THEN
    NEW.booking_reference := v_prefix || substring(NEW.booking_reference FROM 6);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bookings_apply_property_prefix ON public.bookings;
CREATE TRIGGER bookings_apply_property_prefix BEFORE INSERT ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.bookings_apply_property_prefix();

CREATE OR REPLACE FUNCTION public.booking_items_inherit_property()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  SELECT b.property_id INTO NEW.property_id FROM public.bookings b WHERE b.id = NEW.booking_id;
  IF NEW.property_id IS NULL THEN NEW.property_id := 'hotel-excella'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS booking_items_inherit_property ON public.booking_items;
CREATE TRIGGER booking_items_inherit_property BEFORE INSERT ON public.booking_items
FOR EACH ROW EXECUTE FUNCTION public.booking_items_inherit_property();

REVOKE EXECUTE ON FUNCTION public.bookings_apply_property_prefix() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.booking_items_inherit_property() FROM PUBLIC, anon, authenticated;