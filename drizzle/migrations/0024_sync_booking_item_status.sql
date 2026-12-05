ALTER TABLE public.booking_items DISABLE TRIGGER guard_booking_item_cancellation;

UPDATE public.booking_items bi SET item_status='Checked-Out', checked_out_at=COALESCE(bi.checked_out_at, b.updated_at, now())
FROM public.bookings b WHERE b.id=bi.booking_id AND b.status='Checked-Out' AND bi.item_status IN ('Confirmed','Checked-In');

UPDATE public.booking_items bi SET item_status='Cancelled'
FROM public.bookings b WHERE b.id=bi.booking_id AND b.status='Cancelled' AND bi.item_status='Confirmed';

ALTER TABLE public.booking_items ENABLE TRIGGER guard_booking_item_cancellation;

CREATE OR REPLACE FUNCTION public.bookings_cascade_terminal_status()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF NEW.status = 'Checked-Out' THEN
    UPDATE public.booking_items SET item_status='Checked-Out', checked_out_at=COALESCE(checked_out_at, now())
    WHERE booking_id=NEW.id AND item_status IN ('Confirmed','Checked-In');
  ELSIF NEW.status IN ('Cancelled','No-Show') THEN
    UPDATE public.booking_items SET item_status=NEW.status::text::public.booking_item_status
    WHERE booking_id=NEW.id AND item_status='Confirmed';
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER bookings_cascade_terminal_status AFTER UPDATE OF status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.bookings_cascade_terminal_status();

CREATE OR REPLACE FUNCTION public.booking_items_derive_parent_checkout()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR NEW.item_status IS NOT DISTINCT FROM OLD.item_status OR NEW.item_status <> 'Checked-Out' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.booking_items WHERE booking_id=NEW.booking_id AND item_status IN ('Confirmed','Checked-In')) THEN
    UPDATE public.bookings SET status='Checked-Out' WHERE id=NEW.booking_id AND status='Checked-In';
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER booking_items_derive_parent_checkout AFTER UPDATE OF item_status ON public.booking_items
FOR EACH ROW EXECUTE FUNCTION public.booking_items_derive_parent_checkout();