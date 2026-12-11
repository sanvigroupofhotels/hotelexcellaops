DROP POLICY IF EXISTS "attendance_insert_kiosk" ON public.staff_attendance;
CREATE POLICY "attendance_insert_kiosk"
  ON public.staff_attendance FOR INSERT TO authenticated
  WITH CHECK (
    (select auth.uid()) = user_id
    AND punch_method IN ('kiosk_face', 'self_kiosk')
    AND date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role((select auth.uid()), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid()))
    )
  );

DROP POLICY IF EXISTS "attendance_update_kiosk" ON public.staff_attendance;
CREATE POLICY "attendance_update_kiosk"
  ON public.staff_attendance FOR UPDATE TO authenticated
  USING (
    date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role((select auth.uid()), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid()))
    )
  )
  WITH CHECK (
    punch_method IN ('kiosk_face', 'self_kiosk')
    AND date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role((select auth.uid()), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid()))
    )
  );

DROP POLICY IF EXISTS "leave_requests_insert_policy" ON public.staff_leave_requests;
CREATE POLICY "leave_requests_insert_policy"
  ON public.staff_leave_requests FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      status = 'Pending'
      AND requested_by = (select auth.uid())
      AND reviewed_by IS NULL
      AND EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid()))
    )
  );

REVOKE EXECUTE ON FUNCTION public.guard_profile_assigned_property() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_menu_item_price_gate() FROM PUBLIC, anon, authenticated;
