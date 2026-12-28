-- Harden night_audit_runs multi-property uniqueness and crm_outbound_emails property-scoped RLS.

-- 1. night_audit_runs: scope uniqueness by (property_id, previous_business_date)
ALTER TABLE public.night_audit_runs
  DROP CONSTRAINT IF EXISTS night_audit_runs_prev_date_unique;

ALTER TABLE public.night_audit_runs
  DROP CONSTRAINT IF EXISTS night_audit_runs_prop_prev_date_uniq;

ALTER TABLE public.night_audit_runs
  ADD CONSTRAINT night_audit_runs_prop_prev_date_uniq
  UNIQUE (property_id, previous_business_date);

ALTER TABLE public.night_audit_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict night_audit_runs to assigned property" ON public.night_audit_runs;
CREATE POLICY "Restrict night_audit_runs to assigned property"
  ON public.night_audit_runs
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

-- 2. crm_outbound_emails: add property_id, backfill from leads, fail safely on unresolved rows, and enforce restrictive RLS
ALTER TABLE public.crm_outbound_emails
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT;

UPDATE public.crm_outbound_emails e
SET property_id = l.property_id
FROM public.leads l
WHERE e.lead_id = l.id
  AND e.property_id IS NULL
  AND l.property_id IS NOT NULL;

DO $$
DECLARE
  unresolved_count integer;
BEGIN
  SELECT count(*) INTO unresolved_count
  FROM public.crm_outbound_emails
  WHERE property_id IS NULL;
  IF unresolved_count > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce NOT NULL on crm_outbound_emails.property_id: % row(s) have no resolvable lead property_id',
      unresolved_count;
  END IF;
END $$;

ALTER TABLE public.crm_outbound_emails
  ALTER COLUMN property_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS crm_outbound_emails_property_idx
  ON public.crm_outbound_emails (property_id, created_at DESC);

ALTER TABLE public.crm_outbound_emails ENABLE ROW LEVEL SECURITY;

-- Replace the overly permissive legacy policies from 20260621062519 explicitly by name.
DROP POLICY IF EXISTS "crm_emails_select" ON public.crm_outbound_emails;
DROP POLICY IF EXISTS "crm_emails_modify" ON public.crm_outbound_emails;

CREATE POLICY "Restrict crm_outbound_emails to accessible properties"
  ON public.crm_outbound_emails
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

CREATE POLICY "crm_emails_select"
  ON public.crm_outbound_emails
  FOR SELECT
  TO authenticated
  USING (
    public.has_property_access(property_id)
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1
        FROM public.my_permissions() p
        WHERE p IN ('leads.view', 'crm.view')
      )
    )
  );

CREATE POLICY "crm_emails_insert_admin"
  ON public.crm_outbound_emails
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_property_access(property_id)
    AND public.is_admin()
  );

CREATE POLICY "crm_emails_update_admin"
  ON public.crm_outbound_emails
  FOR UPDATE
  TO authenticated
  USING (
    public.has_property_access(property_id)
    AND public.is_admin()
  )
  WITH CHECK (
    public.has_property_access(property_id)
    AND public.is_admin()
  );
