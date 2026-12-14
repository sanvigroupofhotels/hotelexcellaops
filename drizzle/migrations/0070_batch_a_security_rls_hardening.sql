-- Batch A (PR #93) corrected application.
-- Housekeeping notification scoping must be RESTRICTIVE: a permissive policy would be OR-ed
-- with the existing broad read policy and restrict nothing.
DROP POLICY IF EXISTS "notifications_select_role_scoped" ON public.notifications;
DROP POLICY IF EXISTS "Restrict housekeeping notifications to operational types" ON public.notifications;
CREATE POLICY "Restrict housekeeping notifications to operational types"
  ON public.notifications
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.can_access_frontdesk_data()
    OR NOT public.has_role((select auth.uid()), 'housekeeping'::public.app_role)
    OR entity_type IN ('housekeeping_task', 'laundry', 'maintenance', 'announcement')
    OR type LIKE 'hk\_%'
    OR type LIKE 'housekeeping\_%'
    OR type LIKE 'maintenance\_%'
    OR type LIKE 'laundry\_%'
    OR type = 'announcement'
  );

-- Complaints: replace the read-everything policy with a role/permission check.
-- Property scoping stays enforced by the existing restrictive policy.
DROP POLICY IF EXISTS "complaints_select_all" ON public.complaints;
DROP POLICY IF EXISTS "complaints_select_authorized" ON public.complaints;
CREATE POLICY "complaints_select_authorized"
  ON public.complaints
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR public.can_access_frontdesk_data()
    OR public.has_permission((select auth.uid()), 'complaints.view')
    OR user_id = (select auth.uid())
  );

-- Business-date write policy from the staged file is intentionally not applied:
-- the live "Ops can update business date" policy is stricter (adds property access).