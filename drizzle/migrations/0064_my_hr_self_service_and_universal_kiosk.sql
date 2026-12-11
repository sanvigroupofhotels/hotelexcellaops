-- ============================================================================
-- Migration 0064: My HR Self-Service Suite, Zero-Leave Defaults & Universal Kiosk
-- ============================================================================

-- 1. Zero-leave defaults on public.staff (custom quotas remain editable in Staff Master)
ALTER TABLE public.staff
  ALTER COLUMN leave_quota_cl SET DEFAULT 0,
  ALTER COLUMN leave_quota_sl SET DEFAULT 0,
  ALTER COLUMN leave_quota_el SET DEFAULT 0;

-- 2. Grant staff.kiosk to internal Housekeeping and Kitchen roles (third-party vendors filtered in app)
INSERT INTO public.role_permissions (role_key, permission_key)
VALUES
  ('housekeeping', 'staff.kiosk'),
  ('kitchen',      'staff.kiosk')
ON CONFLICT DO NOTHING;

-- 3. Allow linked employees (auth_user_id = auth.uid()) to view/upload/delete their own KYC docs
DROP POLICY IF EXISTS "staff_documents_self_select" ON public.staff_documents;
CREATE POLICY "staff_documents_self_select"
  ON public.staff_documents FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "staff_documents_self_insert" ON public.staff_documents;
CREATE POLICY "staff_documents_self_insert"
  ON public.staff_documents FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "staff_documents_self_delete" ON public.staff_documents;
CREATE POLICY "staff_documents_self_delete"
  ON public.staff_documents FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.id = staff_id AND s.auth_user_id = (select auth.uid())
    )
  );

-- 4. Storage bucket 'staff-documents': allow linked staff to manage files in their own <staff_id>/ folder
--    and allow authenticated internal staff to upload/read kiosk-selfies/
DROP POLICY IF EXISTS frontdesk_photo_restriction ON storage.objects;
CREATE POLICY frontdesk_photo_restriction ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
USING (
  bucket_id NOT IN ('guest-documents', 'payment-screenshots', 'cash-tx-attachments', 'staff-documents')
  OR public.can_access_frontdesk_data()
  OR (
    bucket_id = 'staff-documents'
    AND (
      name LIKE 'kiosk-selfies/%'
      OR EXISTS (
        SELECT 1 FROM public.staff s
        WHERE s.auth_user_id = (select auth.uid())
          AND split_part(name, '/', 1) = s.id::text
      )
    )
  )
)
WITH CHECK (
  bucket_id NOT IN ('guest-documents', 'payment-screenshots', 'cash-tx-attachments', 'staff-documents')
  OR public.can_access_frontdesk_data()
  OR (
    bucket_id = 'staff-documents'
    AND (
      name LIKE 'kiosk-selfies/%'
      OR EXISTS (
        SELECT 1 FROM public.staff s
        WHERE s.auth_user_id = (select auth.uid())
          AND split_part(name, '/', 1) = s.id::text
      )
    )
  )
);

DROP POLICY IF EXISTS "Staff self manage own documents storage" ON storage.objects;
CREATE POLICY "Staff self manage own documents storage"
  ON storage.objects FOR ALL TO authenticated
  USING (
    bucket_id = 'staff-documents'
    AND EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = (select auth.uid())
        AND split_part(name, '/', 1) = s.id::text
    )
  )
  WITH CHECK (
    bucket_id = 'staff-documents'
    AND EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = (select auth.uid())
        AND split_part(name, '/', 1) = s.id::text
    )
  );
