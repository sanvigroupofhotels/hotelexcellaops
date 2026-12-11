-- Migration 0053: HRMS Phase 2 — Month-End Payroll Finalization & Immutability Locks
-- Adds property-scoped payroll_month_locks and Postgres triggers preventing edits to
-- locked attendance or salary records (while permitting payslip_shared_at updates).

-- ============================================================================
-- 1. public.payroll_month_locks
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payroll_month_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id),
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  status text NOT NULL DEFAULT 'locked' CHECK (status IN ('open','locked')),
  locked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  locked_by_name text,
  locked_at timestamptz NOT NULL DEFAULT now(),
  reopened_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reopened_by_name text,
  reopened_at timestamptz,
  reopen_reason text,
  snapshot_totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, month)
);

CREATE INDEX IF NOT EXISTS payroll_month_locks_prop_month_idx
  ON public.payroll_month_locks (property_id, month DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_month_locks TO authenticated;
GRANT ALL ON public.payroll_month_locks TO service_role;

ALTER TABLE public.payroll_month_locks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payroll_month_locks_select_scoped" ON public.payroll_month_locks;
CREATE POLICY "payroll_month_locks_select_scoped"
  ON public.payroll_month_locks FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));

DROP POLICY IF EXISTS "payroll_month_locks_insert_admin" ON public.payroll_month_locks;
CREATE POLICY "payroll_month_locks_insert_admin"
  ON public.payroll_month_locks FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "payroll_month_locks_update_admin" ON public.payroll_month_locks;
CREATE POLICY "payroll_month_locks_update_admin"
  ON public.payroll_month_locks FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (
    public.is_admin()
    AND (status <> 'open' OR length(btrim(COALESCE(reopen_reason, ''))) > 0)
  );

DROP POLICY IF EXISTS "payroll_month_locks_delete_admin" ON public.payroll_month_locks;
CREATE POLICY "payroll_month_locks_delete_admin"
  ON public.payroll_month_locks FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Restrict payroll_month_locks to assigned property" ON public.payroll_month_locks;
CREATE POLICY "Restrict payroll_month_locks to assigned property"
  ON public.payroll_month_locks AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP TRIGGER IF EXISTS payroll_month_locks_set_updated_at ON public.payroll_month_locks;
CREATE TRIGGER payroll_month_locks_set_updated_at
  BEFORE UPDATE ON public.payroll_month_locks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. Immutability Triggers for staff_attendance & salary_payments
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_staff_attendance_payroll_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_id uuid;
  v_date date;
  v_property_id text;
  v_month text;
BEGIN
  v_staff_id := COALESCE(NEW.staff_id, OLD.staff_id);
  v_date := COALESCE(NEW.date, OLD.date);
  IF v_staff_id IS NULL OR v_date IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT property_id INTO v_property_id FROM public.staff WHERE id = v_staff_id;
  IF v_property_id IS NULL THEN
    -- Allow cascade cleanup if parent staff row is already removed
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_month := to_char(v_date, 'YYYY-MM');
  IF EXISTS (
    SELECT 1 FROM public.payroll_month_locks
    WHERE property_id = v_property_id AND month = v_month AND status = 'locked'
  ) THEN
    RAISE EXCEPTION 'Payroll month % is finalized and locked for this property. Reopen the month with a reason before modifying attendance.', v_month
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_staff_attendance_payroll_lock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_staff_attendance_payroll_lock ON public.staff_attendance;
CREATE TRIGGER trg_guard_staff_attendance_payroll_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.staff_attendance
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_attendance_payroll_lock();

CREATE OR REPLACE FUNCTION public.guard_salary_payments_payroll_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_id uuid;
  v_month text;
  v_property_id text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Allow tracking payslip WhatsApp/PDF dispatch timestamps even after month lock
    IF (to_jsonb(NEW) - 'payslip_shared_at' - 'updated_at')
       = (to_jsonb(OLD) - 'payslip_shared_at' - 'updated_at') THEN
      RETURN NEW;
    END IF;
  END IF;

  v_staff_id := COALESCE(NEW.staff_id, OLD.staff_id);
  v_month := COALESCE(NEW.month, OLD.month);
  IF v_staff_id IS NULL OR v_month IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT property_id INTO v_property_id FROM public.staff WHERE id = v_staff_id;
  IF v_property_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payroll_month_locks
    WHERE property_id = v_property_id AND month = v_month AND status = 'locked'
  ) THEN
    RAISE EXCEPTION 'Payroll month % is finalized and locked for this property. Reopen the month with a reason before modifying salary records.', v_month
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_salary_payments_payroll_lock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_salary_payments_payroll_lock ON public.salary_payments;
CREATE TRIGGER trg_guard_salary_payments_payroll_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.salary_payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_salary_payments_payroll_lock();
