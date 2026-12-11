-- Add geofence requirement toggle per staff member (defaults to true)
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS geofence_required boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.staff.geofence_required IS 'Whether property GPS radius geofencing is required for this staff member attendance punches';
