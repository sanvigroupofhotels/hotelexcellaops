-- Forward-only fix for DEF-MOD10-001:
-- Enforce least-privilege RLS on staff, staff_attendance, salary_advances, and salary_payments,
-- and reconcile staff.* role_permissions against docs/permissions.md.
-- Property boundaries (0036 restrictive policies) remain intact.

-- 1. Ensure documented Staff permission keys exist
INSERT INTO public.permissions (module, key, label, description, sort_order) VALUES
  ('Staff Management', 'staff.master', 'Staff Master', 'Manage staff profiles, salary structures, bank details, and documents.', 100),
  ('Staff Management', 'staff.attendance', 'Staff Attendance', 'View operational staff attendance and shifts.', 101),
  ('Staff Management', 'staff.salary', 'Staff Salary', 'Manage payroll, salary payments, and staff advances.', 102),
  ('Staff Management', 'staff.kiosk', 'Attendance Kiosk', 'Access attendance kiosk and clock-in/out.', 103),
  ('Staff Management', 'staff.self_service', 'Staff Self-Service', 'Access personal My HR profile, attendance, leaves, and payslips.', 104)
ON CONFLICT (key) DO NOTHING;

-- 2. Reconcile role_permissions for staff.* (never grant master/attendance/salary to housekeeping/kitchen;
--    only staff.attendance + staff.kiosk + staff.self_service to fo_staff; full staff.* to admin/owner)
DELETE FROM public.role_permissions
WHERE role_key IN ('fo_staff', 'reception', 'housekeeping', 'kitchen', 'staff')
  AND permission_key IN ('staff.master', 'staff.salary');

DELETE FROM public.role_permissions
WHERE role_key IN ('housekeeping', 'kitchen', 'staff')
  AND permission_key = 'staff.attendance';

INSERT INTO public.role_permissions (role_key, permission_key) VALUES
  ('admin', 'staff.master'),
  ('admin', 'staff.attendance'),
  ('admin', 'staff.salary'),
  ('admin', 'staff.kiosk'),
  ('admin', 'staff.self_service'),
  ('owner', 'staff.master'),
  ('owner', 'staff.attendance'),
  ('owner', 'staff.salary'),
  ('owner', 'staff.kiosk'),
  ('owner', 'staff.self_service'),
  ('fo_staff', 'staff.attendance'),
  ('fo_staff', 'staff.kiosk'),
  ('fo_staff', 'staff.self_service'),
  ('housekeeping', 'staff.kiosk'),
  ('housekeeping', 'staff.self_service'),
  ('kitchen', 'staff.kiosk'),
  ('kitchen', 'staff.self_service')
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- 3. public.staff — remove permissive SELECT (true); restrict strictly to effective staff.master permission
--    (honors explicit per-user denials; employees read own profile via auth-bound My HR server functions)
DROP POLICY IF EXISTS staff_select_all ON public.staff;
DROP POLICY IF EXISTS staff_select_authorized ON public.staff;
CREATE POLICY staff_select_authorized ON public.staff
  FOR SELECT TO authenticated
  USING ('staff.master' IN (SELECT public.my_permissions()));

-- 4. public.staff_attendance — remove permissive SELECT (true); restrict raw GPS/selfie rows to effective staff.master
--    (FO Staff consumes operational attendance via getOperationalAttendanceViewFn; employees via My HR server functions)
DROP POLICY IF EXISTS attendance_select_all ON public.staff_attendance;
DROP POLICY IF EXISTS attendance_select_authorized ON public.staff_attendance;
CREATE POLICY attendance_select_authorized ON public.staff_attendance
  FOR SELECT TO authenticated
  USING ('staff.master' IN (SELECT public.my_permissions()));

-- 5. public.salary_advances — remove permissive SELECT (true); restrict strictly to effective staff.salary
--    and gate admin inserts with effective staff.salary (honoring explicit denials & 0069 Super Admin)
DROP POLICY IF EXISTS advances_select_all ON public.salary_advances;
DROP POLICY IF EXISTS advances_select_authorized ON public.salary_advances;
CREATE POLICY advances_select_authorized ON public.salary_advances
  FOR SELECT TO authenticated
  USING ('staff.salary' IN (SELECT public.my_permissions()));

DROP POLICY IF EXISTS advances_insert_admin ON public.salary_advances;
CREATE POLICY advances_insert_admin ON public.salary_advances
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    AND auth.uid() = user_id
    AND 'staff.salary' IN (SELECT public.my_permissions())
  );

-- 6. public.salary_payments — remove permissive SELECT (true) and broad frontdesk_data_restriction;
--    restrict strictly to effective staff.salary and gate admin inserts with effective staff.salary
--    (employees read own payslips via auth-bound My HR server functions)
DROP POLICY IF EXISTS salary_select_all ON public.salary_payments;
DROP POLICY IF EXISTS frontdesk_data_restriction ON public.salary_payments;
DROP POLICY IF EXISTS salary_select_authorized ON public.salary_payments;
CREATE POLICY salary_select_authorized ON public.salary_payments
  FOR SELECT TO authenticated
  USING ('staff.salary' IN (SELECT public.my_permissions()));

DROP POLICY IF EXISTS salary_insert_admin ON public.salary_payments;
CREATE POLICY salary_insert_admin ON public.salary_payments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    AND auth.uid() = user_id
    AND 'staff.salary' IN (SELECT public.my_permissions())
  );
