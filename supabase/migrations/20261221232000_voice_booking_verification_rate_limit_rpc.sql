-- Atomic, serverless-safe rate limiter for Voice AI guest booking verification attempts.
-- Uses a transaction-scoped advisory lock per call_id so concurrent requests cannot race past p_max_attempts.

CREATE OR REPLACE FUNCTION public.consume_voice_booking_verification_attempt(
  p_call_id uuid,
  p_property_id text,
  p_window_minutes integer DEFAULT 15,
  p_max_attempts integer DEFAULT 5
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_call_exists boolean;
  v_count integer;
  v_action_id uuid;
  v_window_start timestamptz := now() - make_interval(mins => GREATEST(1, COALESCE(p_window_minutes, 15)));
  v_max integer := GREATEST(1, COALESCE(p_max_attempts, 5));
BEGIN
  IF p_call_id IS NULL OR COALESCE(btrim(p_property_id), '') = '' THEN
    RAISE EXCEPTION 'call_id and property_id are required';
  END IF;

  -- Serialize all concurrent verification attempts for the same call session.
  PERFORM pg_advisory_xact_lock(hashtext(p_call_id::text));

  SELECT EXISTS (
    SELECT 1
    FROM public.voice_calls
    WHERE id = p_call_id
      AND property_id = p_property_id
  ) INTO v_call_exists;

  IF NOT v_call_exists THEN
    RAISE EXCEPTION 'Call session not found for property';
  END IF;

  SELECT COUNT(*)::integer
  INTO v_count
  FROM public.voice_actions
  WHERE call_id = p_call_id
    AND property_id = p_property_id
    AND action_type = 'booking_verification_attempt'
    AND created_at >= v_window_start;

  IF v_count >= v_max THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'attempts', v_count,
      'max_attempts', v_max
    );
  END IF;

  INSERT INTO public.voice_actions (
    call_id,
    property_id,
    action_type,
    status,
    idempotency_key
  )
  VALUES (
    p_call_id,
    p_property_id,
    'booking_verification_attempt',
    'failed',
    'bk_attempt_' || p_call_id::text || '_' || gen_random_uuid()::text
  )
  RETURNING id INTO v_action_id;

  RETURN jsonb_build_object(
    'allowed', true,
    'attempts', v_count + 1,
    'max_attempts', v_max,
    'action_id', v_action_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_voice_booking_verification_attempt(uuid, text, integer, integer) TO service_role;
