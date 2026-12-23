# Conversion Tracking & Attribution — PR 1 Technical Design

## Scope of PR 1
PR 1 establishes the foundational **attribution contract**, **service-role-only conversion outbox migration**, and **server-side conversion dispatcher** (`src/lib/attribution.ts` + `src/lib/conversion-dispatcher.server.ts`). It does **not** wire live client routes or modify production/campaign settings.

## Key Policy Decisions
1. **Canonical Purchase Value (`booking.amount`)**:
   - A booking emits at most **one** `purchase` event at its first enforceable revenue-bearing commitment (verified Razorpay capture `amountInr > 0`, verified reception payment `advance_paid > 0` on a non-OTA booking, or physical `Checked-In` on a non-OTA Pay-at-Hotel booking).
   - For both partially paid and fully paid bookings, `value_inr` is consistently `booking.amount` (total contracted booking value in INR). Subsequent balance payments or status transitions (`Advance Paid -> Full Paid -> Checked-In`) never emit a second `purchase`.
2. **Verified Refunds Only (Multiple Partial Refunds Supported)**:
   - Cancellations or No-Shows **never** automatically emit a full `refund` conversion.
   - A `refund` event is enqueued **only** when an actual refund is verified (`refundedAmountInr > 0` with a unique `refundReference`, e.g. Razorpay `rfnd_...`) and a `purchase` event was previously `sent` for that `booking_id`, using the actual `refundedAmountInr`.
   - Each verified refund is keyed by `(event_name, channel, idempotency_key)` where `idempotency_key = 'refund:<booking_id>:<refundReference>'`, supporting multiple partial refunds per booking without duplicate dispatch.
   - `purchase` remains strictly 1 per `(booking_id, channel)` via partial unique index `conversion_events_single_purchase_uniq`.
3. **Strict Consent Opt-In & Safe `skipped → queued` Transition**:
   - Server-side dispatch requires `consent_analytics === true`. Unknown (`null`/`undefined`) or `false` consent states are never treated as permission; outbox rows without explicit opt-in are recorded with `status = 'skipped'`.
   - If explicit consent (`consent_analytics === true`) is subsequently granted, a previously `skipped` row can transition to `queued` via an atomic `.eq('status', 'skipped')` update; already-`sent` or `processing` rows are never re-queued.
4. **Database Security**:
   - `public.conversion_events` has RLS enabled with all privileges revoked from `PUBLIC`, `anon`, and `authenticated` (`service_role` only).
   - `public.claim_due_conversion_events(integer)` is `SECURITY DEFINER` with `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE ... TO service_role`.
   - Existing RLS policies on `public.leads` and `public.bookings` are untouched.

## External Delivery & Retry Semantics
- **`purchase` — At-Least-Once External Delivery**: Outbound GA4 Measurement Protocol `purchase` calls are **at-least-once**. If a worker successfully POSTs a `purchase` to GA4 and crashes before DB finalization, the `120s` lease expires and `claim_due_conversion_events` reclaims and retries it; GA4 deduplicates `purchase` by `transaction_id = booking_reference`.
- **`refund` — At-Most-Once Automatic External Dispatch**: GA4 Measurement Protocol does **not** deduplicate standard `refund` events by `transaction_id`. To prevent overstating refunded revenue on ambiguous outcomes:
  - If a worker crashes after POSTing a `refund` (or before finalizing DB state), `claim_due_conversion_events` does **not** auto-reclaim the expired `processing` `refund` row for re-POST; it marks it `status = 'failed'`, `attempts = max_attempts`, `last_error = 'ambiguous_refund_delivery: lease_expired_before_finalization'`.
  - If an outbound `refund` `fetch` times out, aborts, or returns an ambiguous `5xx`, `dispatchConversionEventRow` halts automatic retries (`attempts = max_attempts`, `last_error = 'ambiguous_refund_delivery: ...'`).
  - Verified refunds are never silently dropped: ambiguous rows remain visible in `conversion_events` (`status = 'failed'`) for explicit operator reconciliation.
  - Explicit `429` rate-limit responses (not accepted by GA4) still retry with exponential backoff.
- **Exhausted Purchase Lease Finalization**: If a purchase worker disappears after consuming the final allowed claim, the next claim-RPC invocation marks the expired row `failed` with `purchase_delivery_exhausted: lease_expired_after_max_attempts` and clears its lease. It cannot remain stuck in `processing` indefinitely.
- **Mandatory Lease & Fenced Updates**: `claim_due_conversion_events` moves due rows to `status = 'processing'` with a unique `lease_token` and `lease_expires_at`. `dispatchConversionEventRow` refuses to dispatch any row missing `status === 'processing'`, missing `lease_token`, or with an expired/malformed `lease_expires_at`, and fences completion updates on `(id, status = 'processing', lease_token)`.
- **Bounded Timeout**: Outbound HTTP requests time out at `15s` (`DEFAULT_DISPATCH_TIMEOUT_MS = 15_000`), strictly shorter than the `120s` lease duration.
- **Retry Backoff**: Eligible transient errors (`purchase` `429`/`5xx`/network errors, and `refund` `429`) retry with exponential backoff (`1m → 5m → 15m → 1h → 6h`, up to `max_attempts = 5`). Permanent `4xx` (non-429) errors and unsupported channels (`meta_capi`) are marked `failed` immediately.

## Rollback SQL
```sql
REVOKE ALL ON FUNCTION public.claim_due_conversion_events(integer, integer) FROM service_role;
DROP FUNCTION IF EXISTS public.claim_due_conversion_events(integer, integer);
DROP INDEX IF EXISTS public.conversion_events_single_purchase_uniq;
DROP INDEX IF EXISTS public.conversion_events_dispatch_idx;
DROP TABLE IF EXISTS public.conversion_events;
DROP TYPE IF EXISTS public.conversion_event_status;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS attribution_captured_at, DROP COLUMN IF EXISTS attribution;
ALTER TABLE public.leads DROP COLUMN IF EXISTS attribution_captured_at, DROP COLUMN IF EXISTS attribution;
```
