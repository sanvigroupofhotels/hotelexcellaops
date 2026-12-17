-- Draft Migration for Lovable to apply before publishing Phase 2:
-- 1. Adds unguessable room-specific QR token (public.rooms.service_qr_token)
-- 2. Adds minimal indexes for the Live SLA Service Desk board queries

ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS service_qr_token uuid NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX IF NOT EXISTS rooms_service_qr_token_uidx
  ON public.rooms (service_qr_token);

CREATE INDEX IF NOT EXISTS hk_restock_requests_prop_status_created_idx
  ON public.hk_restock_requests (property_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS complaints_prop_status_created_idx
  ON public.complaints (property_id, status, created_at DESC);
