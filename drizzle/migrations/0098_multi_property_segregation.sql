-- PR 3 (Hardened): Multi-Property Segregation for Follow-ups, Leads, and Master/Catalog Tables
-- Uses AS RESTRICTIVE RLS policies so existing admin/owner write guards remain intact
-- while enforcing strict has_property_access(property_id) isolation on every row.
-- (quotes, leads, and charge_catalog already have property_id NOT NULL, RESTRICTIVE RLS,
--  and charge_catalog_property_key_unique in the live database.)

-- 1. followups: add property_id (backfilled from parent quote) + RESTRICTIVE RLS
ALTER TABLE public.followups
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT;
UPDATE public.followups f
SET property_id = COALESCE(q.property_id, 'hotel-excella')
FROM public.quotes q
WHERE f.quote_id = q.id AND f.property_id IS NULL;
UPDATE public.followups SET property_id = 'hotel-excella' WHERE property_id IS NULL;
ALTER TABLE public.followups ALTER COLUMN property_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS followups_property_id_idx ON public.followups(property_id);

DROP POLICY IF EXISTS "Property-scoped followups access" ON public.followups;
DROP POLICY IF EXISTS "Restrict followups to accessible properties" ON public.followups;
CREATE POLICY "Restrict followups to accessible properties"
  ON public.followups
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

-- 2. leads: replace global phone uniqueness with composite (property_id, phone)
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_phone_key;
DROP INDEX IF EXISTS public.leads_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS leads_property_phone_uniq ON public.leads(property_id, phone);

-- 3. Master / Catalog tables: vendors, master_data, hk_issue_types, linen_types, complaint_categories
--    Add property_id + RESTRICTIVE RLS (preserving existing permissive admin/owner write policies).
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'vendors',
    'master_data',
    'hk_issue_types',
    'linen_types',
    'complaint_categories'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT', tbl);
    EXECUTE format('UPDATE public.%I SET property_id = ''hotel-excella'' WHERE property_id IS NULL', tbl);
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN property_id SET NOT NULL', tbl);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I(property_id)', tbl || '_property_id_idx', tbl);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Property-scoped ' || tbl || ' access', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Restrict ' || tbl || ' to accessible properties', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (public.has_property_access(property_id)) WITH CHECK (public.has_property_access(property_id))',
      'Restrict ' || tbl || ' to accessible properties',
      tbl
    );
  END LOOP;
END $$;

ALTER TABLE public.master_data DROP CONSTRAINT IF EXISTS master_data_category_value_key;
CREATE UNIQUE INDEX IF NOT EXISTS master_data_property_category_value_uniq
  ON public.master_data(property_id, category, value);
