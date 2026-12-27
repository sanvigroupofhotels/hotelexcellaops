-- Migration 0103: DEF-SEC-005
-- Persistent shared rate-limiting table and atomic RPC for public Guest Portal lookups.

CREATE TABLE IF NOT EXISTS public.portal_lookup_rate_limits (
  client_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);

ALTER TABLE public.portal_lookup_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.portal_lookup_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.portal_lookup_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.consume_portal_lookup_attempt(
  p_client_key text,
  p_window_minutes integer DEFAULT 15,
  p_max_attempts integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key text := coalesce(nullif(lower(trim(p_client_key)), ''), 'anonymous');
  v_now timestamptz := now();
  v_window interval := make_interval(mins => greatest(1, coalesce(p_window_minutes, 15)));
  v_max integer := greatest(1, coalesce(p_max_attempts, 10));
  v_row public.portal_lookup_rate_limits%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('portal_lookup:' || v_key));

  SELECT * INTO v_row
  FROM public.portal_lookup_rate_limits
  WHERE client_key = v_key
  FOR UPDATE;

  IF NOT FOUND OR v_row.window_started_at + v_window <= v_now THEN
    INSERT INTO public.portal_lookup_rate_limits (client_key, window_started_at, attempts)
    VALUES (v_key, v_now, 1)
    ON CONFLICT (client_key) DO UPDATE
      SET window_started_at = EXCLUDED.window_started_at,
          attempts = 1;
    RETURN jsonb_build_object('allowed', true, 'attempts', 1, 'max_attempts', v_max);
  END IF;

  IF v_row.attempts >= v_max THEN
    RETURN jsonb_build_object('allowed', false, 'attempts', v_row.attempts, 'max_attempts', v_max);
  END IF;

  UPDATE public.portal_lookup_rate_limits
  SET attempts = v_row.attempts + 1
  WHERE client_key = v_key;

  RETURN jsonb_build_object('allowed', true, 'attempts', v_row.attempts + 1, 'max_attempts', v_max);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_portal_lookup_attempt(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_portal_lookup_attempt(text, integer, integer) TO service_role;
