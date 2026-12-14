CREATE TABLE public.lost_and_found_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id),
  room_id uuid NULL REFERENCES public.rooms(id) ON DELETE SET NULL,
  booking_id uuid NULL REFERENCES public.bookings(id) ON DELETE SET NULL,
  item_description text NOT NULL,
  category text NOT NULL DEFAULT 'General',
  found_location text NULL,
  found_by_staff_id uuid NULL,
  found_by_name text NULL,
  found_at timestamptz NOT NULL DEFAULT now(),
  photo_path text NULL,
  status text NOT NULL DEFAULT 'stored' CHECK (status IN ('stored','claimed','disposed')),
  claimed_by_name text NULL,
  claimed_at timestamptz NULL,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lost_and_found_property_idx ON public.lost_and_found_items(property_id, found_at DESC);
CREATE INDEX lost_and_found_room_idx ON public.lost_and_found_items(room_id);
CREATE INDEX lost_and_found_booking_idx ON public.lost_and_found_items(booking_id);
ALTER TABLE public.lost_and_found_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY lf_select ON public.lost_and_found_items FOR SELECT TO authenticated
  USING (public.has_property_access(property_id) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));
CREATE POLICY lf_insert ON public.lost_and_found_items FOR INSERT TO authenticated
  WITH CHECK (public.has_property_access(property_id) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));
CREATE POLICY lf_update ON public.lost_and_found_items FOR UPDATE TO authenticated
  USING (public.has_property_access(property_id) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception'))))
  WITH CHECK (public.has_property_access(property_id));
CREATE TRIGGER lf_updated_at BEFORE UPDATE ON public.lost_and_found_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.housekeeping_tasks
  ADD COLUMN inspected_by_user_id uuid NULL,
  ADD COLUMN inspected_by_name text NULL,
  ADD COLUMN inspected_at timestamptz NULL,
  ADD COLUMN inspection_status text NULL CHECK (inspection_status IN ('approved','reclean_needed')),
  ADD COLUMN inspection_notes text NULL;

CREATE TABLE public.hk_restock_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id),
  room_id uuid NULL REFERENCES public.rooms(id) ON DELETE SET NULL,
  item_name text NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','urgent')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fulfilled','cancelled')),
  requested_by_user_id uuid NULL,
  requested_by_name text NULL,
  fulfilled_by_name text NULL,
  fulfilled_at timestamptz NULL,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hk_restock_property_idx ON public.hk_restock_requests(property_id, created_at DESC);
CREATE INDEX hk_restock_room_idx ON public.hk_restock_requests(room_id);
ALTER TABLE public.hk_restock_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY rs_select ON public.hk_restock_requests FOR SELECT TO authenticated
  USING (public.has_property_access(property_id) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));
CREATE POLICY rs_insert ON public.hk_restock_requests FOR INSERT TO authenticated
  WITH CHECK (public.has_property_access(property_id) AND status = 'pending' AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));
CREATE POLICY rs_update ON public.hk_restock_requests FOR UPDATE TO authenticated
  USING (public.has_property_access(property_id) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception'))))
  WITH CHECK (public.has_property_access(property_id));
CREATE TRIGGER rs_updated_at BEFORE UPDATE ON public.hk_restock_requests FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.complaints ADD COLUMN photo_paths text[] NOT NULL DEFAULT '{}';

CREATE POLICY hk_photos_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'hk-issue-photos' AND public.has_property_access((storage.foldername(name))[1]) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));
CREATE POLICY hk_photos_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'hk-issue-photos' AND public.has_property_access((storage.foldername(name))[1]) AND ((select public.is_admin()) OR (select public.has_role((select auth.uid()),'owner')) OR (select public.has_role((select auth.uid()),'fo_staff')) OR (select public.has_role((select auth.uid()),'reception')) OR (select public.has_role((select auth.uid()),'housekeeping'))));