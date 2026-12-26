-- PR 3: Multi-Property Segregation for Quotes, Follow-ups, Leads, and Master/Catalog Tables
-- Backfills legacy rows to 'hotel-excella' and enforces has_property_access(property_id) RLS.

-- 1. quotes & followups
ALTER TABLE public.quotes
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT;
UPDATE public.quotes SET property_id = 'hotel-excella' WHERE property_id IS NULL;
ALTER TABLE public.quotes ALTER COLUMN property_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS quotes_property_id_idx ON public.quotes(property_id);

DROP POLICY IF EXISTS "Staff can view quotes" ON public.quotes;
DROP POLICY IF EXISTS "Staff can manage quotes" ON public.quotes;
DROP POLICY IF EXISTS "Property-scoped quotes access" ON public.quotes;
CREATE POLICY "Property-scoped quotes access"
  ON public.quotes FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.followups
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT;
UPDATE public.followups f
SET property_id = COALESCE(q.property_id, 'hotel-excella')
FROM public.quotes q
WHERE f.quote_id = q.id AND f.property_id IS NULL;
UPDATE public.followups SET property_id = 'hotel-excella' WHERE property_id IS NULL;
ALTER TABLE public.followups ALTER COLUMN property_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS followups_property_id_idx ON public.followups(property_id);

DROP POLICY IF EXISTS "Staff can view followups" ON public.followups;
DROP POLICY IF EXISTS "Staff can manage followups" ON public.followups;
DROP POLICY IF EXISTS "Property-scoped followups access" ON public.followups;
CREATE POLICY "Property-scoped followups access"
  ON public.followups FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

-- 2. leads: replace global phone uniqueness with composite (property_id, phone)
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT;
UPDATE public.leads SET property_id = 'hotel-excella' WHERE property_id IS NULL;
ALTER TABLE public.leads ALTER COLUMN property_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS leads_property_id_idx ON public.leads(property_id);

ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_phone_key;
DROP INDEX IF EXISTS public.leads_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS leads_property_phone_uniq ON public.leads(property_id, phone);

-- 3. Master / Catalog tables: vendors, master_data, hk_issue_types, linen_types, complaint_categories, charge_catalog
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'vendors',
    'master_data',
    'hk_issue_types',
    'linen_types',
    'complaint_categories',
    'charge_catalog'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id) ON DELETE RESTRICT', tbl);
    EXECUTE format('UPDATE public.%I SET property_id = ''hotel-excella'' WHERE property_id IS NULL', tbl);
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN property_id SET NOT NULL', tbl);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I(property_id)', tbl || '_property_id_idx', tbl);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Property-scoped ' || tbl || ' access', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.has_property_access(property_id)) WITH CHECK (public.has_property_access(property_id))',
      'Property-scoped ' || tbl || ' access',
      tbl
    );
  END LOOP;
END $$;

ALTER TABLE public.master_data DROP CONSTRAINT IF EXISTS master_data_category_value_key;
CREATE UNIQUE INDEX IF NOT EXISTS master_data_property_category_value_uniq
  ON public.master_data(property_id, category, value);

ALTER TABLE public.charge_catalog DROP CONSTRAINT IF EXISTS charge_catalog_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS charge_catalog_property_key_uniq
  ON public.charge_catalog(property_id, key);
