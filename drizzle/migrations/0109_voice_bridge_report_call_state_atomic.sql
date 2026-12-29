-- Atomic PostgreSQL transaction RPC for Voice Sideband Bridge report_call_state
-- so voice_calls and voice_webhook_events update together in one ACID transaction
-- without millisecond-timestamp rollback races.
CREATE OR REPLACE FUNCTION public.report_voice_call_state_atomic(
  p_call_session_id uuid,
  p_property_id text,
  p_next_status text,
  p_error_code text DEFAULT NULL,
  p_webhook_event_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_call record;
  v_evt record;
  v_next_status text := lower(btrim(COALESCE(p_next_status, '')));
  v_cur_status text;
  v_call_provider text;
  v_call_provider_id text;
  v_evt_provider text;
  v_evt_property_id text;
  v_evt_call_id text;
  v_err_code text;
  v_row_count integer;
BEGIN
  IF p_call_session_id IS NULL OR btrim(COALESCE(p_property_id, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'missing_call_or_property_scope');
  END IF;

  IF v_next_status NOT IN ('in_progress', 'sideband_failed') THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'invalid_call_state');
  END IF;

  SELECT id, property_id, status, provider_key, provider_call_id
  INTO v_call
  FROM public.voice_calls
  WHERE id = p_call_session_id
    AND property_id = p_property_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'voice_call_not_found');
  END IF;

  v_cur_status := lower(btrim(COALESCE(v_call.status, '')));
  IF v_cur_status IN ('completed', 'failed', 'ended') THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'invalid_state_transition');
  END IF;

  IF v_cur_status <> v_next_status THEN
    IF v_next_status = 'in_progress' AND v_cur_status NOT IN ('initiated', 'ringing', 'accepted', 'sideband_failed') THEN
      RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'invalid_state_transition');
    END IF;
    IF v_next_status = 'sideband_failed' AND v_cur_status NOT IN ('initiated', 'ringing', 'accepted') THEN
      RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'invalid_state_transition');
    END IF;
  END IF;

  v_call_provider := lower(btrim(COALESCE(v_call.provider_key, '')));
  v_call_provider_id := btrim(COALESCE(v_call.provider_call_id, ''));
  v_err_code := CASE
    WHEN v_next_status = 'sideband_failed' AND btrim(COALESCE(p_error_code, '')) <> ''
      THEN left(p_error_code, 120)
    ELSE NULL
  END;

  IF p_webhook_event_id IS NOT NULL THEN
    SELECT id, property_id, provider_key, payload
    INTO v_evt
    FROM public.voice_webhook_events
    WHERE id = p_webhook_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'webhook_event_scope_mismatch');
    END IF;

    v_evt_provider := lower(btrim(COALESCE(v_evt.provider_key, '')));
    v_evt_property_id := btrim(COALESCE(v_evt.property_id, ''));
    v_evt_call_id := btrim(COALESCE(v_evt.payload->>'provider_call_id', ''));

    IF v_evt_property_id = ''
      OR v_evt_property_id <> p_property_id
      OR v_evt_provider = ''
      OR v_call_provider = ''
      OR v_evt_provider <> v_call_provider
      OR v_evt_call_id = ''
      OR v_call_provider_id = ''
      OR v_evt_call_id <> v_call_provider_id
    THEN
      RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'webhook_event_scope_mismatch');
    END IF;
  END IF;

  IF v_cur_status <> v_next_status THEN
    UPDATE public.voice_calls
    SET
      status = v_next_status,
      error_code = v_err_code,
      updated_at = now()
    WHERE id = p_call_session_id
      AND property_id = p_property_id
      AND lower(status) = v_cur_status;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count <> 1 THEN
      RAISE EXCEPTION 'voice_call_update_conflict';
    END IF;
  END IF;

  IF p_webhook_event_id IS NOT NULL THEN
    IF v_next_status = 'in_progress' THEN
      UPDATE public.voice_webhook_events
      SET
        processed_at = now(),
        processing_error = NULL
      WHERE id = p_webhook_event_id
        AND property_id = p_property_id
        AND lower(provider_key) = v_call_provider;
    ELSE
      UPDATE public.voice_webhook_events
      SET
        processing_error = COALESCE(v_err_code, 'sideband_failed')
      WHERE id = p_webhook_event_id
        AND property_id = p_property_id
        AND lower(provider_key) = v_call_provider;
    END IF;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count <> 1 THEN
      RAISE EXCEPTION 'webhook_event_not_updated';
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'http_status', 200);
END;
$$;

REVOKE ALL ON FUNCTION public.report_voice_call_state_atomic(uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_voice_call_state_atomic(uuid, text, text, text, uuid) TO service_role;
