-- Forward-only follow-up security hardening for MOD-10:
-- Remove legacy client-side kiosk PostgREST write policies on public.staff_attendance.
-- All shared-kiosk (kiosk_face) and My HR (self_kiosk) punches are executed exclusively
-- through the server-side recordUniversalKioskPunchFn (after face verification and
-- effective permission / ownership checks), while Admin/Owner HR edits use
-- attendance_insert_admin / attendance_update_admin (gated on effective staff.master/attendance).
-- Dropping attendance_insert_kiosk and attendance_update_kiosk prevents any fo_staff
-- or authenticated caller from forging or altering another employee's attendance row
-- via direct PostgREST writes in the same property.

DROP POLICY IF EXISTS "attendance_insert_kiosk" ON public.staff_attendance;
DROP POLICY IF EXISTS "attendance_update_kiosk" ON public.staff_attendance;
