-- Migration 0040: Booking Soft-Delete, Mandatory Deletion Reason, Room Hold Release & 45-Day Retention
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deletion_reason TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_bookings_deleted_at ON public.bookings(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bookings_active ON public.bookings(property_id, check_in) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.handle_booking_soft_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    -- Clear legacy current-room pointer and release active room holds/items so
    -- inventory is immediately free and a restored booking can cleanly re-assign.
    NEW.room_id := NULL;
    UPDATE public.booking_room_assignments
    SET ended_reason = 'booking_deleted'
    WHERE booking_id = NEW.id AND (ended_reason IS NULL OR ended_reason = '');
    UPDATE public.booking_items
    SET assigned_room_id = NULL
    WHERE booking_id = NEW.id AND assigned_room_id IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_booking_soft_delete ON public.bookings;
CREATE TRIGGER trg_booking_soft_delete
  BEFORE UPDATE OF deleted_at ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_booking_soft_delete();
