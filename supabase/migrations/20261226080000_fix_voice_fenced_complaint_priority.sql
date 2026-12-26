-- Forward-only fix for DEF-MOD09-002:
-- Cast v_complaint_priority to public.complaint_priority and map 'urgent' -> 'Critical'
-- (complaint_priority enum values: Low, Medium, High, Critical) in create_fenced_voice_service_ticket.

CREATE OR REPLACE FUNCTION public.create_fenced_voice_service_ticket(
  p_claim_id uuid,
  p_call_id uuid,
  p_property_id text,
  p_lease_token text,
  p_service_table text,
  p_room_id uuid,
  p_booking_id uuid DEFAULT NULL,
  p_customer_id uuid DEFAULT NULL,
  p_owner_user_id uuid DEFAULT NULL,
  p_item_name text DEFAULT '',
  p_quantity integer DEFAULT 1,
  p_priority text DEFAULT 'normal',
  p_requested_by_name text DEFAULT '',
  p_description text DEFAULT '',
  p_category text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_sla_minutes integer DEFAULT 15,
  p_sla_due_at timestamptz DEFAULT NULL,
  p_request_source text DEFAULT 'guest_voice'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim_id uuid;
  v_ticket_id uuid;
  v_complaint_priority public.complaint_priority;
BEGIN
  IF p_claim_id IS NULL OR p_call_id IS NULL OR COALESCE(btrim(p_property_id), '') = '' OR COALESCE(btrim(p_lease_token), '') = '' THEN
    RAISE EXCEPTION 'claim_id, call_id, property_id, and lease_token are required';
  END IF;

  -- Serialize all operations on this claim ID.
  PERFORM pg_advisory_xact_lock(hashtext(p_claim_id::text));

  SELECT id
  INTO v_claim_id
  FROM public.voice_actions
  WHERE id = p_claim_id
    AND call_id = p_call_id
    AND property_id = p_property_id
    AND status = 'pending'
    AND error_code = p_lease_token
  FOR UPDATE;

  IF v_claim_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'lease_lost', true);
  END IF;

  IF p_service_table = 'hk_restock_requests' THEN
    BEGIN
      INSERT INTO public.hk_restock_requests (
        property_id, room_id, item_name, quantity, priority, status,
        requested_by_name, notes, sla_minutes, sla_due_at, request_source
      )
      VALUES (
        p_property_id, p_room_id, p_item_name, GREATEST(1, COALESCE(p_quantity, 1)),
        'normal', 'pending', p_requested_by_name, p_description,
        p_sla_minutes, p_sla_due_at, p_request_source
      )
      RETURNING id INTO v_ticket_id;
    EXCEPTION WHEN undefined_column THEN
      INSERT INTO public.hk_restock_requests (
        property_id, room_id, item_name, quantity, priority, status,
        requested_by_name, notes
      )
      VALUES (
        p_property_id, p_room_id, p_item_name, GREATEST(1, COALESCE(p_quantity, 1)),
        'normal', 'pending', p_requested_by_name, p_description
      )
      RETURNING id INTO v_ticket_id;
    END;
  ELSIF p_service_table = 'housekeeping_tasks' THEN
    BEGIN
      INSERT INTO public.housekeeping_tasks (
        room_id, booking_id, business_date, type, state,
        remarks, sla_minutes, sla_due_at, request_source
      )
      VALUES (
        p_room_id, p_booking_id, COALESCE(p_business_date, CURRENT_DATE),
        'continue_service', 'open', p_description,
        p_sla_minutes, p_sla_due_at, p_request_source
      )
      RETURNING id INTO v_ticket_id;
    EXCEPTION WHEN undefined_column THEN
      INSERT INTO public.housekeeping_tasks (
        room_id, booking_id, business_date, type, state, remarks
      )
      VALUES (
        p_room_id, p_booking_id, COALESCE(p_business_date, CURRENT_DATE),
        'continue_service', 'open', p_description
      )
      RETURNING id INTO v_ticket_id;
    END;
  ELSIF p_service_table = 'complaints' THEN
    IF p_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'owner_user_id is required for complaints';
    END IF;
    v_complaint_priority := CASE lower(COALESCE(NULLIF(btrim(p_priority), ''), 'normal'))
      WHEN 'urgent' THEN 'Critical'::public.complaint_priority
      WHEN 'critical' THEN 'Critical'::public.complaint_priority
      WHEN 'high' THEN 'High'::public.complaint_priority
      WHEN 'medium' THEN 'Medium'::public.complaint_priority
      WHEN 'normal' THEN 'Medium'::public.complaint_priority
      WHEN 'low' THEN 'Low'::public.complaint_priority
      ELSE NULL
    END;
    IF v_complaint_priority IS NULL THEN
      RAISE EXCEPTION 'Invalid complaint priority: %', p_priority;
    END IF;
    BEGIN
      INSERT INTO public.complaints (
        user_id, property_id, complaint_type, booking_id, customer_id,
        category, priority, status, entered_by_name, description,
        issue_type, guest_impacted, sla_minutes, sla_due_at, request_source
      )
      VALUES (
        p_owner_user_id, p_property_id, 'General', p_booking_id, p_customer_id,
        COALESCE(p_category, 'General'), v_complaint_priority, 'Open',
        p_requested_by_name, p_description, 'Guest Complaint', true,
        p_sla_minutes, p_sla_due_at, p_request_source
      )
      RETURNING id INTO v_ticket_id;
    EXCEPTION WHEN undefined_column THEN
      INSERT INTO public.complaints (
        user_id, property_id, complaint_type, booking_id, customer_id,
        category, priority, status, entered_by_name, description,
        issue_type, guest_impacted
      )
      VALUES (
        p_owner_user_id, p_property_id, 'General', p_booking_id, p_customer_id,
        COALESCE(p_category, 'General'), v_complaint_priority, 'Open',
        p_requested_by_name, p_description, 'Guest Complaint', true
      )
      RETURNING id INTO v_ticket_id;
    END;
  ELSE
    RAISE EXCEPTION 'Unsupported service table: %', p_service_table;
  END IF;

  UPDATE public.voice_actions
  SET status = 'succeeded',
      entity_type = p_service_table,
      entity_id = v_ticket_id,
      error_code = NULL
  WHERE id = p_claim_id
    AND status = 'pending'
    AND error_code = p_lease_token;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', v_ticket_id,
    'service_table', p_service_table
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_fenced_voice_service_ticket(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, date, integer, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_fenced_voice_service_ticket(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, date, integer, timestamptz, text) FROM anon;
REVOKE ALL ON FUNCTION public.create_fenced_voice_service_ticket(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, date, integer, timestamptz, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.create_fenced_voice_service_ticket(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, text, integer, text, text, text, text, date, integer, timestamptz, text) TO service_role;
