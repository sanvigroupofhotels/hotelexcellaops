-- Additive partial unique index to prevent duplicate FabHotels manual check-in
-- email sends for the same booking_id and idempotency_key.
CREATE UNIQUE INDEX IF NOT EXISTS booking_activities_fabhotels_manual_checkin_idem_idx
  ON public.booking_activities (booking_id, (metadata->>'idempotency_key'))
  WHERE action = 'fabhotels_manual_checkin_email'
    AND deleted_at IS NULL
    AND (metadata->>'idempotency_key') IS NOT NULL;
