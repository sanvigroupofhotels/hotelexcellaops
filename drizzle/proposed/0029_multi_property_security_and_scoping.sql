-- Proposed additive SQL migration (0029):
-- Enforces server/DB staff property isolation, protects profiles.assigned_property_id
-- from self-reassignment, and adds property_id scoping to remaining shared tables.
--
-- IMPORTANT:
-- - Do NOT apply automatically; review and run in Lovable Cloud / Supabase SQL Editor
--   in order after confirming 0025, 0026, and 0027/0028 are already present.
-- - Never modify or delete 0027_multi_property_branding_cash_whatsapp.sql or
--   0028_enable_multi_property_branding_cash_whatsapp.sql.

-- ============================================================================
-- 1. Property authorization helper & profile tampering guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_assigned_property_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT NULLIF(trim(assigned_property_id), '') FROM public.profiles WHERE id = auth.uid()),
    'hotel-excella'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_property_access(p_property_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_admin()
    OR COALESCE(NULLIF(trim(p_property_id), ''), 'hotel-excella') = public.current_assigned_property_id();
$$;

CREATE OR REPLACE FUNCTION public.guard_profile_assigned_property()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_property_id IS DISTINCT FROM OLD.assigned_property_id THEN
    IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
       AND NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only Owner or Admin can modify assigned_property_id.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_assigned_property ON public.profiles;
CREATE TRIGGER trg_profiles_guard_assigned_property
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_assigned_property();

-- ============================================================================
-- 2. Restrictive RLS on existing property-scoped operational tables
-- ============================================================================

DROP POLICY IF EXISTS "Restrict bookings to assigned property" ON public.bookings;
CREATE POLICY "Restrict bookings to assigned property"
  ON public.bookings AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict booking_items to assigned property" ON public.booking_items;
CREATE POLICY "Restrict booking_items to assigned property"
  ON public.booking_items AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict rooms to assigned property" ON public.rooms;
CREATE POLICY "Restrict rooms to assigned property"
  ON public.rooms AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict room_rates to assigned property" ON public.room_rates;
CREATE POLICY "Restrict room_rates to assigned property"
  ON public.room_rates AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict cash_transactions to assigned property" ON public.cash_transactions;
CREATE POLICY "Restrict cash_transactions to assigned property"
  ON public.cash_transactions AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

DROP POLICY IF EXISTS "Restrict cash_audit_closes to assigned property" ON public.cash_audit_closes;
CREATE POLICY "Restrict cash_audit_closes to assigned property"
  ON public.cash_audit_closes AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

-- Parent-joined booking child tables
DROP POLICY IF EXISTS "Restrict booking_payments to assigned property" ON public.booking_payments;
CREATE POLICY "Restrict booking_payments to assigned property"
  ON public.booking_payments AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict booking_charges to assigned property" ON public.booking_charges;
CREATE POLICY "Restrict booking_charges to assigned property"
  ON public.booking_charges AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict booking_room_assignments to assigned property" ON public.booking_room_assignments;
CREATE POLICY "Restrict booking_room_assignments to assigned property"
  ON public.booking_room_assignments AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND public.has_property_access(b.property_id)
    )
  );

-- Parent-joined room child tables
DROP POLICY IF EXISTS "Restrict room_maintenance to assigned property" ON public.room_maintenance;
CREATE POLICY "Restrict room_maintenance to assigned property"
  ON public.room_maintenance AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict housekeeping_tasks to assigned property" ON public.housekeeping_tasks;
CREATE POLICY "Restrict housekeeping_tasks to assigned property"
  ON public.housekeeping_tasks AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict housekeeping_room_assignments to assigned property" ON public.housekeeping_room_assignments;
CREATE POLICY "Restrict housekeeping_room_assignments to assigned property"
  ON public.housekeeping_room_assignments AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict housekeeping_room_exceptions to assigned property" ON public.housekeeping_room_exceptions;
CREATE POLICY "Restrict housekeeping_room_exceptions to assigned property"
  ON public.housekeeping_room_exceptions AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict laundry_queue to assigned property" ON public.laundry_queue;
CREATE POLICY "Restrict laundry_queue to assigned property"
  ON public.laundry_queue AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    room_id IS NULL AND public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  )
  WITH CHECK (
    room_id IS NULL AND public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.id = room_id AND public.has_property_access(r.property_id)
    )
  );

-- ============================================================================
-- 3. Additive property_id columns on remaining operational tables
-- ============================================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS whatsapp_phone text,
  ADD COLUMN IF NOT EXISTS upi_vpa text,
  ADD COLUMN IF NOT EXISTS upi_payee_name text,
  ADD COLUMN IF NOT EXISTS website text;

ALTER TABLE public.payment_links
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.payment_links pl
SET property_id = b.property_id
FROM public.bookings b
WHERE pl.booking_id = b.id AND pl.property_id IS DISTINCT FROM b.property_id;

DROP POLICY IF EXISTS "Restrict payment_links to assigned property" ON public.payment_links;
CREATE POLICY "Restrict payment_links to assigned property"
  ON public.payment_links AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.complaints c
SET property_id = b.property_id
FROM public.bookings b
WHERE c.booking_id = b.id AND c.property_id IS DISTINCT FROM b.property_id;

DROP POLICY IF EXISTS "Restrict complaints to assigned property" ON public.complaints;
CREATE POLICY "Restrict complaints to assigned property"
  ON public.complaints AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.leads l
SET property_id = b.property_id
FROM public.bookings b
WHERE l.booking_id = b.id AND l.property_id IS DISTINCT FROM b.property_id;

UPDATE public.leads
SET property_id = 'hotel-the-sunrise-inn'
WHERE booking_id IS NULL AND lower(COALESCE(room_type_name, '')) LIKE '%deluxe%';

DROP POLICY IF EXISTS "Restrict leads to assigned property" ON public.leads;
CREATE POLICY "Restrict leads to assigned property"
  ON public.leads AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.quotes
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

DROP POLICY IF EXISTS "Restrict quotes to assigned property" ON public.quotes;
CREATE POLICY "Restrict quotes to assigned property"
  ON public.quotes AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.rate_overrides
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

UPDATE public.rate_overrides
SET property_id = 'hotel-the-sunrise-inn'
WHERE room_type IN ('Deluxe Single', 'Deluxe Double');

DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.rate_overrides'::regclass
      AND contype = 'u'
      AND array_length(conkey, 1) = 2
  LOOP
    EXECUTE format('ALTER TABLE public.rate_overrides DROP CONSTRAINT IF EXISTS %I', v_con);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.rate_overrides'::regclass
      AND conname = 'rate_overrides_property_room_type_date_key'
  ) THEN
    ALTER TABLE public.rate_overrides
      ADD CONSTRAINT rate_overrides_property_room_type_date_key UNIQUE (property_id, room_type, date);
  END IF;
END $$;

DROP POLICY IF EXISTS "Restrict rate_overrides to assigned property" ON public.rate_overrides;
CREATE POLICY "Restrict rate_overrides to assigned property"
  ON public.rate_overrides AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.laundry_batches
  ADD COLUMN IF NOT EXISTS property_id text NOT NULL DEFAULT 'hotel-excella' REFERENCES public.properties(id);

DROP POLICY IF EXISTS "Restrict laundry_batches to assigned property" ON public.laundry_batches;
CREATE POLICY "Restrict laundry_batches to assigned property"
  ON public.laundry_batches AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.has_property_access(property_id))
  WITH CHECK (public.has_property_access(property_id));

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS property_id text REFERENCES public.properties(id);

UPDATE public.notifications
SET property_id = CASE
  WHEN entity_reference LIKE 'TSIB-%' OR COALESCE(metadata->>'property_id', '') = 'hotel-the-sunrise-inn'
    THEN 'hotel-the-sunrise-inn'
  WHEN entity_reference LIKE 'HEXB-%' OR COALESCE(metadata->>'property_id', '') = 'hotel-excella'
    THEN 'hotel-excella'
  ELSE property_id
END
WHERE property_id IS NULL;

DROP POLICY IF EXISTS "Restrict notifications to assigned property" ON public.notifications;
CREATE POLICY "Restrict notifications to assigned property"
  ON public.notifications AS RESTRICTIVE FOR SELECT TO authenticated
  USING (property_id IS NULL OR public.has_property_access(property_id));

-- ============================================================================
-- 4. Copy authorized signature from Hotel Excella to Hotel The Sunrise Inn
-- ============================================================================
-- Both properties operate under SANVI GROUP OF HOTELS with the same authorised
-- signatory. Idempotently copies Excella's signature_url into Sunrise Inn's
-- branding row when unset, seeding a clean property-neutral starter row if none
-- exists yet (so single-shot execution succeeds without manual re-upload).
DO $$
DECLARE
  v_excella_sig text;
  v_excella_desig text;
  v_sunrise_name text;
  v_sunrise_legal text;
  v_sunrise_addr text;
  v_sunrise_phone text;
  v_sunrise_email text;
  v_sunrise_gstin text;
  v_target_desig text;
BEGIN
  SELECT value->>'signature_url', value->>'signatory_designation'
  INTO v_excella_sig, v_excella_desig
  FROM public.app_settings
  WHERE key = 'branding';

  IF v_excella_sig IS NOT NULL AND length(trim(v_excella_sig)) > 0 THEN
    SELECT
      COALESCE(NULLIF(trim(name), ''), 'Hotel The Sunrise Inn'),
      COALESCE(NULLIF(trim(legal_name), ''), ''),
      COALESCE(NULLIF(trim(address), ''), ''),
      COALESCE(NULLIF(trim(phone), ''), ''),
      COALESCE(NULLIF(trim(email), ''), ''),
      COALESCE(NULLIF(trim(gstin), ''), '')
    INTO
      v_sunrise_name,
      v_sunrise_legal,
      v_sunrise_addr,
      v_sunrise_phone,
      v_sunrise_email,
      v_sunrise_gstin
    FROM public.properties
    WHERE id = 'hotel-the-sunrise-inn';

    v_sunrise_name := COALESCE(v_sunrise_name, 'Hotel The Sunrise Inn');
    v_target_desig := COALESCE(
      NULLIF(trim(v_excella_desig), ''),
      'Authorised Signatory · ' || v_sunrise_name
    );

    IF EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'branding:hotel-the-sunrise-inn') THEN
      UPDATE public.app_settings
      SET value = jsonb_set(
        jsonb_set(
          COALESCE(value, '{}'::jsonb),
          '{signature_url}',
          to_jsonb(v_excella_sig),
          true
        ),
        '{signatory_designation}',
        to_jsonb(
          COALESCE(
            NULLIF(trim(COALESCE(value->>'signatory_designation', '')), ''),
            v_target_desig
          )
        ),
        true
      ),
      updated_at = now()
      WHERE key = 'branding:hotel-the-sunrise-inn'
        AND COALESCE(trim(value->>'signature_url'), '') = '';
    ELSE
      INSERT INTO public.app_settings (key, value, updated_at)
      VALUES (
        'branding:hotel-the-sunrise-inn',
        jsonb_build_object(
          'name', v_sunrise_name,
          'legal_name', COALESCE(v_sunrise_legal, ''),
          'address', COALESCE(v_sunrise_addr, ''),
          'phone', COALESCE(v_sunrise_phone, ''),
          'whatsapp_phone', '',
          'email', COALESCE(v_sunrise_email, ''),
          'website', '',
          'gstin', COALESCE(v_sunrise_gstin, ''),
          'upi_vpa', '',
          'upi_payee_name', v_sunrise_name,
          'logo_url', '',
          'signature_url', v_excella_sig,
          'signatory_designation', v_target_desig,
          'portal_title', 'Welcome to ' || v_sunrise_name,
          'welcome_message', '',
          'invoice_footer', 'Thank you for staying with ' || v_sunrise_name || '.'
        ),
        now()
      )
      ON CONFLICT (key) DO NOTHING;
    END IF;
  END IF;
END $$;

-- ============================================================================
-- 5. Post-application verification queries (run manually after applying)
-- ============================================================================
-- SELECT policyname, tablename, permissive FROM pg_policies
-- WHERE schemaname = 'public' AND policyname LIKE 'Restrict %' ORDER BY tablename;
--
-- SELECT id, name, booking_prefix, invoice_prefix, legal_name, gstin FROM public.properties ORDER BY id;
--
-- SELECT key, length(value->>'signature_url') AS sig_len, value->>'signatory_designation' AS sig_desig
-- FROM public.app_settings WHERE key IN ('branding', 'branding:hotel-the-sunrise-inn') ORDER BY key;
--
-- SELECT property_id, room_type, COUNT(*) FROM public.rooms GROUP BY property_id, room_type ORDER BY 1, 2;
