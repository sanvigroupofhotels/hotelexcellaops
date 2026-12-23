-- ============================================================================
-- Conversion Outbox Automated Scheduler (FOR REVIEW ONLY — DO NOT APPLY YET)
--
-- Schedules a 5-minute pg_cron + pg_net invocation of:
--   POST https://ops.hotelexcella.in/api/public/conversion-outbox-dispatch
--
-- Fail-closed activation:
--   Dispatch remains DISABLED after applying this migration until an explicit
--   activation sets `app_settings` key `conversion_outbox_dispatch_enabled` = 'true'.
--
-- Prerequisites before applying:
--   1. Store `CONVERSION_DISPATCH_SECRET` in Supabase Vault (`vault.secrets`)
--      under name = 'CONVERSION_DISPATCH_SECRET'.
--   2. `pg_cron`, `pg_net`, and `supabase_vault` extensions enabled.
--
-- Activation & Kill-switches:
--   - Activate:   INSERT INTO public.app_settings (key, value) VALUES ('conversion_outbox_dispatch_enabled', '"true"'::jsonb)
--                 ON CONFLICT (key) DO UPDATE SET value = '"true"'::jsonb;
--   - Soft pause: UPDATE public.app_settings SET value = '"false"'::jsonb WHERE key = 'conversion_outbox_dispatch_enabled';
--   - Hard stop:  SELECT cron.unschedule('conversion-outbox-dispatch');
--
-- Important operational note:
--   net.http_post() queues an asynchronous HTTP request and returns a request_id.
--   A non-null request_id does NOT prove GA4 delivery succeeded; monitoring must
--   inspect `net._http_response`, `cron.job_run_details`, and `public.conversion_events`.
--
-- Monitoring queries:
--   -- 1. pg_cron execution history:
--   SELECT jobid, runid, status, return_message, start_time, end_time
--   FROM cron.job_run_details
--   WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'conversion-outbox-dispatch')
--   ORDER BY start_time DESC LIMIT 20;
--
--   -- 2. pg_net asynchronous HTTP responses:
--   SELECT id, status_code, error_msg, created
--   FROM net._http_response
--   ORDER BY created DESC LIMIT 20;
--
--   -- 3. Outbox queue health:
--   SELECT status, count(*), max(updated_at) AS last_updated
--   FROM public.conversion_events
--   GROUP BY status
--   ORDER BY status;
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.trigger_conversion_outbox_dispatch()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_enabled text;
  v_secret text;
  v_request_id bigint;
BEGIN
  -- 1. Fail-closed opt-in check: missing/null/anything other than 'true' keeps dispatch disabled
  SELECT value::text
  INTO v_enabled
  FROM public.app_settings
  WHERE key = 'conversion_outbox_dispatch_enabled'
  LIMIT 1;

  IF lower(trim(both '"' from coalesce(v_enabled, 'false'))) <> 'true' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'skipped', true,
      'reason', 'kill_switch_disabled'
    );
  END IF;

  -- 2. Read dispatch secret from Supabase Vault (never logged or returned)
  SELECT decrypted_secret
  INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'CONVERSION_DISPATCH_SECRET'
  LIMIT 1;

  IF v_secret IS NULL OR length(trim(v_secret)) = 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'skipped', true,
      'reason', 'missing_vault_dispatch_secret'
    );
  END IF;

  -- 3. Queue asynchronous POST to the conversion outbox worker (10s HTTP timeout)
  SELECT net.http_post(
    url := 'https://ops.hotelexcella.in/api/public/conversion-outbox-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dispatch-secret', v_secret
    ),
    body := '{"limit":25,"lease_seconds":120}'::jsonb,
    timeout_milliseconds := 10000
  )
  INTO v_request_id;

  RETURN jsonb_build_object(
    'ok', true,
    'skipped', false,
    'queued_http_request_id', v_request_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.trigger_conversion_outbox_dispatch() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trigger_conversion_outbox_dispatch() FROM anon;
REVOKE ALL ON FUNCTION public.trigger_conversion_outbox_dispatch() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_conversion_outbox_dispatch() TO service_role;

-- Idempotent 5-minute schedule registration (remains inactive until app_settings opt-in = 'true')
DO $$
BEGIN
  PERFORM cron.unschedule('conversion-outbox-dispatch');
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

SELECT cron.schedule(
  'conversion-outbox-dispatch',
  '*/5 * * * *',
  $$ SELECT public.trigger_conversion_outbox_dispatch(); $$
);
