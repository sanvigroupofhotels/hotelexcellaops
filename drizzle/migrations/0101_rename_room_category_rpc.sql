-- Atomic per-property room category rename RPC.
-- Updates rooms, room_rates, rate_overrides, legacy master_data room_category rows,
-- integrations.config->'room_category_mappings', and app_settings fabhotels_rates rules
-- in one transaction, while leaving historical bookings and quotes untouched.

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
  v_pid text := NULLIF(btrim(p_property_id), '');
  v_old text := NULLIF(btrim(p_old_name), '');
  v_new text := NULLIF(btrim(p_new_name), '');
  v_rooms_updated int := 0;
  v_rates_updated int := 0;
  v_overrides_updated int := 0;
  v_integrations_updated int := 0;
  v_fab_rules_updated int := 0;
  v_int RECORD;
  v_new_map jsonb;
  v_k text;
  v_v text;
  v_changed boolean;
  v_setting RECORD;
  v_new_rules jsonb;
  v_rule jsonb;
  v_rules_changed boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: administrator access required to rename room categories';
  END IF;

  IF v_pid IS NULL OR v_pid = 'all' THEN
    RAISE EXCEPTION 'A specific property must be selected to rename a room category';
  END IF;

  IF NOT public.has_property_access(v_pid) THEN
    RAISE EXCEPTION 'Forbidden: no access to property %', v_pid;
  END IF;

  IF v_old IS NULL OR v_new IS NULL THEN
    RAISE EXCEPTION 'Both old and new category names are required';
  END IF;

  IF v_old = v_new THEN
    RAISE EXCEPTION 'New category name must be different from "%"', v_old;
  END IF;

  -- Prevent colliding with a different existing category in the same property
  IF EXISTS (
    SELECT 1 FROM public.rooms
    WHERE property_id = v_pid
      AND room_type <> v_old
      AND lower(btrim(room_type)) = lower(v_new)
  ) OR EXISTS (
    SELECT 1 FROM public.room_rates
    WHERE property_id = v_pid
      AND room_type <> v_old
      AND lower(btrim(room_type)) = lower(v_new)
  ) OR EXISTS (
    SELECT 1 FROM public.rate_overrides
    WHERE property_id = v_pid
      AND room_type <> v_old
      AND lower(btrim(room_type)) = lower(v_new)
  ) THEN
    RAISE EXCEPTION 'A room category named "%" already exists for this property', v_new;
  END IF;

  UPDATE public.rooms
  SET room_type = v_new
  WHERE property_id = v_pid AND room_type = v_old;
  GET DIAGNOSTICS v_rooms_updated = ROW_COUNT;

  UPDATE public.room_rates
  SET room_type = v_new, updated_at = now()
  WHERE property_id = v_pid AND room_type = v_old;
  GET DIAGNOSTICS v_rates_updated = ROW_COUNT;

  UPDATE public.rate_overrides
  SET room_type = v_new
  WHERE property_id = v_pid AND room_type = v_old;
  GET DIAGNOSTICS v_overrides_updated = ROW_COUNT;

  UPDATE public.master_data
  SET label = v_new
  WHERE property_id = v_pid
    AND category = 'room_category'
    AND (label = v_old OR value = v_old);

  -- Update OTA room_category_mappings on integrations belonging to this property
  FOR v_int IN
    SELECT id, config
    FROM public.integrations
    WHERE COALESCE(NULLIF(btrim(config->>'property_id'), ''), property_id, 'hotel-excella') = v_pid
      AND jsonb_typeof(config->'room_category_mappings') = 'object'
  LOOP
    v_new_map := '{}'::jsonb;
    v_changed := false;
    FOR v_k, v_v IN SELECT key, value FROM jsonb_each_text(v_int.config->'room_category_mappings')
    LOOP
      IF v_v = v_old THEN
        v_new_map := v_new_map || jsonb_build_object(v_k, v_new);
        v_changed := true;
      ELSE
        v_new_map := v_new_map || jsonb_build_object(v_k, v_v);
      END IF;
    END LOOP;

    IF v_changed THEN
      UPDATE public.integrations
      SET config = jsonb_set(config, '{room_category_mappings}', v_new_map, true),
          updated_at = now()
      WHERE id = v_int.id;
      v_integrations_updated := v_integrations_updated + 1;
    END IF;
  END LOOP;

  -- Update FabHotel rate rules for this property in app_settings
  FOR v_setting IN
    SELECT key, value
    FROM public.app_settings
    WHERE (
      key = 'fabhotels_rates:' || v_pid
      OR (v_pid = 'hotel-excella' AND key = 'fabhotels_rates')
    )
      AND jsonb_typeof(value->'rules') = 'array'
  LOOP
    v_new_rules := '[]'::jsonb;
    v_rules_changed := false;
    FOR v_rule IN SELECT elem FROM jsonb_array_elements(v_setting.value->'rules') AS elem
    LOOP
      IF COALESCE(v_rule->>'room_type', '') = v_old THEN
        v_new_rules := v_new_rules || jsonb_build_array(jsonb_set(v_rule, '{room_type}', to_jsonb(v_new), true));
        v_rules_changed := true;
        v_fab_rules_updated := v_fab_rules_updated + 1;
      ELSE
        v_new_rules := v_new_rules || jsonb_build_array(v_rule);
      END IF;
    END LOOP;

    IF v_rules_changed THEN
      UPDATE public.app_settings
      SET value = jsonb_set(v_setting.value, '{rules}', v_new_rules, true),
          updated_at = now()
      WHERE key = v_setting.key;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'rooms_updated', v_rooms_updated,
    'rates_updated', v_rates_updated,
    'overrides_updated', v_overrides_updated,
    'integrations_updated', v_integrations_updated,
    'fabhotels_rules_updated', v_fab_rules_updated
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rename_room_category(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rename_room_category(text, text, text) TO authenticated, service_role;
