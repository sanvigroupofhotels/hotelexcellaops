-- Migration 0035: Comprehensive Multi-Property Isolation Across Staff,
-- Inventory, Night Audit Sessions, Tasks, Charge Catalog & Activity Log

-- ============================================================================
-- 1. Staff, Attendance & Payroll Isolation
-- ============================================================================
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

CREATE INDEX IF NOT EXISTS staff_property_id_idx
  ON public.staff (property_id);

DROP POLICY IF EXISTS "Restrict staff to assigned property" ON public.staff;
CREATE POLICY "Restrict staff to assigned property"
  ON public.staff AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict staff_attendance to assigned property" ON public.staff_attendance;
CREATE POLICY "Restrict staff_attendance to assigned property"
  ON public.staff_attendance AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)));

DROP POLICY IF EXISTS "Restrict salary_advances to assigned property" ON public.salary_advances;
CREATE POLICY "Restrict salary_advances to assigned property"
  ON public.salary_advances AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)));

DROP POLICY IF EXISTS "Restrict salary_payments to assigned property" ON public.salary_payments;
CREATE POLICY "Restrict salary_payments to assigned property"
  ON public.salary_payments AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_id AND public.has_property_access(s.property_id)));

-- ============================================================================
-- 2. Charge Catalog & Storeroom Inventory Isolation
-- ============================================================================
ALTER TABLE public.charge_catalog
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

-- Drop global FK/unique on (key) so each property maintains its own catalog keys
ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_auto_consume_catalog_key_fkey;

DO $$ DECLARE v_con text; BEGIN
  FOR v_con IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.charge_catalog'::regclass
      AND contype = 'u'
      AND array_length(conkey, 1) = 1
  LOOP
    EXECUTE format('ALTER TABLE public.charge_catalog DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.charge_catalog'::regclass
      AND conname = 'charge_catalog_property_key_unique'
  ) THEN
    ALTER TABLE public.charge_catalog
      ADD CONSTRAINT charge_catalog_property_key_unique UNIQUE (property_id, key);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS charge_catalog_property_id_idx
  ON public.charge_catalog (property_id);

DROP POLICY IF EXISTS "Restrict charge_catalog to assigned property" ON public.charge_catalog;
CREATE POLICY "Restrict charge_catalog to assigned property"
  ON public.charge_catalog AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

DROP INDEX IF EXISTS public.inventory_items_name_uniq_ci;
CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_property_name_uniq_ci
  ON public.inventory_items (property_id, lower(name));

CREATE INDEX IF NOT EXISTS inventory_items_property_id_idx
  ON public.inventory_items (property_id);

DROP POLICY IF EXISTS "Restrict inventory_items to assigned property" ON public.inventory_items;
CREATE POLICY "Restrict inventory_items to assigned property"
  ON public.inventory_items AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.inventory_movements m
SET property_id = i.property_id
FROM public.inventory_items i
WHERE m.item_id = i.id AND m.property_id IS DISTINCT FROM i.property_id;

CREATE INDEX IF NOT EXISTS inventory_movements_property_id_idx
  ON public.inventory_movements (property_id);

DROP POLICY IF EXISTS "Restrict inventory_movements to assigned property" ON public.inventory_movements;
CREATE POLICY "Restrict inventory_movements to assigned property"
  ON public.inventory_movements AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

-- ============================================================================
-- 3. Independent Night Audit Business Dates & Sessions per Property
-- ============================================================================
ALTER TABLE public.night_audit_sessions
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.night_audit_sessions
SET property_id = COALESCE(NULLIF(trim(totals->>'property_id'), ''), property_id, 'hotel-excella')
WHERE NULLIF(trim(totals->>'property_id'), '') IS NOT NULL
  AND property_id IS DISTINCT FROM NULLIF(trim(totals->>'property_id'), '');

DROP INDEX IF EXISTS public.night_audit_sessions_one_open_per_date;
CREATE UNIQUE INDEX IF NOT EXISTS night_audit_sessions_one_open_per_property_date
  ON public.night_audit_sessions (property_id, business_date)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS night_audit_sessions_property_bd_idx
  ON public.night_audit_sessions (property_id, business_date DESC);

DROP POLICY IF EXISTS "Restrict night_audit_sessions to assigned property" ON public.night_audit_sessions;
CREATE POLICY "Restrict night_audit_sessions to assigned property"
  ON public.night_audit_sessions AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

CREATE OR REPLACE FUNCTION public.app_settings_guard_business_date()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date text;
  v_today text;
BEGIN
  IF NEW.key <> 'business_date' AND NEW.key NOT LIKE 'business_date:%' THEN
    RETURN NEW;
  END IF;
  v_date := NEW.value->>'date';
  v_today := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD');
  IF v_date IS NOT NULL AND v_date > v_today THEN
    RAISE EXCEPTION 'Business Date cannot exceed current Asia/Kolkata calendar date (%).', v_today;
  END IF;
  RETURN NEW;
END
$function$;

DROP POLICY IF EXISTS "Ops can advance business date" ON public.app_settings;
CREATE POLICY "Ops can advance business date"
  ON public.app_settings FOR INSERT
  TO authenticated
  WITH CHECK (
    (key = 'business_date' OR key LIKE 'business_date:%')
    AND (
      public.has_role(auth.uid(),'admin')
      OR public.has_role(auth.uid(),'owner')
      OR public.has_role(auth.uid(),'fo_staff')
    )
  );

DROP POLICY IF EXISTS "Ops can update business date" ON public.app_settings;
CREATE POLICY "Ops can update business date"
  ON public.app_settings FOR UPDATE
  TO authenticated
  USING (
    (key = 'business_date' OR key LIKE 'business_date:%')
    AND (
      public.has_role(auth.uid(),'admin')
      OR public.has_role(auth.uid(),'owner')
      OR public.has_role(auth.uid(),'fo_staff')
    )
  )
  WITH CHECK (
    (key = 'business_date' OR key LIKE 'business_date:%')
    AND (
      public.has_role(auth.uid(),'admin')
      OR public.has_role(auth.uid(),'owner')
      OR public.has_role(auth.uid(),'fo_staff')
    )
  );

-- Seed business_date row for Hotel The Sunrise Inn if missing
INSERT INTO public.app_settings (key, value, updated_at)
SELECT 'business_date:hotel-the-sunrise-inn', value, now()
FROM public.app_settings
WHERE key = 'business_date'
ON CONFLICT (key) DO NOTHING;

-- ============================================================================
-- 4. Tasks & Activity Log Isolation
-- ============================================================================
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.tasks t
SET property_id = q.property_id
FROM public.quotes q
WHERE t.quote_id = q.id AND t.property_id IS DISTINCT FROM q.property_id;

CREATE INDEX IF NOT EXISTS tasks_property_id_idx
  ON public.tasks (property_id);

DROP POLICY IF EXISTS "Restrict tasks to assigned property" ON public.tasks;
CREATE POLICY "Restrict tasks to assigned property"
  ON public.tasks AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.activity_log
  ALTER COLUMN property_id SET DEFAULT 'hotel-excella';

UPDATE public.activity_log
SET property_id = 'hotel-excella'
WHERE property_id IS NULL OR length(trim(property_id)) = 0;

CREATE INDEX IF NOT EXISTS activity_log_property_occurred_idx
  ON public.activity_log (property_id, occurred_at DESC);

DROP POLICY IF EXISTS "Restrict activity_log to assigned property" ON public.activity_log;
CREATE POLICY "Restrict activity_log to assigned property"
  ON public.activity_log AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));
