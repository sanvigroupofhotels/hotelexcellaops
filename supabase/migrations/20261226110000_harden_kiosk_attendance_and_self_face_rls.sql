-- Forward-only follow-up security hardening for MOD-10:
-- 1. Remove legacy client-side kiosk PostgREST write policies on public.staff_attendance.
--    All shared-kiosk (kiosk_face) and My HR (self_kiosk) punches are executed exclusively
--    through the server-side recordUniversalKioskPunchFn (after face verification /
--    single-use attestation and effective permission / ownership checks), while Admin/Owner
--    HR edits use attendance_insert_admin / attendance_update_admin.
-- 2. Add single-use server-side face verification attestation store (service-role only).

DROP POLICY IF EXISTS "attendance_insert_kiosk" ON public.staff_attendance;
DROP POLICY IF EXISTS "attendance_update_kiosk" ON public.staff_attendance;

CREATE TABLE IF NOT EXISTS public.kiosk_face_attestations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  caller_user_id uuid NOT NULL,
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  face_distance double precision NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kiosk_face_attestations_lookup_idx
  ON public.kiosk_face_attestations (id, caller_user_id, staff_id, expires_at);

REVOKE ALL ON TABLE public.kiosk_face_attestations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.kiosk_face_attestations TO service_role;

ALTER TABLE public.kiosk_face_attestations ENABLE ROW LEVEL SECURITY;
