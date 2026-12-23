-- PR 1: Attribution persistence & service-role-only Conversion Outbox.
-- Does NOT weaken any existing RLS policies on public.leads or public.bookings.

-- 1. Non-PII attribution metadata on leads and bookings
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS attribution jsonb,
  ADD COLUMN IF NOT EXISTS attribution_captured_at timestamptz;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS attribution jsonb,
  ADD COLUMN IF NOT EXISTS attribution_captured_at timestamptz;

-- 2. Conversion outbox status enum
DO $$ BEGIN
  CREATE TYPE public.conversion_event_status AS ENUM ('queued', 'sent', 'failed', 'skipped');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. Server-side Conversion Outbox (strictly 1 event per booking_id + event_name + channel)
CREATE TABLE IF NOT EXISTS public.conversion_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id       text NOT NULL,
  booking_id        uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  booking_reference text NOT NULL,
  event_name        text NOT NULL CHECK (event_name IN ('purchase', 'refund')),
  channel           text NOT NULL CHECK (channel IN ('ga4_mp', 'meta_capi')),
  status            public.conversion_event_status NOT NULL DEFAULT 'queued',
  value_inr         numeric(12,2) NOT NULL DEFAULT 0 CHECK (value_inr >= 0),
  currency          text NOT NULL DEFAULT 'INR',
  attribution       jsonb,
  payload           jsonb NOT NULL,
  attempts          int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts      int NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_retry_at     timestamptz NOT NULL DEFAULT now(),
  last_error        text,
  sent_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversion_events_booking_event_channel_uniq UNIQUE (booking_id, event_name, channel)
);

CREATE INDEX IF NOT EXISTS conversion_events_dispatch_idx
  ON public.conversion_events (status, next_retry_at)
  WHERE status IN ('queued', 'failed');

-- Strict service-role-only access: no anon or authenticated access
ALTER TABLE public.conversion_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.conversion_events TO service_role;

-- 4. Atomic claim RPC for outbox workers (prevents concurrent double-dispatch)
CREATE OR REPLACE FUNCTION public.claim_due_conversion_events(p_limit integer DEFAULT 25)
RETURNS SETOF public.conversion_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT id
      FROM public.conversion_events
     WHERE status IN ('queued', 'failed')
       AND attempts < max_attempts
       AND next_retry_at <= now()
     ORDER BY next_retry_at ASC, created_at ASC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 25), 100))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.conversion_events ce
     SET attempts = ce.attempts + 1,
         updated_at = now()
    FROM due
   WHERE ce.id = due.id
  RETURNING ce.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_conversion_events(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_conversion_events(integer) TO service_role;
