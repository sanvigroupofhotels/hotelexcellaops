-- MOD-11 PR B (DEF-MOD11-002): Enforce effective my_permissions() on app_settings writes.

CREATE OR REPLACE FUNCTION public.can_write_app_setting(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_admin()
    AND (
      CASE
        WHEN p_key ~ '^branding(:|$)' THEN 'settings.branding'
        WHEN p_key ~ '^(ops_settings|business_date|hr_settings)(:|$)' THEN 'settings.operations'
        WHEN p_key ~ '^payment_settings(:|$)' THEN 'settings.payment_settings'
        WHEN p_key ~ '^(documents_retention|audit_log_retention|recycle_bin_retention)(:|$)' THEN 'settings.documents'
        ELSE 'settings.general'
      END
    ) IN (SELECT public.my_permissions());
$$;

DROP POLICY IF EXISTS "Admins can write settings" ON public.app_settings;
CREATE POLICY "Admins can write settings"
  ON public.app_settings
  FOR ALL
  TO authenticated
  USING (public.can_write_app_setting(key))
  WITH CHECK (public.can_write_app_setting(key));
