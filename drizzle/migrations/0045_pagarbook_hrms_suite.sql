-- Migration 0045: PagarBook-Inspired HRMS Suite
-- Adds property-scoped shifts & leave requests, pay models, statutory components,
-- partial advance recovery, Cashbook links, AI face recognition fields, and ESS/Kiosk permissions.

-- ============================================================================
-- 1. Property-scoped shift templates (public.staff_shifts)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id),
  name text NOT NULL,
  code text,
  start_time time NOT NULL,
  end_time time NOT NULL,
  is_overnight boolean NOT NULL DEFAULT false,
  grace_minutes integer NOT NULL DEFAULT 15 CHECK (grace_minutes >= 0),
  half_day_threshold_minutes integer NOT NULL DEFAULT 240 CHECK (half_day_threshold_minutes >= 0),
  late_fine_type text NOT NULL DEFAULT 'per_occurrence' CHECK (late_fine_type IN ('none','per_occurrence','per_minute')),
  late_fine_amount numeric(10,2) NOT NULL DEFAULT 0 CHECK (late_fine_amount >= 0),
  overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.50 CHECK (overtime_multiplier >= 1),
  overtime_grace_minutes integer NOT NULL DEFAULT 30 CHECK (overtime_grace_minutes >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS staff_shifts_property_name_uniq
  ON public.staff_shifts (property_id, lower(name));
CREATE INDEX IF NOT EXISTS staff_shifts_property_idx
  ON public.staff_shifts (property_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_shifts TO authenticated;
GRANT ALL ON public.staff_shifts TO service_role;

ALTER TABLE public.staff_shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "staff_shifts_select_all" ON public.staff_shifts;
CREATE POLICY "staff_shifts_select_all"
  ON public.staff_shifts FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "staff_shifts_insert_admin" ON public.staff_shifts;
CREATE POLICY "staff_shifts_insert_admin"
  ON public.staff_shifts FOR INSERT TO authenticated WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "staff_shifts_update_admin" ON public.staff_shifts;
CREATE POLICY "staff_shifts_update_admin"
  ON public.staff_shifts FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "staff_shifts_delete_admin" ON public.staff_shifts;
CREATE POLICY "staff_shifts_delete_admin"
  ON public.staff_shifts FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Restrict staff_shifts to assigned property" ON public.staff_shifts;
CREATE POLICY "Restrict staff_shifts to assigned property"
  ON public.staff_shifts AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP TRIGGER IF EXISTS staff_shifts_set_updated_at ON public.staff_shifts;
CREATE TRIGGER staff_shifts_set_updated_at
  BEFORE UPDATE ON public.staff_shifts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed default hotel shifts for every active/existing property
INSERT INTO public.staff_shifts (property_id, name, code, start_time, end_time, is_overnight, grace_minutes, half_day_threshold_minutes, late_fine_type, late_fine_amount, overtime_multiplier, overtime_grace_minutes)
SELECT p.id, s.name, s.code, s.start_time::time, s.end_time::time, s.is_overnight, s.grace_minutes, s.half_day_threshold_minutes, s.late_fine_type, s.late_fine_amount, s.overtime_multiplier, s.overtime_grace_minutes
FROM public.properties p
CROSS JOIN (
  VALUES
    ('Morning Shift', 'MORN', '07:00:00', '15:00:00', false, 15, 240, 'per_occurrence', 0, 1.50, 30),
    ('Evening Shift', 'EVE',  '15:00:00', '23:00:00', false, 15, 240, 'per_occurrence', 0, 1.50, 30),
    ('Night Audit',   'NGT',  '22:00:00', '07:00:00', true,  15, 240, 'per_occurrence', 0, 1.50, 30)
) AS s(name, code, start_time, end_time, is_overnight, grace_minutes, half_day_threshold_minutes, late_fine_type, late_fine_amount, overtime_multiplier, overtime_grace_minutes)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 2. Extend public.staff
-- ============================================================================
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pay_type text NOT NULL DEFAULT 'monthly' CHECK (pay_type IN ('monthly','daily','hourly')),
  ADD COLUMN IF NOT EXISTS daily_rate numeric(12,2),
  ADD COLUMN IF NOT EXISTS hourly_rate numeric(12,2),
  ADD COLUMN IF NOT EXISTS default_shift_id uuid REFERENCES public.staff_shifts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS weekly_off_days integer[] NOT NULL DEFAULT '{0}',
  ADD COLUMN IF NOT EXISTS alternate_week_off boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hra_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_allowance numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pf_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pf_employee_pct numeric(5,2) NOT NULL DEFAULT 12.00,
  ADD COLUMN IF NOT EXISTS pf_employer_pct numeric(5,2) NOT NULL DEFAULT 12.00,
  ADD COLUMN IF NOT EXISTS esi_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS esi_employee_pct numeric(5,2) NOT NULL DEFAULT 0.75,
  ADD COLUMN IF NOT EXISTS esi_employer_pct numeric(5,2) NOT NULL DEFAULT 3.25,
  ADD COLUMN IF NOT EXISTS pt_amount numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tds_amount numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS ifsc_code text,
  ADD COLUMN IF NOT EXISTS upi_id text,
  ADD COLUMN IF NOT EXISTS leave_quota_cl numeric(5,1) NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS leave_quota_sl numeric(5,1) NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS leave_quota_el numeric(5,1) NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS face_descriptor jsonb,
  ADD COLUMN IF NOT EXISTS face_photo_path text,
  ADD COLUMN IF NOT EXISTS face_enrolled_at timestamptz;

CREATE INDEX IF NOT EXISTS staff_auth_user_id_idx
  ON public.staff (auth_user_id) WHERE auth_user_id IS NOT NULL;

-- ============================================================================
-- 3. Extend public.staff_attendance + Kiosk/Self punch RLS
-- ============================================================================
ALTER TABLE public.staff_attendance
  ADD COLUMN IF NOT EXISTS shift_id uuid REFERENCES public.staff_shifts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS late_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS early_out_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS late_fine_amount numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS punch_method text NOT NULL DEFAULT 'manual' CHECK (punch_method IN ('manual','kiosk_face','self_kiosk')),
  ADD COLUMN IF NOT EXISTS selfie_path text,
  ADD COLUMN IF NOT EXISTS punch_lat numeric(10,7),
  ADD COLUMN IF NOT EXISTS punch_lng numeric(10,7),
  ADD COLUMN IF NOT EXISTS geo_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS face_distance numeric(6,4);

-- Allow FO kiosk operators (today's date, kiosk_face/self_kiosk) & linked staff self-punch
DROP POLICY IF EXISTS "attendance_insert_kiosk" ON public.staff_attendance;
CREATE POLICY "attendance_insert_kiosk"
  ON public.staff_attendance FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND punch_method IN ('kiosk_face', 'self_kiosk')
    AND date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role(auth.uid(), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "attendance_update_kiosk" ON public.staff_attendance;
CREATE POLICY "attendance_update_kiosk"
  ON public.staff_attendance FOR UPDATE TO authenticated
  USING (
    date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role(auth.uid(), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid())
    )
  )
  WITH CHECK (
    punch_method IN ('kiosk_face', 'self_kiosk')
    AND date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (
      public.has_role(auth.uid(), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid())
    )
  );

-- Allow kiosk/selfie audit uploads strictly under kiosk-selfies/ prefix in staff-documents
DROP POLICY IF EXISTS "Kiosk upload audit selfies" ON storage.objects;
CREATE POLICY "Kiosk upload audit selfies"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'staff-documents'
    AND name LIKE 'kiosk-selfies/%'
    AND (
      public.is_admin()
      OR public.has_role(auth.uid(), 'fo_staff')
      OR EXISTS (SELECT 1 FROM public.staff s WHERE s.auth_user_id = auth.uid())
    )
  );

-- ============================================================================
-- 4. Leave Requests (public.staff_leave_requests)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.staff_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id),
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  leave_type text NOT NULL CHECK (leave_type IN ('CL','SL','EL','LWP')),
  from_date date NOT NULL,
  to_date date NOT NULL,
  days_count numeric(4,1) NOT NULL CHECK (days_count > 0),
  reason text,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected','Cancelled')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (to_date >= from_date)
);

CREATE INDEX IF NOT EXISTS staff_leave_requests_property_idx
  ON public.staff_leave_requests (property_id, status, from_date DESC);
CREATE INDEX IF NOT EXISTS staff_leave_requests_staff_idx
  ON public.staff_leave_requests (staff_id, from_date DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_leave_requests TO authenticated;
GRANT ALL ON public.staff_leave_requests TO service_role;

ALTER TABLE public.staff_leave_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "leave_requests_select_policy" ON public.staff_leave_requests;
CREATE POLICY "leave_requests_select_policy"
  ON public.staff_leave_requests FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_role(auth.uid(), 'fo_staff')
    OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid())
  );

DROP POLICY IF EXISTS "leave_requests_insert_policy" ON public.staff_leave_requests;
CREATE POLICY "leave_requests_insert_policy"
  ON public.staff_leave_requests FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid())
  );

DROP POLICY IF EXISTS "leave_requests_update_policy" ON public.staff_leave_requests;
CREATE POLICY "leave_requests_update_policy"
  ON public.staff_leave_requests FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR (status = 'Pending' AND EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid()))
  )
  WITH CHECK (
    public.is_admin()
    OR (status = 'Cancelled' AND EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND s.auth_user_id = auth.uid()))
  );

DROP POLICY IF EXISTS "leave_requests_delete_admin" ON public.staff_leave_requests;
CREATE POLICY "leave_requests_delete_admin"
  ON public.staff_leave_requests FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Restrict staff_leave_requests to assigned property" ON public.staff_leave_requests;
CREATE POLICY "Restrict staff_leave_requests to assigned property"
  ON public.staff_leave_requests AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP TRIGGER IF EXISTS staff_leave_requests_set_updated_at ON public.staff_leave_requests;
CREATE TRIGGER staff_leave_requests_set_updated_at
  BEFORE UPDATE ON public.staff_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 5. Extend public.salary_advances & public.salary_payments
-- ============================================================================
ALTER TABLE public.salary_advances
  ADD COLUMN IF NOT EXISTS recovered_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recovery_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS payment_mode text,
  ADD COLUMN IF NOT EXISTS cash_tx_id uuid REFERENCES public.cash_transactions(id) ON DELETE SET NULL;

-- Preserve historical full-row recoveries
UPDATE public.salary_advances
SET recovered_amount = amount
WHERE recovered_in_month IS NOT NULL AND recovered_amount = 0;

ALTER TABLE public.salary_payments
  ADD COLUMN IF NOT EXISTS pay_type text NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS basic_component numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hra_component numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS allowance_component numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_pay numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS late_fine_deduction numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pf_deduction numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS esi_deduction numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pt_deduction numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tds_deduction numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS week_off_days numeric(5,1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paid_leave_days numeric(5,1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_tx_id uuid REFERENCES public.cash_transactions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payslip_shared_at timestamptz;

-- ============================================================================
-- 6. Permissions & Role Grants for Kiosk and Staff Self-Service
-- ============================================================================
INSERT INTO public.permissions (module, key, label, description, sort_order) VALUES
  ('Staff', 'staff.kiosk',        'Attendance Kiosk',   'Operate tablet/mobile AI face attendance terminal.', 953),
  ('Staff', 'staff.self_service', 'Staff Self-Service', 'View own attendance, leave balance, advances & payslips.', 954)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT r, p FROM (VALUES
  ('owner',        'staff.kiosk'),
  ('admin',        'staff.kiosk'),
  ('fo_staff',     'staff.kiosk'),
  ('owner',        'staff.self_service'),
  ('admin',        'staff.self_service'),
  ('fo_staff',     'staff.self_service'),
  ('housekeeping', 'staff.self_service'),
  ('kitchen',      'staff.self_service')
) AS t(r, p)
ON CONFLICT DO NOTHING;
