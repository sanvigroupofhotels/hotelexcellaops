DROP POLICY IF EXISTS "staff_shifts_select_all" ON public.staff_shifts;
CREATE POLICY "staff_shifts_select_all"
  ON public.staff_shifts FOR SELECT TO authenticated
  USING (public.has_property_access(property_id));