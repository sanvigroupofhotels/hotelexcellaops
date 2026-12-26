-- Forward-only security fix for enroll_staff_face_for_kiosk (0071):
-- Enforce effective public.my_permissions() (staff.master / staff.kiosk),
-- honoring explicit per-user denials while preserving property isolation
-- and the 0069 Super Admin exception.

CREATE OR REPLACE FUNCTION public.enroll_staff_face_for_kiosk(
  _staff_id uuid,
  _face_descriptor jsonb,
  _face_photo_path text DEFAULT NULL
) RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _s record;
  _is_admin boolean;
  _has_master boolean;
  _has_kiosk boolean;
  _now timestamptz := now();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _face_descriptor IS NULL OR jsonb_typeof(_face_descriptor) <> 'array' OR jsonb_array_length(_face_descriptor) = 0 THEN
    RAISE EXCEPTION 'A valid face descriptor is required' USING ERRCODE = '22023';
  END IF;

  SELECT id, property_id, active, face_descriptor INTO _s
  FROM public.staff WHERE id = _staff_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff member not found' USING ERRCODE = 'P0002';
  END IF;

  _is_admin := public.is_admin();
  SELECT
    EXISTS (SELECT 1 FROM public.my_permissions() p WHERE p = 'staff.master'),
    EXISTS (SELECT 1 FROM public.my_permissions() p WHERE p = 'staff.kiosk')
  INTO _has_master, _has_kiosk;

  IF _is_admin THEN
    IF NOT public.has_property_access(_s.property_id) THEN
      RAISE EXCEPTION 'Not allowed to enroll faces for another property' USING ERRCODE = '42501';
    END IF;
    IF _s.face_descriptor IS NOT NULL AND NOT _has_master THEN
      RAISE EXCEPTION 'Forbidden: effective staff.master permission required to re-register face' USING ERRCODE = '42501';
    END IF;
    IF NOT _has_master AND NOT _has_kiosk THEN
      RAISE EXCEPTION 'Forbidden: effective staff.master or staff.kiosk permission required' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT public.has_role(_uid, 'fo_staff'::app_role)
       OR NOT _has_kiosk
       OR NOT public.has_property_access(_s.property_id) THEN
      RAISE EXCEPTION 'Not allowed to enroll faces for this staff member' USING ERRCODE = '42501';
    END IF;
    IF _s.active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Only active staff can be enrolled' USING ERRCODE = '42501';
    END IF;
    IF _s.face_descriptor IS NOT NULL THEN
      RAISE EXCEPTION 'Face already registered; ask Admin or Owner to re-register' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF _face_photo_path IS NOT NULL AND split_part(_face_photo_path, '/', 1) <> _staff_id::text THEN
    RAISE EXCEPTION 'Photo path must belong to this staff member' USING ERRCODE = '22023';
  END IF;

  UPDATE public.staff
     SET face_descriptor = _face_descriptor,
         face_photo_path = COALESCE(_face_photo_path, face_photo_path),
         face_enrolled_at = _now
   WHERE id = _staff_id;

  RETURN _now;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enroll_staff_face_for_kiosk(uuid, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.enroll_staff_face_for_kiosk(uuid, jsonb, text) TO authenticated;

DROP POLICY IF EXISTS "Reception upload kiosk face photos" ON storage.objects;
CREATE POLICY "Reception upload kiosk face photos"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'staff-documents'
  AND (select public.has_role((select auth.uid()), 'fo_staff'::app_role))
  AND 'staff.kiosk' IN (SELECT public.my_permissions())
  AND split_part(name, '/', 2) LIKE 'face\_%'
  AND EXISTS (
    SELECT 1 FROM public.staff s
    WHERE s.id::text = split_part(storage.objects.name, '/', 1)
      AND s.active = true
      AND s.face_descriptor IS NULL
      AND public.has_property_access(s.property_id)
  )
);
