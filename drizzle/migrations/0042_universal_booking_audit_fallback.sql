-- Migration 0042: Universal Booking Audit Fallback Trigger & Historical Backfill
-- 1. Backfill missing booking_activities rows (including BE-261202-FB8R and historical bookings)
INSERT INTO public.booking_activities (
  booking_id, actor_name, actor_role, action, from_status, to_status, notes, metadata, created_at
)
SELECT
  b.id,
  COALESCE(NULLIF(b.source_channel, ''), 'System'),
  'system',
  'booking_created',
  NULL,
  COALESCE(NULLIF(b.status::text, ''), 'Confirmed'),
  'Backfilled initial booking record',
  jsonb_build_object(
    'source', COALESCE(b.source_channel, 'System'),
    'reference', b.booking_reference,
    'amount', b.amount
  ),
  COALESCE(b.created_at, now())
FROM public.bookings b
WHERE COALESCE(b.status::text, '') <> 'Draft'
  AND (
    b.booking_reference = 'BE-261202-FB8R'
    OR NOT EXISTS (
      SELECT 1 FROM public.booking_activities ba
      WHERE ba.booking_id = b.id AND ba.action = 'booking_created'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.booking_activities ba
    WHERE ba.booking_id = b.id AND ba.action = 'booking_created'
  );

-- 2. Backfill missing activity_log rows for bookings
INSERT INTO public.activity_log (
  action, page, source, entity_type, entity_id, entity_reference, property_key, actor_name, actor_role, summary, metadata, created_at
)
SELECT
  'booking_created',
  COALESCE(NULLIF(b.source_channel, ''), 'System'),
  'system',
  'booking',
  b.id,
  b.booking_reference,
  COALESCE(NULLIF(b.property_id, ''), 'hotel-excella'),
  COALESCE(NULLIF(b.source_channel, ''), 'System'),
  'system',
  'Backfilled booking · ' || COALESCE(b.booking_reference, b.id::text) || COALESCE(' · ' || NULLIF(b.guest_name, ''), ''),
  jsonb_build_object(
    'guest_name', b.guest_name,
    'guest_phone', b.phone,
    'amount', b.amount,
    'channel', COALESCE(b.source_channel, 'System')
  ),
  COALESCE(b.created_at, now())
FROM public.bookings b
WHERE COALESCE(b.status::text, '') <> 'Draft'
  AND (
    b.booking_reference = 'BE-261202-FB8R'
    OR NOT EXISTS (
      SELECT 1 FROM public.activity_log al
      WHERE al.entity_type = 'booking' AND al.entity_id = b.id AND al.action = 'booking_created'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.activity_log al
    WHERE al.entity_type = 'booking' AND al.entity_id = b.id AND al.action = 'booking_created'
  );

-- 3. Universal safety-net DB trigger ensuring every non-Draft booking always has baseline audit logs
CREATE OR REPLACE FUNCTION public.ensure_booking_created_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prop text;
  v_channel text;
BEGIN
  IF COALESCE(NEW.status::text, '') = 'Draft' THEN
    RETURN NEW;
  END IF;

  v_prop := COALESCE(NULLIF(NEW.property_id, ''), 'hotel-excella');
  v_channel := COALESCE(NULLIF(NEW.source_channel, ''), 'System');

  IF NOT EXISTS (
    SELECT 1 FROM public.booking_activities
    WHERE booking_id = NEW.id AND action = 'booking_created'
  ) THEN
    INSERT INTO public.booking_activities (
      booking_id, actor_name, actor_role, action, from_status, to_status, notes, metadata
    ) VALUES (
      NEW.id,
      v_channel,
      'system',
      'booking_created',
      NULL,
      COALESCE(NULLIF(NEW.status::text, ''), 'Confirmed'),
      'Initial booking record created',
      jsonb_build_object('source', v_channel, 'reference', NEW.booking_reference)
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.activity_log
    WHERE entity_type = 'booking' AND entity_id = NEW.id AND action = 'booking_created'
  ) THEN
    INSERT INTO public.activity_log (
      action, page, source, entity_type, entity_id, entity_reference, property_key, actor_name, actor_role, summary, metadata
    ) VALUES (
      'booking_created',
      v_channel,
      'system',
      'booking',
      NEW.id,
      NEW.booking_reference,
      v_prop,
      v_channel,
      'system',
      'Booking created · ' || COALESCE(NEW.booking_reference, NEW.id::text) || COALESCE(' · ' || NULLIF(NEW.guest_name, ''), ''),
      jsonb_build_object(
        'guest_name', NEW.guest_name,
        'guest_phone', NEW.phone,
        'amount', NEW.amount,
        'channel', v_channel
      )
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ensure_booking_audit ON public.bookings;
CREATE TRIGGER trg_ensure_booking_audit
  AFTER INSERT ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_booking_created_audit();
