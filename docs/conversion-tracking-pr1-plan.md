# Conversion Tracking & Attribution — PR 1 Technical Design

## Scope of PR 1
PR 1 establishes the foundational **attribution contract**, **service-role-only conversion outbox migration**, and **server-side conversion dispatcher** (`src/lib/attribution.ts` + `src/lib/conversion-dispatcher.server.ts`). It does **not** wire live client routes or modify production/campaign settings.

## Key Policy Decisions
1. **Canonical Purchase Value (`booking.amount`)**:
   - A booking emits at most **one** `purchase` event at its first enforceable revenue-bearing commitment (verified Razorpay capture `amountInr > 0`, verified reception payment `advance_paid > 0` on a non-OTA booking, or physical `Checked-In` on a non-OTA Pay-at-Hotel booking).
   - For both partially paid and fully paid bookings, `value_inr` is consistently `booking.amount` (total contracted booking value in INR). Subsequent balance payments or status transitions (`Advance Paid -> Full Paid -> Checked-In`) never emit a second `purchase`.
2. **Verified Refunds Only**:
   - Cancellations or No-Shows **never** automatically emit a full `refund` conversion.
   - A `refund` event is enqueued **only** when an actual refund is verified (`refundedAmountInr > 0`) and a `purchase` event was previously `sent` for that `booking_id`, using the actual `refundedAmountInr`.
3. **Strict Consent Opt-In**:
   - Server-side dispatch requires `consent_analytics === true`. Unknown (`null`/`undefined`) or `false` consent states are never treated as permission; outbox rows without explicit opt-in are recorded with `status = 'skipped'`.
4. **Database Security**:
   - `public.conversion_events` has RLS enabled with all privileges revoked from `PUBLIC`, `anon`, and `authenticated` (`service_role` only).
   - `public.claim_due_conversion_events(integer)` is `SECURITY DEFINER` with `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE ... TO service_role`.
   - Existing RLS policies on `public.leads` and `public.bookings` are untouched.

## External Delivery & Retry Semantics
- **At-Least-Once External Delivery**: Outbound GA4 Measurement Protocol calls are **at-least-once**. If a worker successfully POSTs to GA4 and crashes before DB finalization, the lease expires (`120s` default) and another worker reclaims and retries the row; GA4 deduplicates by `transaction_id = booking_reference`.
- **Mandatory Lease & Fenced Updates**: `claim_due_conversion_events` moves due rows to `status = 'processing'` with a unique `lease_token` and `lease_expires_at`. `dispatchConversionEventRow` refuses to dispatch any row missing `status === 'processing'`, missing `lease_token`, or with an expired `lease_expires_at`, and fences completion updates on `(id, status = 'processing', lease_token)`.
- **Bounded Timeout**: Outbound HTTP requests time out at `15s` (`DEFAULT_DISPATCH_TIMEOUT_MS = 15_000`), strictly shorter than the `120s` lease duration.
- **Retry Backoff**: Transient `429`/`5xx`/network errors retry with exponential backoff (`1m → 5m → 15m → 1h → 6h`, up to `max_attempts = 5`). Permanent `4xx` (non-429) errors and unsupported channels (`meta_capi`) are marked `failed` immediately.

## Rollback SQL
```sql
REVOKE ALL ON FUNCTION public.claim_due_conversion_events(integer, integer) FROM service_role;
DROP FUNCTION IF EXISTS public.claim_due_conversion_events(integer, integer);
DROP INDEX IF EXISTS public.conversion_events_dispatch_idx;
DROP TABLE IF EXISTS public.conversion_events;
DROP TYPE IF EXISTS public.conversion_event_status;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS attribution_captured_at, DROP COLUMN IF EXISTS attribution;
ALTER TABLE public.leads DROP COLUMN IF EXISTS attribution_captured_at, DROP COLUMN IF EXISTS attribution;
```
