CREATE OR REPLACE FUNCTION public.current_housekeeping_room_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT room_id FROM public.housekeeping_room_assignments WHERE user_id = (SELECT auth.uid());
$$;
REVOKE ALL ON FUNCTION public.current_housekeeping_room_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_housekeeping_room_ids() TO authenticated, service_role;
DROP POLICY IF EXISTS hk_assigned_rooms_only ON public.rooms;
CREATE POLICY hk_assigned_rooms_only ON public.rooms AS RESTRICTIVE FOR ALL TO authenticated
 USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')) OR (SELECT public.has_role((SELECT auth.uid()), 'owner')) OR (SELECT public.has_role((SELECT auth.uid()), 'fo_staff')) OR NOT (SELECT public.has_role((SELECT auth.uid()), 'housekeeping')) OR id IN (SELECT public.current_housekeeping_room_ids()))
 WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')) OR (SELECT public.has_role((SELECT auth.uid()), 'owner')) OR (SELECT public.has_role((SELECT auth.uid()), 'fo_staff')) OR NOT (SELECT public.has_role((SELECT auth.uid()), 'housekeeping')) OR id IN (SELECT public.current_housekeeping_room_ids()));