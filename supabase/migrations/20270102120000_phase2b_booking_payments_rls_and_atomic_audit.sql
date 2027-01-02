-- Phase 2B: Hardened booking_payments & audit-table RLS, ownership immutability,
-- utr/paid_to trigger diffs, and atomic payment update/delete RPCs.

-- 1. Safe SECURITY DEFINER property-lookup helper for booking_payments & child audit tables
CREATE OR REPLACE FUNCTION public.can_access_booking_payment(p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.bookings b
    WHERE b.id = p_booking_id
      AND public.has_property_access(b.property_id)
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_booking_payment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_access_booking_payment(uuid) TO authenticated, service_role;

-- Harden search_path on existing security-definer/invoker helpers
ALTER FUNCTION public.has_property_access(text) SET search_path = public, pg_temp;
ALTER FUNCTION public.is_admin() SET search_path = public, pg_temp;
ALTER FUNCTION public.has_role(uuid, public.app_role) SET search_path = public, pg_temp;
ALTER FUNCTION public.recompute_booking_advance(uuid) SET search_path = public, pg_temp;
ALTER FUNCTION public.booking_payments_sync_cash() SET search_path = public, pg_temp;

-- 2. Harden public.booking_payments RLS (keep existing RESTRICTIVE policies intact)
ALTER TABLE public.booking_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "bp_select_all" ON public.booking_payments;
DROP POLICY IF EXISTS "bp_select_property_scoped" ON public.booking_payments;
CREATE POLICY "bp_select_property_scoped"
  ON public.booking_payments
  FOR SELECT
  TO authenticated
  USING (public.can_access_booking_payment(booking_id));

DROP POLICY IF EXISTS "bp_insert_auth" ON public.booking_payments;
CREATE POLICY "bp_insert_auth"
  ON public.booking_payments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.can_access_booking_payment(booking_id)
  );

DROP POLICY IF EXISTS "bp_update_admin_or_owner" ON public.booking_payments;
DROP POLICY IF EXISTS "bp_update_admin_or_owner_role" ON public.booking_payments;
CREATE POLICY "bp_update_admin_or_owner_role"
  ON public.booking_payments
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin()
    AND public.can_access_booking_payment(booking_id)
  )
  WITH CHECK (
    public.is_admin()
    AND public.can_access_booking_payment(booking_id)
  );

DROP POLICY IF EXISTS "bp_delete_admin" ON public.booking_payments;
CREATE POLICY "bp_delete_admin"
  ON public.booking_payments
  FOR DELETE
  TO authenticated
  USING (
    public.is_admin()
    AND public.can_access_booking_payment(booking_id)
  );

-- 3. Protect payment ownership & booking linkage from reassignment in authenticated sessions
CREATE OR REPLACE FUNCTION public.prevent_booking_payment_ownership_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'booking_payments.user_id is immutable' USING ERRCODE = '42501';
    END IF;
    IF NEW.booking_id IS DISTINCT FROM OLD.booking_id THEN
      RAISE EXCEPTION 'booking_payments.booking_id cannot be reassigned' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_booking_payments_immutable_owner ON public.booking_payments;
CREATE TRIGGER trg_booking_payments_immutable_owner
  BEFORE UPDATE ON public.booking_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_booking_payment_ownership_change();

-- 4. Harden related audit tables: booking_activities & booking_payment_activities
ALTER TABLE public.booking_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict booking_activities to assigned property" ON public.booking_activities;
CREATE POLICY "Restrict booking_activities to assigned property"
  ON public.booking_activities
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.can_access_booking_payment(booking_id))
  WITH CHECK (public.can_access_booking_payment(booking_id));

DROP POLICY IF EXISTS "ba_select" ON public.booking_activities;
DROP POLICY IF EXISTS "ba_select_property_scoped" ON public.booking_activities;
CREATE POLICY "ba_select_property_scoped"
  ON public.booking_activities
  FOR SELECT
  TO authenticated
  USING (public.can_access_booking_payment(booking_id));

DROP POLICY IF EXISTS "ba_insert" ON public.booking_activities;
DROP POLICY IF EXISTS "ba_insert_property_scoped" ON public.booking_activities;
CREATE POLICY "ba_insert_property_scoped"
  ON public.booking_activities
  FOR INSERT
  TO authenticated
  WITH CHECK (public.can_access_booking_payment(booking_id));

ALTER TABLE public.booking_payment_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict booking_payment_activities to assigned property" ON public.booking_payment_activities;
CREATE POLICY "Restrict booking_payment_activities to assigned property"
  ON public.booking_payment_activities
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.can_access_booking_payment(booking_id))
  WITH CHECK (public.can_access_booking_payment(booking_id));

DROP POLICY IF EXISTS "frontdesk_data_restriction" ON public.booking_payment_activities;
CREATE POLICY "frontdesk_data_restriction"
  ON public.booking_payment_activities
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.can_access_frontdesk_data())
  WITH CHECK (public.can_access_frontdesk_data());

DROP POLICY IF EXISTS "bpa_read_all" ON public.booking_payment_activities;
DROP POLICY IF EXISTS "bpa_select_property_scoped" ON public.booking_payment_activities;
CREATE POLICY "bpa_select_property_scoped"
  ON public.booking_payment_activities
  FOR SELECT
  TO authenticated
  USING (public.can_access_booking_payment(booking_id));

DROP POLICY IF EXISTS "bpa_insert_system" ON public.booking_payment_activities;
DROP POLICY IF EXISTS "bpa_insert_admin_or_trigger" ON public.booking_payment_activities;
CREATE POLICY "bpa_insert_admin_or_trigger"
  ON public.booking_payment_activities
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin()
    AND public.can_access_booking_payment(booking_id)
  );

-- 5. Extend booking_payments_audit() to also capture UTR & Paid To diffs
CREATE OR REPLACE FUNCTION public.booking_payments_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  a record;
BEGIN
  SELECT * INTO a FROM public.current_actor();
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, summary)
    VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'created', CONCAT('Created payment · ₹', NEW.amount::text, ' · ', NEW.payment_mode, ' · by ', NEW.collected_by));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.amount IS DISTINCT FROM NEW.amount THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Amount', OLD.amount::text, NEW.amount::text, 'Amount changed');
    END IF;
    IF OLD.payment_mode IS DISTINCT FROM NEW.payment_mode THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Mode', OLD.payment_mode, NEW.payment_mode, 'Payment mode changed');
    END IF;
    IF OLD.collected_by IS DISTINCT FROM NEW.collected_by THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Collected By', OLD.collected_by, NEW.collected_by, 'Collected By changed');
    END IF;
    IF OLD.occurred_at IS DISTINCT FROM NEW.occurred_at THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Date', OLD.occurred_at::text, NEW.occurred_at::text, 'Date/Time changed');
    END IF;
    IF COALESCE(OLD.notes, '') IS DISTINCT FROM COALESCE(NEW.notes, '') THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Notes', OLD.notes, NEW.notes, 'Notes changed');
    END IF;
    IF COALESCE(OLD.utr, '') IS DISTINCT FROM COALESCE(NEW.utr, '') THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'UTR', OLD.utr, NEW.utr, 'UTR / Reference changed');
    END IF;
    IF COALESCE(OLD.paid_to, '') IS DISTINCT FROM COALESCE(NEW.paid_to, '') THEN
      INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, field, old_value, new_value, summary)
      VALUES (NEW.id, NEW.booking_id, a.uid, a.display_name, a.role, 'updated', 'Paid To', OLD.paid_to, NEW.paid_to, 'Paid To changed');
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.booking_payment_activities(payment_id, booking_id, actor_id, actor_name, actor_role, action, summary)
    VALUES (OLD.id, OLD.booking_id, a.uid, a.display_name, a.role, 'deleted', CONCAT('Deleted payment · ₹', OLD.amount::text, ' · ', OLD.payment_mode, ' · by ', OLD.collected_by));
    RETURN OLD;
  END IF;
  RETURN NULL;
END
$function$;

-- 6. Transactional payment update & delete RPCs (payment mutation + activity_log + booking_activities atomic)
CREATE OR REPLACE FUNCTION public.update_booking_payment_atomic(
  p_id uuid,
  p_patch jsonb,
  p_actor_email text DEFAULT NULL
)
RETURNS public.booking_payments
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.booking_payments%ROWTYPE;
  v_new public.booking_payments%ROWTYPE;
  v_property_id text;
  v_actor record;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: Admin or Owner access required to update payments' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_old
  FROM public.booking_payments
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found or inaccessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT b.property_id INTO v_property_id
  FROM public.bookings b
  WHERE b.id = v_old.booking_id;

  IF NOT public.has_property_access(v_property_id) THEN
    RAISE EXCEPTION 'Forbidden: no access to booking property' USING ERRCODE = '42501';
  END IF;

  UPDATE public.booking_payments
  SET
    amount = COALESCE((p_patch->>'amount')::numeric, amount),
    payment_mode = COALESCE(NULLIF(p_patch->>'payment_mode', ''), payment_mode),
    collected_by = COALESCE(NULLIF(p_patch->>'collected_by', ''), collected_by),
    occurred_at = COALESCE((p_patch->>'occurred_at')::timestamptz, occurred_at),
    notes = CASE WHEN p_patch ? 'notes' THEN p_patch->>'notes' ELSE notes END,
    utr = CASE WHEN p_patch ? 'utr' THEN NULLIF(trim(COALESCE(p_patch->>'utr', '')), '') ELSE utr END,
    paid_to = CASE WHEN p_patch ? 'paid_to' THEN NULLIF(trim(COALESCE(p_patch->>'paid_to', '')), '') ELSE paid_to END,
    ocr_image_path = CASE WHEN p_patch ? 'ocr_image_path' THEN p_patch->>'ocr_image_path' ELSE ocr_image_path END,
    ocr_data = CASE WHEN p_patch ? 'ocr_data' THEN p_patch->'ocr_data' ELSE ocr_data END
  WHERE id = p_id
  RETURNING * INTO v_new;

  v_before := jsonb_build_object(
    'amount', v_old.amount,
    'payment_mode', v_old.payment_mode,
    'utr', v_old.utr,
    'paid_to', v_old.paid_to,
    'collected_by', v_old.collected_by,
    'occurred_at', v_old.occurred_at,
    'notes', v_old.notes,
    'is_refund', COALESCE(v_old.is_refund, false)
  );
  v_after := jsonb_build_object(
    'amount', v_new.amount,
    'payment_mode', v_new.payment_mode,
    'utr', v_new.utr,
    'paid_to', v_new.paid_to,
    'collected_by', v_new.collected_by,
    'occurred_at', v_new.occurred_at,
    'notes', v_new.notes,
    'is_refund', COALESCE(v_new.is_refund, false)
  );

  PERFORM public.log_activity(
    p_page := 'Payments',
    p_action := 'payment_updated',
    p_entity_type := 'booking_payment',
    p_entity_id := v_new.id::text,
    p_entity_reference := v_new.payment_mode,
    p_summary := CONCAT('Updated payment · ₹', v_old.amount::text, ' (', v_old.payment_mode, ') → ₹', v_new.amount::text, ' (', v_new.payment_mode, ')'),
    p_before := v_before,
    p_after := v_after,
    p_metadata := jsonb_build_object('booking_id', v_new.booking_id, 'property_id', v_property_id),
    p_source := 'manual',
    p_property_id := NULL,
    p_correlation_id := NULL
  );

  SELECT * INTO v_actor FROM public.current_actor();
  INSERT INTO public.booking_activities(booking_id, actor_id, actor_name, actor_role, action, notes, metadata)
  VALUES (
    v_new.booking_id,
    auth.uid(),
    COALESCE(NULLIF(trim(COALESCE(p_actor_email, '')), ''), v_actor.display_name, 'Staff'),
    v_actor.role,
    'payment_updated',
    CONCAT('Updated payment · ₹', v_old.amount::text, ' (', v_old.payment_mode, ') → ₹', v_new.amount::text, ' (', v_new.payment_mode, ')', CASE WHEN v_new.utr IS NOT NULL THEN CONCAT(' · Ref ', v_new.utr) ELSE '' END),
    jsonb_build_object('payment_id', v_new.id, 'before', v_before, 'after', v_after)
  );

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.update_booking_payment_atomic(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_booking_payment_atomic(uuid, jsonb, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_booking_payment_atomic(
  p_id uuid,
  p_actor_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.booking_payments%ROWTYPE;
  v_property_id text;
  v_actor record;
  v_before jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: Admin or Owner access required to delete payments' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_old
  FROM public.booking_payments
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found or inaccessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT b.property_id INTO v_property_id
  FROM public.bookings b
  WHERE b.id = v_old.booking_id;

  IF NOT public.has_property_access(v_property_id) THEN
    RAISE EXCEPTION 'Forbidden: no access to booking property' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.booking_payments WHERE id = p_id;

  v_before := jsonb_build_object(
    'amount', v_old.amount,
    'payment_mode', v_old.payment_mode,
    'utr', v_old.utr,
    'paid_to', v_old.paid_to,
    'collected_by', v_old.collected_by,
    'occurred_at', v_old.occurred_at,
    'notes', v_old.notes,
    'is_refund', COALESCE(v_old.is_refund, false)
  );

  PERFORM public.log_activity(
    p_page := 'Payments',
    p_action := 'payment_deleted',
    p_entity_type := 'booking_payment',
    p_entity_id := v_old.id::text,
    p_entity_reference := v_old.payment_mode,
    p_summary := CONCAT('Deleted ', CASE WHEN COALESCE(v_old.is_refund, false) THEN 'refund' ELSE 'payment' END, ' · ₹', v_old.amount::text, ' · ', v_old.payment_mode),
    p_before := v_before,
    p_after := NULL,
    p_metadata := jsonb_build_object('booking_id', v_old.booking_id, 'property_id', v_property_id),
    p_source := 'manual',
    p_property_id := NULL,
    p_correlation_id := NULL
  );

  SELECT * INTO v_actor FROM public.current_actor();
  INSERT INTO public.booking_activities(booking_id, actor_id, actor_name, actor_role, action, notes, metadata)
  VALUES (
    v_old.booking_id,
    auth.uid(),
    COALESCE(NULLIF(trim(COALESCE(p_actor_email, '')), ''), v_actor.display_name, 'Staff'),
    v_actor.role,
    'payment_deleted',
    CONCAT('Deleted ', CASE WHEN COALESCE(v_old.is_refund, false) THEN 'refund' ELSE 'payment' END, ' · ₹', v_old.amount::text, ' · ', v_old.payment_mode, CASE WHEN v_old.utr IS NOT NULL THEN CONCAT(' · Ref ', v_old.utr) ELSE '' END),
    jsonb_build_object('payment_id', v_old.id, 'before', v_before)
  );

  RETURN jsonb_build_object('deleted', true, 'id', v_old.id);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_booking_payment_atomic(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_booking_payment_atomic(uuid, text) TO authenticated, service_role;
