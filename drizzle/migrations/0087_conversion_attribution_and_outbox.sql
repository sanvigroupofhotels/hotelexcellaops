-- PR 1: Attribution persistence & service-role-only Conversion Outbox.
-- Canonical Drizzle application of PR #212, corrected before first application so
-- conversion audit history survives permanent booking deletion.
-- Does NOT weaken any existing RLS policies on public.leads or public.bookings.

-- 1. Non-PII attribution metadata on leads and bookings
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS attribution jsonb,
  ADD COLUMN IF NOT EXISTS attribution_captured_at timestamptz;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS attribution jsonb,
  ADD COLUMN IF NOT EXISTS attribution_captured_at timestamptz;

-- 2. Conversion outbox status enum (includes explicit 'processing' lease state)
DO $$ BEGIN
  CREATE TYPE public.conversion_event_status AS ENUM ('queued', 'processing', 'sent', 'failed', 'skipped');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. Server-side Conversion Outbox
--    - At most 1 `purchase` per (booking_id, channel) via partial unique index
--    - Multiple verified `refund` events per booking via (event_name, channel, idempotency_key)
--    - booking_reference and idempotency_key preserve audit/deduplication after booking purge
CREATE TABLE IF NOT EXISTS public.conversion_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id       text NOT NULL,
  booking_id        uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  booking_reference text NOT NULL,
  event_name        text NOT NULL CHECK (event_name IN ('purchase', 'refund')),
  channel           text NOT NULL CHECK (channel IN ('ga4_mp', 'meta_capi')),
  idempotency_key   text NOT NULL,
  status            public.conversion_event_status NOT NULL DEFAULT 'queued',
  value_inr         numeric(12,2) NOT NULL DEFAULT 0 CHECK (value_inr >= 0),
  currency          text NOT NULL DEFAULT 'INR',
  attribution       jsonb,
  payload           jsonb NOT NULL,
  attempts          int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts      int NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_retry_at     timestamptz NOT NULL DEFAULT now(),
  lease_token       uuid,
  lease_expires_at  timestamptz,
  last_error        text,
  sent_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversion_events_idempotency_uniq UNIQUE (event_name, channel, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS conversion_events_single_purchase_uniq
  ON public.conversion_events (booking_id, channel)
  WHERE event_name = 'purchase';

CREATE INDEX IF NOT EXISTS conversion_events_dispatch_idx
  ON public.conversion_events (status, next_retry_at, lease_expires_at)
  WHERE status IN ('queued', 'failed', 'processing');

-- Strict service-role-only access: no anon or authenticated access
ALTER TABLE public.conversion_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.conversion_events TO service_role;

-- 4. Atomic claim RPC with explicit 'processing' lease & safe recovery:
--    - Expired 'purchase' leases are reclaimed for at-least-once retry (GA4 deduplicates by transaction_id).
--    - Expired 'refund' leases are NEVER auto-reclaimed for re-POST (GA4 does not deduplicate refunds);
--      they are moved to 'failed' (attempts = max_attempts) with an explicit ambiguous_refund_delivery error
--      for operator reconciliation so verified refunds are neither silently dropped nor double-reported.
CREATE OR REPLACE FUNCTION public.claim_due_conversion_events(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 120
)
RETURNS SETOF public.conversion_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lease_secs integer := GREATEST(15, LEAST(COALESCE(p_lease_seconds, 120), 900));
BEGIN
  -- Exhausted purchase claims must also leave processing when their final lease expires.
  -- They cannot be reclaimed because attempts has already reached max_attempts.
  UPDATE public.conversion_events
     SET status = 'failed',
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error = 'purchase_delivery_exhausted: lease_expired_after_max_attempts',
         updated_at = now()
   WHERE status = 'processing'
     AND event_name = 'purchase'
     AND attempts >= max_attempts
     AND lease_expires_at IS NOT NULL
     AND lease_expires_at <= now();

  UPDATE public.conversion_events
     SET status = 'failed',
         attempts = max_attempts,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error = 'ambiguous_refund_delivery: lease_expired_before_finalization',
         updated_at = now()
   WHERE status = 'processing'
     AND event_name = 'refund'
     AND lease_expires_at IS NOT NULL
     AND lease_expires_at <= now();

  RETURN QUERY
  WITH due AS (
    SELECT id
      FROM public.conversion_events
     WHERE attempts < max_attempts
       AND (
         (status IN ('queued', 'failed') AND next_retry_at <= now())
         OR (
            status = 'processing'
           AND event_name = 'purchase'
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= now()
         )
       )
     ORDER BY COALESCE(lease_expires_at, next_retry_at) ASC, created_at ASC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 25), 100))
     FOR UPDATE SKIP LOCKED
  )
   UPDATE public.conversion_events ce
     SET status = 'processing',
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => v_lease_secs),
         attempts = ce.attempts + 1,
         updated_at = now()
    FROM due
   WHERE ce.id = due.id
  RETURNING ce.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_conversion_events(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_conversion_events(integer, integer) TO service_role;