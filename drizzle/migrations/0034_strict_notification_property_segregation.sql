-- Migration 0034: Strict Multi-Property Notification Segregation & Backfill
-- Ensures every row in public.notifications has a non-null property_id and
-- enforces strict property isolation for staff/reception via RLS.

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS property_id text DEFAULT 'hotel-excella' REFERENCES public.properties(id);

-- Backfill property_id on any legacy / unlabelled rows using entity references
UPDATE public.notifications n
SET property_id = COALESCE(
  NULLIF(trim(n.metadata->>'property_id'), ''),
  (SELECT b.property_id FROM public.bookings b WHERE b.id = n.entity_id LIMIT 1),
  (SELECT b.property_id FROM public.bookings b
   WHERE (n.metadata->>'booking_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND b.id = (n.metadata->>'booking_id')::uuid
   LIMIT 1),
  (SELECT b.property_id FROM public.bookings b
   WHERE (n.metadata->>'draft_booking_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND b.id = (n.metadata->>'draft_booking_id')::uuid
   LIMIT 1),
  (SELECT l.property_id FROM public.leads l WHERE l.id = n.entity_id LIMIT 1),
  (SELECT l.property_id FROM public.leads l
   WHERE (n.metadata->>'lead_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND l.id = (n.metadata->>'lead_id')::uuid
   LIMIT 1),
  (SELECT c.property_id FROM public.complaints c WHERE c.id = n.entity_id LIMIT 1),
  (SELECT c.property_id FROM public.complaints c
   WHERE (n.metadata->>'complaint_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND c.id = (n.metadata->>'complaint_id')::uuid
   LIMIT 1),
  CASE
    WHEN n.entity_reference LIKE 'TSIB-%' THEN 'hotel-the-sunrise-inn'
    WHEN n.entity_reference LIKE 'HEXB-%' THEN 'hotel-excella'
    ELSE NULL
  END,
  'hotel-excella'
)
WHERE n.property_id IS NULL OR length(trim(n.property_id)) = 0;

ALTER TABLE public.notifications
  ALTER COLUMN property_id SET DEFAULT 'hotel-excella',
  ALTER COLUMN property_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_property_id_idx
  ON public.notifications (property_id);

CREATE INDEX IF NOT EXISTS notifications_property_status_created_idx
  ON public.notifications (property_id, status, created_at DESC);

-- Stamp property_id inside notify_lead_abandoned trigger function
CREATE OR REPLACE FUNCTION public.notify_lead_abandoned()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_guest_count int;
  v_amount numeric;
  v_body text;
  v_target_entity_type text;
  v_target_entity_id uuid;
  v_property_id text;
BEGIN
  IF TG_OP <> 'UPDATE' THEN RETURN NEW; END IF;
  IF NEW.status::text = 'Abandoned'
     AND OLD.status::text IS DISTINCT FROM NEW.status::text THEN
    v_guest_count := COALESCE(NEW.adults, 0) + COALESCE(NEW.children, 0);
    IF v_guest_count <= 0 THEN v_guest_count := COALESCE(NEW.rooms, 0); END IF;
    v_amount := COALESCE(NEW.estimated_total, 0);
    v_property_id := COALESCE(NULLIF(trim(NEW.property_id), ''), 'hotel-excella');
    v_body := CONCAT(
      'Guest: ', COALESCE(NEW.guest_name, '—'), E'\n',
      'Phone: ', COALESCE(NEW.phone, '—'), E'\n',
      'Guests: ', COALESCE(v_guest_count::text, '—'), E'\n',
      'Check-In: ', COALESCE(NEW.check_in::text, '—'), E'\n',
      'Check-Out: ', COALESCE(NEW.check_out::text, '—'), E'\n',
      'Booking Value: ₹', trim(to_char(v_amount, 'FM99,99,99,990'))
    );

    IF NEW.booking_id IS NOT NULL THEN
      v_target_entity_type := 'booking';
      v_target_entity_id := NEW.booking_id;
    ELSIF NEW.customer_id IS NOT NULL THEN
      v_target_entity_type := 'customer';
      v_target_entity_id := NEW.customer_id;
    ELSE
      v_target_entity_type := 'lead';
      v_target_entity_id := NEW.id;
    END IF;

    INSERT INTO public.notifications (
      type, title, body, entity_type, entity_id, entity_reference,
      priority, status, audience_role, property_id, metadata
    ) VALUES (
      'lead_abandoned',
      'Lead Abandoned',
      v_body,
      v_target_entity_type,
      v_target_entity_id,
      NEW.phone,
      'high',
      'unread',
      'operations',
      v_property_id,
      jsonb_build_object(
        'property_id', v_property_id,
        'guest_name', NEW.guest_name,
        'phone', NEW.phone,
        'guests', v_guest_count,
        'check_in', NEW.check_in,
        'check_out', NEW.check_out,
        'booking_value', v_amount,
        'source_channel', NEW.source_channel,
        'lead_id', NEW.id,
        'draft_booking_id', NEW.booking_id,
        'customer_id', NEW.customer_id
      )
    );
  END IF;
  RETURN NEW;
END
$function$;

-- Stamp property_id inside process_ota_cancellation RPC
CREATE OR REPLACE FUNCTION public.process_ota_cancellation(
  p_booking_id uuid,
  p_integration_id uuid,
  p_provider text,
  p_external_ref text
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=public
AS $$
DECLARE
  b public.bookings%ROWTYPE;
  v_credit numeric;
  v_refunded numeric;
  v_offset numeric;
  v_changed boolean;
  v_reason text;
  v_property_id text;
BEGIN
  SELECT * INTO b FROM public.bookings WHERE id=p_booking_id FOR UPDATE;
  IF NOT FOUND OR b.integration_id IS DISTINCT FROM p_integration_id OR b.external_ref IS DISTINCT FROM p_external_ref OR p_integration_id IS NULL OR p_provider IS NULL OR length(p_provider)>120 THEN
    RAISE EXCEPTION 'Invalid OTA booking';
  END IF;
  IF b.status::text IN ('Checked-In','Checked-Out','Stay Completed','No-Show')
     OR EXISTS(SELECT 1 FROM public.booking_items WHERE booking_id=b.id AND (checked_in_at IS NOT NULL OR checked_out_at IS NOT NULL OR item_status::text IN ('Checked-In','Checked-Out','Stay Completed'))) THEN
    RAISE EXCEPTION 'OTA cancellation requires manual review: booking has stay history';
  END IF;
  v_property_id := COALESCE(NULLIF(trim(b.property_id), ''), 'hotel-excella');
  v_reason := 'Cancelled on ' || p_provider || ' #' || p_external_ref;
  v_changed := b.status::text <> 'Cancelled';
  PERFORM set_config('heos.ota_cancel_booking', b.id::text, true);
  UPDATE public.bookings SET status='Cancelled', cancel_reason=v_reason, room_id=NULL WHERE id=b.id;
  UPDATE public.booking_items SET item_status='Cancelled', assigned_room_id=NULL WHERE booking_id=b.id;
  DELETE FROM public.booking_room_assignments WHERE booking_id=b.id;
  SELECT COALESCE(sum(amount),0) INTO v_credit FROM public.booking_payments WHERE booking_id=b.id AND NOT is_refund AND ota_import_key='ota-prepaid:'||b.id::text;
  SELECT COALESCE(sum(amount),0) INTO v_refunded FROM public.booking_payments WHERE booking_id=b.id AND is_refund;
  v_offset := greatest(0, v_credit - v_refunded);
  IF v_offset > 0 THEN
    INSERT INTO public.booking_payments(user_id,booking_id,customer_id,amount,payment_mode,collected_by,notes,is_refund,refund_reason,ota_import_key)
    VALUES(b.user_id,b.id,b.customer_id,v_offset,'OTA Refund',p_provider,'OTA ledger offset only; no hotel cash movement',true,v_reason,'ota-refund:'||b.id::text)
    ON CONFLICT(ota_import_key) WHERE ota_import_key IS NOT NULL DO NOTHING;
  END IF;
  UPDATE public.bookings
  SET cancel_refund_amount=(SELECT COALESCE(sum(amount),0) FROM public.booking_payments WHERE ota_import_key='ota-refund:'||b.id::text),
      cancel_refund_mode=CASE WHEN v_credit>0 THEN 'OTA Refund' ELSE NULL END,
      cancel_refund_at=CASE WHEN v_credit>0 THEN COALESCE(cancel_refund_at,now()) ELSE NULL END
  WHERE id=b.id;
  PERFORM public.recompute_booking_advance(b.id);
  IF v_changed THEN
    INSERT INTO public.booking_activities(booking_id,actor_name,actor_role,action,from_status,to_status,notes,metadata)
    VALUES(b.id,'System ('||p_provider||' Sync)','system','booking_cancelled',b.status::text,'Cancelled',v_reason,jsonb_build_object('source','ota_cancellation','integration_id',p_integration_id,'ota_offset',v_offset));
    INSERT INTO public.notifications(type,title,body,entity_type,entity_id,entity_reference,priority,audience_role,status,property_id,metadata)
    VALUES('booking_cancelled','OTA Cancellation · '||b.booking_reference,v_reason||'. OTA prepaid offset: ₹'||v_offset||'.','booking',b.id,b.booking_reference,'high','operations','unread',v_property_id,jsonb_build_object('booking_id',b.id,'property_id',v_property_id,'source',p_provider,'integration_id',p_integration_id));
  END IF;
  PERFORM set_config('heos.ota_cancel_booking','',true);
  RETURN v_offset;
END;
$$;

-- Strict property isolation RLS policy on public.notifications:
-- Staff/reception can only select, insert, or update rows matching their
-- assigned property_id. Admin/Owner can access rows across properties (filtered
-- cleanly in the client by activePropertyId).
DROP POLICY IF EXISTS "Restrict notifications to assigned property" ON public.notifications;
CREATE POLICY "Restrict notifications to assigned property"
  ON public.notifications
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    public.is_admin()
    OR property_id = public.current_assigned_property_id()
  )
  WITH CHECK (
    public.is_admin()
    OR property_id = public.current_assigned_property_id()
  );
