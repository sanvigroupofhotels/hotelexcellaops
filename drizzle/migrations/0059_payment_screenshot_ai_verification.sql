ALTER TABLE public.booking_payments
  ADD COLUMN IF NOT EXISTS ocr_amount_unverified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS ocr_verified_at timestamptz DEFAULT NULL;
