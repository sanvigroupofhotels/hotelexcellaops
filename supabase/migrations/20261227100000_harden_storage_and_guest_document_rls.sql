-- Migration 0102: DEF-SEC-002 & DEF-SEC-003
-- Enforce property-scoped AS RESTRICTIVE RLS on public.booking_tokens,
-- public.guest_documents, and all 7 operational storage buckets in storage.objects.

-- ---------------------------------------------------------------------------
-- 1. DEF-SEC-003: public.booking_tokens & public.guest_documents
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Restrict booking_tokens to accessible properties" ON public.booking_tokens;
CREATE POLICY "Restrict booking_tokens to accessible properties"
  ON public.booking_tokens
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.bookings b
      WHERE b.id = booking_tokens.booking_id
        AND public.has_property_access(b.property_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.bookings b
      WHERE b.id = booking_tokens.booking_id
        AND public.has_property_access(b.property_id)
    )
  );

DROP POLICY IF EXISTS "Restrict guest_documents to accessible properties" ON public.guest_documents;
CREATE POLICY "Restrict guest_documents to accessible properties"
  ON public.guest_documents
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    (
      booking_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.id = guest_documents.booking_id
          AND public.has_property_access(b.property_id)
      )
    )
    OR (
      booking_id IS NULL
      AND customer_id IS NOT NULL
      AND (
        public.is_admin()
        OR EXISTS (
          SELECT 1
          FROM public.bookings b
          WHERE b.customer_id = guest_documents.customer_id
            AND public.has_property_access(b.property_id)
        )
      )
    )
  )
  WITH CHECK (
    (
      booking_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.id = guest_documents.booking_id
          AND public.has_property_access(b.property_id)
      )
    )
    OR (
      booking_id IS NULL
      AND customer_id IS NOT NULL
      AND (
        public.is_admin()
        OR EXISTS (
          SELECT 1
          FROM public.bookings b
          WHERE b.customer_id = guest_documents.customer_id
            AND public.has_property_access(b.property_id)
        )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. DEF-SEC-002: storage.objects property isolation across all 7 buckets
--    (guest-documents, payment-screenshots, cash-tx-attachments,
--     staff-documents, inventory-photos, laundry-slips, hk-issue-photos)
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Restrict operational storage buckets to accessible properties" ON storage.objects;
CREATE POLICY "Restrict operational storage buckets to accessible properties"
  ON storage.objects
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    name NOT LIKE '%..%'
    AND (
      bucket_id NOT IN (
        'guest-documents',
        'payment-screenshots',
        'cash-tx-attachments',
        'staff-documents',
        'inventory-photos',
        'laundry-slips',
        'hk-issue-photos'
      )
      OR (
        bucket_id = 'guest-documents'
        AND (
          (
            split_part(name, '/', 1) = 'customer'
            AND (
              public.is_admin()
              OR EXISTS (
                SELECT 1
                FROM public.bookings b
                WHERE b.customer_id::text = split_part(name, '/', 2)
                  AND public.has_property_access(b.property_id)
              )
            )
          )
          OR (
            split_part(name, '/', 1) <> 'customer'
            AND EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.id::text = split_part(name, '/', 1)
                AND public.has_property_access(b.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'payment-screenshots'
        AND (
          (
            split_part(name, '/', 1) IN ('_orphan', '_copilot')
            AND public.can_access_frontdesk_data()
            AND (
              owner = auth.uid()
              OR public.is_admin()
              OR EXISTS (
                SELECT 1
                FROM public.booking_payments bp
                JOIN public.bookings b ON b.id = bp.booking_id
                WHERE bp.ocr_image_path = storage.objects.name
                  AND public.has_property_access(b.property_id)
              )
            )
          )
          OR (
            split_part(name, '/', 1) NOT IN ('_orphan', '_copilot')
            AND EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.id::text = split_part(name, '/', 1)
                AND public.has_property_access(b.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'cash-tx-attachments'
        AND EXISTS (
          SELECT 1
          FROM public.cash_transactions ct
          WHERE ct.id::text = split_part(name, '/', 2)
            AND public.has_property_access(ct.property_id)
        )
      )
      OR (
        bucket_id = 'staff-documents'
        AND (
          (
            split_part(name, '/', 1) = 'kiosk-selfies'
            AND EXISTS (
              SELECT 1
              FROM public.staff s
              WHERE s.id::text = split_part(name, '/', 2)
                AND public.has_property_access(s.property_id)
            )
          )
          OR (
            split_part(name, '/', 1) <> 'kiosk-selfies'
            AND EXISTS (
              SELECT 1
              FROM public.staff s
              WHERE s.id::text = split_part(name, '/', 1)
                AND public.has_property_access(s.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'inventory-photos'
        AND EXISTS (
          SELECT 1
          FROM public.inventory_items ii
          WHERE ii.id::text = split_part(name, '/', 1)
            AND public.has_property_access(ii.property_id)
        )
      )
      OR (
        bucket_id = 'laundry-slips'
        AND EXISTS (
          SELECT 1
          FROM public.laundry_batches lb
          WHERE lb.id::text = split_part(name, '/', 1)
            AND public.has_property_access(lb.property_id)
        )
      )
      OR (
        bucket_id = 'hk-issue-photos'
        AND public.has_property_access((storage.foldername(name))[1])
      )
    )
  )
  WITH CHECK (
    name NOT LIKE '%..%'
    AND (
      bucket_id NOT IN (
        'guest-documents',
        'payment-screenshots',
        'cash-tx-attachments',
        'staff-documents',
        'inventory-photos',
        'laundry-slips',
        'hk-issue-photos'
      )
      OR (
        bucket_id = 'guest-documents'
        AND (
          (
            split_part(name, '/', 1) = 'customer'
            AND (
              public.is_admin()
              OR EXISTS (
                SELECT 1
                FROM public.bookings b
                WHERE b.customer_id::text = split_part(name, '/', 2)
                  AND public.has_property_access(b.property_id)
              )
            )
          )
          OR (
            split_part(name, '/', 1) <> 'customer'
            AND EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.id::text = split_part(name, '/', 1)
                AND public.has_property_access(b.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'payment-screenshots'
        AND (
          (
            split_part(name, '/', 1) IN ('_orphan', '_copilot')
            AND public.can_access_frontdesk_data()
          )
          OR (
            split_part(name, '/', 1) NOT IN ('_orphan', '_copilot')
            AND EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.id::text = split_part(name, '/', 1)
                AND public.has_property_access(b.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'cash-tx-attachments'
        AND (
          EXISTS (
            SELECT 1
            FROM public.cash_transactions ct
            WHERE ct.id::text = split_part(name, '/', 2)
              AND public.has_property_access(ct.property_id)
          )
          OR (
            split_part(name, '/', 1) = auth.uid()::text
            AND public.can_access_frontdesk_data()
          )
        )
      )
      OR (
        bucket_id = 'staff-documents'
        AND (
          (
            split_part(name, '/', 1) = 'kiosk-selfies'
            AND EXISTS (
              SELECT 1
              FROM public.staff s
              WHERE s.id::text = split_part(name, '/', 2)
                AND public.has_property_access(s.property_id)
            )
          )
          OR (
            split_part(name, '/', 1) <> 'kiosk-selfies'
            AND EXISTS (
              SELECT 1
              FROM public.staff s
              WHERE s.id::text = split_part(name, '/', 1)
                AND public.has_property_access(s.property_id)
            )
          )
        )
      )
      OR (
        bucket_id = 'inventory-photos'
        AND EXISTS (
          SELECT 1
          FROM public.inventory_items ii
          WHERE ii.id::text = split_part(name, '/', 1)
            AND public.has_property_access(ii.property_id)
        )
      )
      OR (
        bucket_id = 'laundry-slips'
        AND EXISTS (
          SELECT 1
          FROM public.laundry_batches lb
          WHERE lb.id::text = split_part(name, '/', 1)
            AND public.has_property_access(lb.property_id)
        )
      )
      OR (
        bucket_id = 'hk-issue-photos'
        AND public.has_property_access((storage.foldername(name))[1])
      )
    )
  );
