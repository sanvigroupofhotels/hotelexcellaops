-- MOD-11 PR A (DEF-MOD11-001): Settings confidentiality, dispatch secret isolation,
-- and property-scoped read RLS for public.app_settings.

-- 1. Server-only dispatch config table (zero anon/authenticated access).
CREATE TABLE IF NOT EXISTS public.internal_dispatch_config (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.internal_dispatch_config ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.internal_dispatch_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.internal_dispatch_config TO service_role;

-- 2. Migrate any existing dispatch URLs/secrets out of public.app_settings.
INSERT INTO public.internal_dispatch_config (key, value, updated_at)
SELECT key, value, COALESCE(updated_at, now())
FROM public.app_settings
WHERE key IN (
  'push_dispatch_url',
  'push_dispatch_secret',
  'notification_email_dispatch_url',
  'notification_email_dispatch_secret'
)
  AND COALESCE(value #>> '{}', '') <> ''
ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value,
      updated_at = EXCLUDED.updated_at;

DELETE FROM public.app_settings
WHERE key IN ('push_dispatch_secret', 'notification_email_dispatch_secret');

-- 3. Update SECURITY DEFINER notification dispatch triggers to read from
--    public.internal_dispatch_config (falling back to app_settings for URLs only).
CREATE OR REPLACE FUNCTION public.notifications_dispatch_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  BEGIN
    SELECT value #>> '{}' INTO v_url
      FROM public.internal_dispatch_config WHERE key = 'push_dispatch_url';
    IF v_url IS NULL OR v_url = '' THEN
      SELECT value #>> '{}' INTO v_url
        FROM public.app_settings WHERE key = 'push_dispatch_url';
    END IF;
    SELECT value #>> '{}' INTO v_secret
      FROM public.internal_dispatch_config WHERE key = 'push_dispatch_secret';
    IF v_url IS NULL OR v_url = '' OR v_secret IS NULL OR v_secret = '' THEN
      RETURN NEW;
    END IF;
    PERFORM net.http_post(
      url     := v_url,
      headers := jsonb_build_object('content-type', 'application/json', 'x-dispatch-secret', v_secret),
      body    := jsonb_build_object('notification_id', NEW.id::text)
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.notifications_dispatch_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  v_url text;
  v_secret text;
BEGIN
  BEGIN
    SELECT value #>> '{}' INTO v_url
      FROM public.internal_dispatch_config WHERE key = 'notification_email_dispatch_url';
    IF v_url IS NULL OR v_url = '' THEN
      SELECT value #>> '{}' INTO v_url
        FROM public.app_settings WHERE key = 'notification_email_dispatch_url';
    END IF;
    SELECT value #>> '{}' INTO v_secret
      FROM public.internal_dispatch_config WHERE key = 'notification_email_dispatch_secret';
    IF v_url IS NULL OR v_url = '' OR v_secret IS NULL OR v_secret = '' THEN
      RETURN NEW;
    END IF;
    PERFORM net.http_post(
      url     := v_url,
      headers := jsonb_build_object(
        'content-type', 'application/json',
        'x-dispatch-secret', v_secret
      ),
      body    := jsonb_build_object('notification_id', NEW.id::text)
    );
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END
$func$;

-- 4. Replace unrestricted authenticated SELECT on public.app_settings with
--    property-scoped, non-secret read access.
DROP POLICY IF EXISTS "Anyone signed in can read settings" ON public.app_settings;
DROP POLICY IF EXISTS "Public read app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Authenticated read scoped non-secret app settings" ON public.app_settings;

CREATE POLICY "Authenticated read scoped non-secret app settings"
  ON public.app_settings
  FOR SELECT
  TO authenticated
  USING (
    key !~* '(secret|token|password|api_key|private_key)'
    AND (
      public.is_admin()
      OR (
        key NOT IN (
          'crm',
          'notification_email_recipients',
          'push_dispatch_url',
          'notification_email_dispatch_url'
        )
        AND key !~ '^(documents_retention|audit_log_retention|recycle_bin_retention)(:|$)'
        AND public.has_property_access(
          CASE
            WHEN position(':' IN key) > 0 THEN substring(key FROM position(':' IN key) + 1)
            ELSE 'hotel-excella'
          END
        )
      )
    )
  );
