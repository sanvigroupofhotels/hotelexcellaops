-- Phase 2B forward fix:
-- 1. Pass raw uuid (v_new.id / v_old.id) to public.log_activity(p_entity_id => uuid) instead of ::text.
-- 2. Explicitly allow both Admin and Owner roles (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role))
--    in booking_payments UPDATE/DELETE policies and atomic payment RPCs.

DROP POLICY IF EXISTS "bp_update_admin_or_owner_role" ON public.booking_payments;
CREATE POLICY "bp_update_admin_or_owner_role"
  ON public.booking_payments
  FOR UPDATE
  TO authenticated
  USING (
    (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role))
    AND public.can_access_booking_payment(booking_id)
  )
  WITH CHECK (
    (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role))
    AND public.can_access_booking_payment(booking_id)
  );

DROP POLICY IF EXISTS "bp_delete_admin" ON public.booking_payments;
CREATE POLICY "bp_delete_admin"
  ON public.booking_payments
  FOR DELETE
  TO authenticated
  USING (
    (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role))
    AND public.can_access_booking_payment(booking_id)
  );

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
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role)) THEN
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
    p_entity_id := v_new.id,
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
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role)) THEN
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
    p_entity_id := v_old.id,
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
