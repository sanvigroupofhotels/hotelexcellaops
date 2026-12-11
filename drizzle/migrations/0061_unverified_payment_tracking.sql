ALTER TABLE public.booking_payments
  ADD COLUMN IF NOT EXISTS ocr_payee_unverified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS ocr_extracted_payee text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS ocr_flag_cleared_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS ocr_flag_cleared_by uuid DEFAULT NULL REFERENCES auth.users(id);

CREATE INDEX IF NOT EXISTS idx_booking_payments_unverified
  ON public.booking_payments (ocr_amount_unverified, ocr_payee_unverified)
  WHERE (ocr_amount_unverified = true OR ocr_payee_unverified = true);
