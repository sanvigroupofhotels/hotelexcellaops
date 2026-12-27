-- 0101: Restrict master_data(block_reason) writes to Super Admin (role = 'admin')
-- and add atomic rename_room_category(p_property_id, p_old_name, p_new_name) RPC.

-- 1. Super Admin-only restrictive policies on public.master_data for category = 'block_reason'
DROP POLICY IF EXISTS master_data_block_reason_super_admin_insert ON public.master_data;
CREATE POLICY master_data_block_reason_super_admin_insert
  ON public.master_data
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    category <> 'block_reason'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text = 'admin'
    )
  );

DROP POLICY IF EXISTS master_data_block_reason_super_admin_update ON public.master_data;
CREATE POLICY master_data_block_reason_super_admin_update
  ON public.master_data
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (
    category <> 'block_reason'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text = 'admin'
    )
  )
  WITH CHECK (
    category <> 'block_reason'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text = 'admin'
    )
  );

DROP POLICY IF EXISTS master_data_block_reason_super_admin_delete ON public.master_data;
CREATE POLICY master_data_block_reason_super_admin_delete
  ON public.master_data
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (
    category <> 'block_reason'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text = 'admin'
    )
  );

-- 2. Atomic room category rename RPC scoped to a single property
CREATE OR REPLACE FUNCTION public.rename_room_category(
  p_property_id text,
  p_old_name text,
  p_new_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property_id text := btrim(COALESCE(p_property_id, ''));
  v_old text := btrim(COALESCE(p_old_name, ''));
  v_new text := btrim(COALESCE(p_new_name, ''));
  v_rooms_updated integer := 0;
  v_active_items_updated integer := 0;
  v_overrides_updated integer := 0;
  v_rates_updated integer := 0;
  v_integrations_updated integer := 0;
  v_fabhotels_rules_updated integer := 0;
  v_intg record;
  v_map jsonb;
  v_next_map jsonb;
  v_kv record;
  v_map_changed boolean;
  v_fab_key text;
  v_fab_val jsonb;
  v_fab_arr jsonb;
  v_next_fab jsonb;
  v_elem jsonb;
  v_fab_changed boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role::text IN ('admin', 'owner')
  ) THEN
    RAISE EXCEPTION 'Forbidden: Owner or Super Admin access required';
  END IF;

  IF v_property_id = '' OR v_property_id = 'all' THEN
    RAISE EXCEPTION 'A specific property_id is required';
  END IF;

  IF NOT public.has_property_access(v_property_id) THEN
    RAISE EXCEPTION 'Forbidden: No access to property %', v_property_id;
  END IF;

  IF v_old = '' OR v_new = '' THEN
    RAISE EXCEPTION 'Both old and new category names are required';
  END IF;

  IF v_old = v_new THEN
    RAISE EXCEPTION 'New category name must differ from the current name';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.rooms
    WHERE property_id = v_property_id
      AND lower(btrim(room_type)) = lower(v_new)
      AND lower(btrim(room_type)) <> lower(v_old)
  ) OR EXISTS (
    SELECT 1 FROM public.room_rates
    WHERE property_id = v_property_id
      AND lower(btrim(room_type)) = lower(v_new)
      AND lower(btrim(room_type)) <> lower(v_old)
  ) THEN
    RAISE EXCEPTION 'Category "%" already exists for this property', v_new;
  END IF;

  UPDATE public.rooms
  SET room_type = v_new
  WHERE property_id = v_property_id
    AND lower(btrim(room_type)) = lower(v_old);
  GET DIAGNOSTICS v_rooms_updated = ROW_COUNT;

  -- Update active/future booking_items so availability demand stays accurate,
  -- while preserving historical checked-out, cancelled, no-show, and removed records.
  UPDATE public.booking_items bi
  SET room_type = v_new
  FROM public.bookings b
  WHERE bi.booking_id = b.id
    AND b.property_id = v_property_id
    AND b.deleted_at IS NULL
    AND lower(btrim(COALESCE(bi.room_type, ''))) = lower(v_old)
    AND COALESCE(bi.item_status, 'Confirmed') NOT IN ('Checked-Out', 'Cancelled', 'No-Show', 'Removed')
    AND COALESCE(b.status, 'Pending') NOT IN ('Checked-Out', 'Stay Completed', 'Cancelled', 'No-Show');
  GET DIAGNOSTICS v_active_items_updated = ROW_COUNT;

  UPDATE public.rate_overrides
  SET room_type = v_new
  WHERE property_id = v_property_id
    AND lower(btrim(room_type)) = lower(v_old);
  GET DIAGNOSTICS v_overrides_updated = ROW_COUNT;

  UPDATE public.room_rates
  SET room_type = v_new,
      updated_at = now()
  WHERE property_id = v_property_id
    AND lower(btrim(room_type)) = lower(v_old);
  GET DIAGNOSTICS v_rates_updated = ROW_COUNT;

  FOR v_intg IN
    SELECT id, config
    FROM public.integrations
    WHERE COALESCE(NULLIF(btrim(config->>'property_id'), ''), 'hotel-excella') = v_property_id
      AND jsonb_typeof(config->'room_category_mappings') = 'object'
  LOOP
    v_map := v_intg.config->'room_category_mappings';
    v_next_map := '{}'::jsonb;
    v_map_changed := false;
    FOR v_kv IN SELECT key, value FROM jsonb_each_text(v_map)
    LOOP
      IF lower(btrim(v_kv.value)) = lower(v_old) AND v_kv.value <> v_new THEN
        v_next_map := v_next_map || jsonb_build_object(v_kv.key, v_new);
        v_map_changed := true;
      ELSE
        v_next_map := v_next_map || jsonb_build_object(v_kv.key, v_kv.value);
      END IF;
    END LOOP;
    IF v_map_changed THEN
      UPDATE public.integrations
      SET config = jsonb_set(config, '{room_category_mappings}', v_next_map, true),
          updated_at = now()
      WHERE id = v_intg.id;
      v_integrations_updated := v_integrations_updated + 1;
    END IF;
  END LOOP;

  v_fab_key := CASE
    WHEN v_property_id = 'hotel-excella' THEN 'fabhotels_rates'
    ELSE 'fabhotels_rates:' || v_property_id
  END;
  SELECT value INTO v_fab_val FROM public.app_settings WHERE key = v_fab_key;
  v_fab_arr := CASE
    WHEN v_fab_val IS NOT NULL AND jsonb_typeof(v_fab_val) = 'object' AND jsonb_typeof(v_fab_val->'rules') = 'array'
      THEN v_fab_val->'rules'
    WHEN v_fab_val IS NOT NULL AND jsonb_typeof(v_fab_val) = 'array'
      THEN v_fab_val
    ELSE NULL
  END;
  IF v_fab_arr IS NOT NULL THEN
    v_next_fab := '[]'::jsonb;
    FOR v_elem IN SELECT elem FROM jsonb_array_elements(v_fab_arr) AS elem
    LOOP
      IF lower(btrim(COALESCE(v_elem->>'room_type', ''))) = lower(v_old)
         AND COALESCE(v_elem->>'room_type', '') <> v_new THEN
        v_next_fab := v_next_fab || jsonb_build_array(jsonb_set(v_elem, '{room_type}', to_jsonb(v_new), true));
        v_fabhotels_rules_updated := v_fabhotels_rules_updated + 1;
        v_fab_changed := true;
      ELSE
        v_next_fab := v_next_fab || jsonb_build_array(v_elem);
      END IF;
    END LOOP;
    IF v_fab_changed THEN
      UPDATE public.app_settings
      SET value = CASE
            WHEN jsonb_typeof(v_fab_val) = 'object' THEN jsonb_set(v_fab_val, '{rules}', v_next_fab, true)
            ELSE v_next_fab
          END,
          updated_at = now()
      WHERE key = v_fab_key;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'rooms', v_rooms_updated,
    'active_booking_items', v_active_items_updated,
    'room_rates', v_rates_updated,
    'rate_overrides', v_overrides_updated,
    'integrations_updated', v_integrations_updated,
    'fabhotels_rules_updated', v_fabhotels_rules_updated
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rename_room_category(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rename_room_category(text, text, text) TO authenticated;
