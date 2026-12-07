-- Proposed SQL migration (0033):
-- Adds Refundable Security Deposit tracking columns on `public.bookings`.
-- Refundable security deposits are tracked separately from taxable room revenue
-- and GST calculations.

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS security_deposit_amount numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS security_deposit_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS security_deposit_notes text,
  ADD COLUMN IF NOT EXISTS security_deposit_refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS security_deposit_refund_mode text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.bookings'::regclass
      AND conname = 'bookings_security_deposit_status_check'
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_security_deposit_status_check
      CHECK (security_deposit_status IN ('none', 'held', 'refunded', 'forfeited'));
  END IF;
END $$;

COMMENT ON COLUMN public.bookings.security_deposit_amount IS
  'Refundable security deposit held for incidentals/damages. Excluded from GST and taxable accommodation revenue.';
