-- Batch A P0 Security & RLS Hardening
-- STAGED FOR LOVABLE REVIEW & APPLICATION (do not auto-run from client).
-- Preserves 0069 safe Super Admin guard and owner inclusion in public.is_admin().

-- 1. Tighten notifications SELECT RLS (HK-C2 / KT-C1):
--    Remove overly broad `OR NOT public.is_kitchen_role()` so Housekeeping cannot read
--    booking, payment, guest ID, or financial notifications.
DROP POLICY IF EXISTS "notifications_select_role_scoped" ON public.notifications;
CREATE POLICY "notifications_select_role_scoped"
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.can_access_frontdesk_data()
    OR (
      public.has_role(auth.uid(), 'housekeeping'::public.app_role)
      AND (
        entity_type IN ('housekeeping_task', 'laundry', 'maintenance', 'announcement')
        OR type LIKE 'hk_%'
        OR type LIKE 'housekeeping_%'
        OR type LIKE 'maintenance_%'
        OR type LIKE 'laundry_%'
        OR type = 'announcement'
      )
    )
    OR (
      public.has_role(auth.uid(), 'kitchen'::public.app_role)
      AND (
        entity_type IN ('food_order', 'food_kot')
        OR type LIKE 'food_%'
        OR type LIKE '%menu%'
      )
    )
  );

-- 2. Allow front-desk staff (fo_staff) to advance multi-property Night Audit business date
--    keys (`business_date` and `business_date:<property_id>`).
DROP POLICY IF EXISTS "app_settings_fo_business_date_write" ON public.app_settings;
CREATE POLICY "app_settings_fo_business_date_write"
  ON public.app_settings
  FOR UPDATE
  TO authenticated
  USING (
    (key = 'business_date' OR key LIKE 'business_date:%')
    AND public.can_access_frontdesk_data()
  )
  WITH CHECK (
    (key = 'business_date' OR key LIKE 'business_date:%')
    AND public.can_access_frontdesk_data()
  );

-- 3. Tighten complaints SELECT RLS (HK-C3) so non-frontdesk roles without
--    `complaints.view` cannot read guest complaint details.
DROP POLICY IF EXISTS "complaints_select_authorized" ON public.complaints;
CREATE POLICY "complaints_select_authorized"
  ON public.complaints
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.can_access_frontdesk_data()
    OR public.has_permission(auth.uid(), 'complaints.view')
  );
