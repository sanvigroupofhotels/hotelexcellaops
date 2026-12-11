-- Migration 0055: Super Admin Audit Log & Booking Activities Soft-Delete + Recycle Bin

ALTER TABLE public.activity_log
  ADD COLUMN IF NOT EXISTS deleted_at timestamp with time zone DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT NULL;

ALTER TABLE public.booking_activities
  ADD COLUMN IF NOT EXISTS deleted_at timestamp with time zone DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_activity_log_active
  ON public.activity_log (property_key, occurred_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_booking_activities_active
  ON public.booking_activities (booking_id, created_at DESC)
  WHERE deleted_at IS NULL;
