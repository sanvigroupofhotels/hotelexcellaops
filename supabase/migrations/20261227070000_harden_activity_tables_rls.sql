-- Harden cash_audit_activities and lead_activities with AS RESTRICTIVE property-access RLS policies
-- so direct queries or unfiltered requests cannot leak or write rows across properties,
-- while preserving existing permissive/admin policies on both tables.

-- 1. cash_audit_activities: restrict via parent cash_audit_closes.property_id
ALTER TABLE public.cash_audit_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict cash_audit_activities to accessible properties" ON public.cash_audit_activities;
CREATE POLICY "Restrict cash_audit_activities to accessible properties"
  ON public.cash_audit_activities
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.cash_audit_closes c
      WHERE c.id = cash_audit_activities.audit_close_id
        AND public.has_property_access(c.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.cash_audit_closes c
      WHERE c.id = cash_audit_activities.audit_close_id
        AND public.has_property_access(c.property_id)
    )
  );

-- 2. lead_activities: restrict via parent leads.property_id
ALTER TABLE public.lead_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict lead_activities to accessible properties" ON public.lead_activities;
CREATE POLICY "Restrict lead_activities to accessible properties"
  ON public.lead_activities
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = lead_activities.lead_id
        AND public.has_property_access(l.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = lead_activities.lead_id
        AND public.has_property_access(l.property_id)
    )
  );
