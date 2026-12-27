/**
 * Server-side Conversion Outbox & Dispatcher (PR 1).
 *
 * Authoritative purchase/refund conversion emitter for HEOS:
 *  1. Purchase value is ALWAYS `booking.amount` (total contracted INR value) —
 *     emitted at most once per booking at its first enforceable revenue commitment.
 *  2. Refunds are emitted ONLY when an actual refund is verified (`refundedAmountInr > 0`)
 *     and a prior `purchase` event was `sent` for that booking.
 *  3. Strict consent opt-in: `consent_analytics === true` is required. Unknown or false
 *     consent records `status = 'skipped'` and is never dispatched.
 *  4. Zero PII: guest names, phones, emails, and addresses are structurally excluded.
 */

import { z } from "zod";
import {
  inheritBookingAttribution,
  resolveAttributionWindowDays,
  sanitizeAttribution,
  type AttributionPayload,
} from "@/lib/attribution";
import { phoneSearchVariants } from "@/lib/phone";

export type ConversionEventName = "purchase" | "refund";
export type ConversionChannel = "ga4_mp" | "meta_capi";
export type ConversionEventStatus = "queued" | "processing" | "sent" | "failed" | "skipped";

export const SUPPORTED_CONVERSION_CHANNELS: ReadonlySet<ConversionChannel> = new Set(["ga4_mp"]);

export function assertSupportedConversionChannel(channel: ConversionChannel): void {
  if (!SUPPORTED_CONVERSION_CHANNELS.has(channel)) {
    throw new Error(`Unsupported conversion channel "${channel}": only ga4_mp is currently implemented.`);
  }
}

export interface ConversionBookingInput {
  id: string;
  property_id?: string | null;
  booking_reference?: string | null;
  status?: string | null;
  amount?: number | null;
  advance_paid?: number | null;
  lead_source?: string | null;
  source_channel?: string | null;
  ota_provider?: string | null;
  deleted_at?: string | null;
  attribution?: AttributionPayload | null;
}

export interface ConversionOutboxRow {
  id: string;
  property_id: string;
  booking_id: string | null;
  booking_reference: string;
  event_name: ConversionEventName;
  channel: ConversionChannel;
  idempotency_key?: string;
  status: ConversionEventStatus;
  value_inr: number;
  currency: string;
  attribution: AttributionPayload | null;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
  lease_token?: string | null;
  lease_expires_at?: string | null;
  last_error: string | null;
  sent_at: string | null;
}

const BACKOFF_MINUTES = [1, 5, 15, 60, 360] as const;
export const DEFAULT_DISPATCH_TIMEOUT_MS = 15_000;

export function computeNextRetryAt(attempts: number, now: Date = new Date()): string {
  const idx = Math.max(0, Math.min(BACKOFF_MINUTES.length - 1, attempts - 1));
  const ms = BACKOFF_MINUTES[idx] * 60_000;
  return new Date(now.getTime() + ms).toISOString();
}

export function isOtaBooking(
  booking: Pick<ConversionBookingInput, "lead_source" | "source_channel" | "ota_provider"> | null | undefined,
): boolean {
  if (!booking) return false;
  const hay = `${booking.lead_source ?? ""} ${booking.source_channel ?? ""} ${booking.ota_provider ?? ""}`.toLowerCase();
  return (
    hay.includes("fabhotel") ||
    hay.includes("hotelzify") ||
    hay.includes("ota:") ||
    hay.includes("makemytrip") ||
    hay.includes("goibibo") ||
    hay.includes("booking.com")
  );
}

/**
 * Authoritative revenue-bearing commitment check for emitting `purchase`:
 *  - Not deleted, non-OTA, positive contracted `amount > 0`
 *  - Not `Pending`, `Draft`, `Cancelled`, or `No-Show`
 *  - Must have either verified payment (`advance_paid > 0`) OR physical `Checked-In`
 *    (so an unpaid `Confirmed` pay-at-hotel reservation does not fire `purchase` prematurely).
 */
export function shouldEmitPurchaseForBooking(booking: ConversionBookingInput | null | undefined): boolean {
  if (!booking) return false;
  if (booking.deleted_at) return false;
  if (isOtaBooking(booking)) return false;
  const amount = Number(booking.amount ?? 0);
  if (!(amount > 0)) return false;
  const status = String(booking.status ?? "").trim();
  if (["Draft", "Pending", "Cancelled", "No-Show"].includes(status)) return false;
  const advancePaid = Number(booking.advance_paid ?? 0);
  if (advancePaid > 0) return true;
  if (status === "Checked-In" || status === "Checked-Out" || status === "Stay Completed") return true;
  return false;
}

export function hasAnalyticsConsent(attr: AttributionPayload | null | undefined): boolean {
  return attr?.consent_analytics === true;
}

const ga4EventPayloadSchema = z.object({
  client_id: z.string().min(1).max(128),
  non_personalized_ads: z.boolean().optional(),
  events: z
    .array(
      z.object({
        name: z.enum(["purchase", "refund"]),
        params: z.object({
          transaction_id: z.string().min(1).max(80),
          value: z.number().positive(),
          currency: z.literal("INR"),
          affiliation: z.string().max(64).optional(),
          utm_source: z.string().max(120).optional(),
          utm_medium: z.string().max(120).optional(),
          utm_campaign: z.string().max(160).optional(),
          gclid: z.string().max(200).optional(),
        }),
      }),
    )
    .length(1),
});

function resolveClientId(bookingId: string, attr: AttributionPayload | null | undefined): string {
  const cid = attr?.ga_client_id?.trim();
  if (cid) return cid.slice(0, 128);
  return `heos.${bookingId}`;
}

export function buildNonPiiGa4PurchasePayload(input: {
  booking: ConversionBookingInput;
  attribution: AttributionPayload | null;
}): Record<string, any> {
  const value = Number(Number(input.booking.amount ?? 0).toFixed(2));
  const ref = String(input.booking.booking_reference || input.booking.id).trim().slice(0, 80);
  const attr = sanitizeAttribution(input.attribution);
  return ga4EventPayloadSchema.parse({
    client_id: resolveClientId(input.booking.id, attr),
    events: [
      {
        name: "purchase",
        params: {
          transaction_id: ref,
          value,
          currency: "INR",
          affiliation: String(input.booking.source_channel || "Direct").slice(0, 64),
          ...(attr?.utm_source ? { utm_source: attr.utm_source } : {}),
          ...(attr?.utm_medium ? { utm_medium: attr.utm_medium } : {}),
          ...(attr?.utm_campaign ? { utm_campaign: attr.utm_campaign } : {}),
          ...(attr?.gclid ? { gclid: attr.gclid } : {}),
        },
      },
    ],
  });
}

export function buildNonPiiGa4RefundPayload(input: {
  booking: ConversionBookingInput;
  refundedAmountInr: number;
  attribution: AttributionPayload | null;
}): Record<string, any> {
  const value = Number(Number(input.refundedAmountInr).toFixed(2));
  if (!(value > 0)) {
    throw new Error("Refund conversion requires refundedAmountInr > 0");
  }
  const ref = String(input.booking.booking_reference || input.booking.id).trim().slice(0, 80);
  const attr = sanitizeAttribution(input.attribution);
  return ga4EventPayloadSchema.parse({
    client_id: resolveClientId(input.booking.id, attr),
    events: [
      {
        name: "refund",
        params: {
          transaction_id: ref,
          value,
          currency: "INR",
        },
      },
    ],
  });
}

export async function enqueueBookingPurchaseConversion(input: {
  supabaseAdmin: any;
  booking: ConversionBookingInput;
  attribution?: AttributionPayload | null;
  channel?: ConversionChannel;
  now?: Date;
}): Promise<{ enqueued: boolean; status: ConversionEventStatus | "ineligible"; reason?: string }> {
  const { supabaseAdmin, booking } = input;
  if (!shouldEmitPurchaseForBooking(booking)) {
    return { enqueued: false, status: "ineligible", reason: "booking_not_revenue_committed" };
  }

  const channel: ConversionChannel = input.channel ?? "ga4_mp";
  assertSupportedConversionChannel(channel);
  const nowIso = (input.now ?? new Date()).toISOString();
  const attr = sanitizeAttribution(input.attribution ?? booking.attribution ?? null);
  const consentGranted = hasAnalyticsConsent(attr);
  const status: ConversionEventStatus = consentGranted ? "queued" : "skipped";
  const payload = buildNonPiiGa4PurchasePayload({ booking, attribution: attr });
  const ref = String(booking.booking_reference || booking.id).trim().slice(0, 80);
  const idempotencyKey = `purchase:${booking.id}`;

  const { error } = await supabaseAdmin
    .from("conversion_events")
    .upsert(
      {
        property_id: String(booking.property_id || "hotel-excella"),
        booking_id: booking.id,
        booking_reference: ref,
        event_name: "purchase",
        channel,
        idempotency_key: idempotencyKey,
        status,
        value_inr: Number(Number(booking.amount ?? 0).toFixed(2)),
        currency: "INR",
        attribution: attr,
        payload,
        last_error: consentGranted ? null : "consent_not_granted",
      },
      { onConflict: "event_name,channel,idempotency_key", ignoreDuplicates: true },
    );
  if (error) throw error;

  // Safe transition: if a prior row was `skipped` solely because consent was
  // not yet granted, and explicit consent is now granted, promote ONLY `skipped`
  // -> `queued` atomically. Never re-queue `queued`, `processing`, `sent`, or `failed`.
  if (consentGranted) {
    const { data: existing, error: selErr } = await supabaseAdmin
      .from("conversion_events")
      .select("id, status")
      .eq("event_name", "purchase")
      .eq("channel", channel)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (selErr) throw selErr;
    if (existing?.status === "skipped") {
      const { error: updErr } = await supabaseAdmin
        .from("conversion_events")
        .update({
          status: "queued",
          attribution: attr,
          payload,
          last_error: null,
          next_retry_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .eq("status", "skipped");
      if (updErr) throw updErr;
      return { enqueued: true, status: "queued" };
    }
    if (existing?.status) {
      return { enqueued: true, status: existing.status as ConversionEventStatus };
    }
  }

  return { enqueued: true, status };
}

/**
 * Enqueues a `refund` conversion ONLY if:
 *  1. `refundedAmountInr > 0` with a non-empty `refundReference` (supports multiple
 *     independently verified partial refunds per booking, idempotent per refundReference),
 *  2. A `purchase` row with `status = 'sent'` exists for `booking.id`, and
 *  3. Strict analytics opt-in (`consent_analytics === true`) is present (or safely
 *     promotes a previously `skipped` refund row when consent is later granted).
 */
export async function enqueueVerifiedBookingRefundConversion(input: {
  supabaseAdmin: any;
  booking: ConversionBookingInput;
  refundedAmountInr: number;
  refundReference: string;
  attribution?: AttributionPayload | null;
  channel?: ConversionChannel;
  now?: Date;
}): Promise<{ enqueued: boolean; status: ConversionEventStatus | "ineligible"; reason?: string }> {
  const { supabaseAdmin, booking, refundedAmountInr } = input;
  if (!(refundedAmountInr > 0)) {
    return { enqueued: false, status: "ineligible", reason: "no_verified_refund_amount" };
  }
  const cleanRefundRef = String(input.refundReference ?? "").trim().slice(0, 120);
  if (!cleanRefundRef) {
    return { enqueued: false, status: "ineligible", reason: "missing_refund_reference" };
  }
  const channel: ConversionChannel = input.channel ?? "ga4_mp";
  assertSupportedConversionChannel(channel);
  const nowIso = (input.now ?? new Date()).toISOString();

  const { data: priorPurchase, error: lookupErr } = await supabaseAdmin
    .from("conversion_events")
    .select("id, status, attribution")
    .eq("booking_id", booking.id)
    .eq("event_name", "purchase")
    .eq("channel", channel)
    .maybeSingle();
  if (lookupErr) throw lookupErr;

  if (!priorPurchase || priorPurchase.status !== "sent") {
    return { enqueued: false, status: "ineligible", reason: "no_sent_purchase_to_refund" };
  }

  const attr = sanitizeAttribution(input.attribution ?? booking.attribution ?? priorPurchase.attribution ?? null);
  const consentGranted = hasAnalyticsConsent(attr);
  const status: ConversionEventStatus = consentGranted ? "queued" : "skipped";
  const payload = buildNonPiiGa4RefundPayload({ booking, refundedAmountInr, attribution: attr });
  const ref = String(booking.booking_reference || booking.id).trim().slice(0, 80);
  const idempotencyKey = `refund:${booking.id}:${cleanRefundRef}`;

  const { error } = await supabaseAdmin
    .from("conversion_events")
    .upsert(
      {
        property_id: String(booking.property_id || "hotel-excella"),
        booking_id: booking.id,
        booking_reference: ref,
        event_name: "refund",
        channel,
        idempotency_key: idempotencyKey,
        status,
        value_inr: Number(Number(refundedAmountInr).toFixed(2)),
        currency: "INR",
        attribution: attr,
        payload,
        last_error: consentGranted ? null : "consent_not_granted",
      },
      { onConflict: "event_name,channel,idempotency_key", ignoreDuplicates: true },
    );
  if (error) throw error;

  if (consentGranted) {
    const { data: existing, error: selErr } = await supabaseAdmin
      .from("conversion_events")
      .select("id, status")
      .eq("event_name", "refund")
      .eq("channel", channel)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (selErr) throw selErr;
    if (existing?.status === "skipped") {
      const { error: updErr } = await supabaseAdmin
        .from("conversion_events")
        .update({
          status: "queued",
          attribution: attr,
          payload,
          last_error: null,
          next_retry_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .eq("status", "skipped");
      if (updErr) throw updErr;
      return { enqueued: true, status: "queued" };
    }
    if (existing?.status) {
      return { enqueued: true, status: existing.status as ConversionEventStatus };
    }
  }

  return { enqueued: true, status };
}

/**
 * Dispatches a single claimed `processing` conversion outbox row.
 *
 * Delivery semantics: **at-least-once** external delivery (bounded by a 15s HTTP
 * timeout, strictly shorter than the 120s claim lease). If an external POST
 * succeeds and the worker crashes before DB finalization, a subsequent reclaim
 * may re-send the event; GA4 deduplicates via `transaction_id = booking_reference`.
 */
export async function dispatchConversionEventRow(input: {
  supabaseAdmin: any;
  row: ConversionOutboxRow;
  fetchImpl?: typeof fetch;
  ga4MeasurementId?: string;
  ga4ApiSecret?: string;
  timeoutMs?: number;
  now?: Date;
}): Promise<{ status: ConversionEventStatus; error?: string }> {
  const { supabaseAdmin, row } = input;
  const now = input.now ?? new Date();
  const fetchFn = input.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1_000, Math.min(60_000, input.timeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS));

  if (row.status !== "processing") {
    return { status: "failed", error: "invalid_lease_state: row must be in processing state" };
  }
  const leaseToken = typeof row.lease_token === "string" ? row.lease_token.trim() : "";
  if (!leaseToken) {
    return { status: "failed", error: "missing_lease_token" };
  }
  const rawExpiry = typeof row.lease_expires_at === "string" ? row.lease_expires_at.trim() : "";
  const expMs = rawExpiry ? new Date(rawExpiry).getTime() : Number.NaN;
  if (!Number.isFinite(expMs)) {
    return { status: "failed", error: "invalid_lease_expiry" };
  }
  if (expMs <= now.getTime()) {
    return { status: "failed", error: "expired_lease_token" };
  }

  const updateFenced = async (patch: Record<string, any>): Promise<{ leaseLost: boolean }> => {
    const q = supabaseAdmin
      .from("conversion_events")
      .update({
        ...patch,
        lease_token: null,
        lease_expires_at: null,
        updated_at: now.toISOString(),
      })
      .eq("id", row.id)
      .eq("status", "processing")
      .eq("lease_token", leaseToken);
    if (typeof q?.select === "function") {
      const res = await q.select("id").maybeSingle();
      if (res?.error) throw res.error;
      return { leaseLost: !res?.data };
    }
    const res = await q;
    if (res?.error) throw res.error;
    return { leaseLost: false };
  };

  if (!SUPPORTED_CONVERSION_CHANNELS.has(row.channel)) {
    const errMsg = `unsupported_channel: ${row.channel} dispatcher not implemented`;
    const { leaseLost } = await updateFenced({
      status: "failed",
      attempts: row.max_attempts,
      last_error: errMsg,
    });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "failed", error: errMsg };
  }

  if (!hasAnalyticsConsent(row.attribution)) {
    const { leaseLost } = await updateFenced({ status: "skipped", last_error: "consent_not_granted" });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "skipped", error: "consent_not_granted" };
  }

  // Re-check live booking consent (fail-closed) in case consent was withdrawn after enqueueing
  // or the booking was deleted / lookup interface is unavailable.
  // Concurrency boundary: `withdrawAnalyticsConsentForBooking` updates `bookings.attribution`
  // and clears `lease_token` on `processing` rows, so an in-flight dispatch whose consent is
  // withdrawn after this read will be fenced out (`lease_lost`) during `updateFenced` rather than
  // being marked `sent`. However, lease fencing CANNOT retract an HTTP request already sent to GA4
  // in the micro-window between this read and `fetchFn(...)`. If a strict pre-transmission lock
  // is ever required, serialize withdrawal and dispatch per booking via a Postgres advisory lock
  // (`pg_advisory_xact_lock`) or `SELECT ... FOR UPDATE` on `bookings` around the dispatch boundary.
  const bookingsTable = typeof supabaseAdmin?.from === "function" ? supabaseAdmin.from("bookings") : null;
  if (!row.booking_id || typeof bookingsTable?.select !== "function") {
    const reason = !row.booking_id ? "consent_booking_missing" : "consent_lookup_unavailable";
    const { leaseLost } = await updateFenced({
      status: "skipped",
      last_error: reason,
    });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "skipped", error: reason };
  }

  const { data: liveBooking, error: liveBookingErr } = await bookingsTable
    .select("attribution")
    .eq("id", row.booking_id)
    .maybeSingle();

  if (liveBookingErr) {
    const nextRetry = computeNextRetryAt(row.attempts, now);
    const { leaseLost } = await updateFenced({
      status: "failed",
      last_error: "consent_lookup_failed",
      next_retry_at: nextRetry,
    });
    return leaseLost
      ? { status: "failed", error: "lease_lost" }
      : { status: "failed", error: "consent_lookup_failed" };
  }

  if (!liveBooking) {
    const { leaseLost } = await updateFenced({
      status: "skipped",
      last_error: "consent_booking_missing",
    });
    return leaseLost
      ? { status: "failed", error: "lease_lost" }
      : { status: "skipped", error: "consent_booking_missing" };
  }

  const liveAttr = sanitizeAttribution((liveBooking as any).attribution ?? null);
  if (!hasAnalyticsConsent(liveAttr)) {
    const reason =
      (liveBooking as any)?.attribution?.consent_analytics === false
        ? "consent_withdrawn"
        : "consent_not_granted";
    const { leaseLost } = await updateFenced({
      status: "skipped",
      last_error: reason,
      attribution: liveAttr,
    });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "skipped", error: reason };
  }

  const measurementId = input.ga4MeasurementId ?? process.env.GA4_MEASUREMENT_ID;
  const apiSecret = input.ga4ApiSecret ?? process.env.GA4_API_SECRET;
  if (!measurementId || !apiSecret) {
    const nextRetry = computeNextRetryAt(row.attempts, now);
    const { leaseLost } = await updateFenced({
      status: "failed",
      last_error: "GA4 credentials not configured",
      next_retry_at: nextRetry,
    });
    return leaseLost
      ? { status: "failed", error: "lease_lost" }
      : { status: "failed", error: "GA4 credentials not configured" };
  }

  const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(row.payload),
      signal: controller.signal,
    });

    if (res.ok) {
      const { leaseLost } = await updateFenced({
        status: "sent",
        sent_at: now.toISOString(),
        last_error: null,
      });
      return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "sent" };
    }

    const bodyText = (await res.text().catch(() => "")).slice(0, 300);
    const isPermanentClientError = res.status >= 400 && res.status < 500 && res.status !== 429;
    const isAmbiguousRefund5xx = row.event_name === "refund" && res.status >= 500;
    const errDetail = isAmbiguousRefund5xx
      ? `ambiguous_refund_delivery: HTTP ${res.status}: ${bodyText}`
      : `HTTP ${res.status}: ${bodyText}`;
    const { leaseLost } = await updateFenced({
      status: "failed",
      attempts: isPermanentClientError || isAmbiguousRefund5xx ? row.max_attempts : row.attempts,
      next_retry_at: computeNextRetryAt(row.attempts, now),
      last_error: errDetail,
    });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "failed", error: errDetail };
  } catch (err: any) {
    const rawMsg = String(err?.message ?? err).slice(0, 260);
    const isAmbiguousRefund = row.event_name === "refund";
    const errDetail = isAmbiguousRefund ? `ambiguous_refund_delivery: ${rawMsg}` : rawMsg;
    const { leaseLost } = await updateFenced({
      status: "failed",
      attempts: isAmbiguousRefund ? row.max_attempts : row.attempts,
      next_retry_at: computeNextRetryAt(row.attempts, now),
      last_error: errDetail,
    });
    return leaseLost ? { status: "failed", error: "lease_lost" } : { status: "failed", error: errDetail };
  } finally {
    clearTimeout(timer);
  }
}

export function logConversionOutboxEvent(
  level: "info" | "error",
  entry: {
    action: string;
    event_id?: string | null;
    booking_id?: string | null;
    booking_reference?: string | null;
    event_name?: ConversionEventName;
    channel?: ConversionChannel;
    attempt?: number;
    status?: string;
    error?: string | null;
  },
): void {
  const safe = {
    tag: "[conversion-outbox]",
    action: entry.action,
    event_id: entry.event_id ?? null,
    booking_id: entry.booking_id ?? null,
    booking_reference: entry.booking_reference ?? null,
    event_name: entry.event_name ?? null,
    channel: entry.channel ?? null,
    attempt: entry.attempt ?? null,
    status: entry.status ?? null,
    error: entry.error ? String(entry.error).slice(0, 240) : null,
  };
  if (level === "error") console.error(JSON.stringify(safe));
  else console.info(JSON.stringify(safe));
}

/**
 * Resolve booking attribution using explicit `leads.booking_id` linkage first,
 * then normalized E.164/digits phone variants within `ATTRIBUTION_WINDOW_DAYS`.
 * Never overwrites existing booking attribution fields.
 */
export async function resolveBookingAttributionWithLead(input: {
  supabaseAdmin: any;
  booking: ConversionBookingInput & { phone?: string | null; created_at?: string | null };
  now?: Date;
}): Promise<{ attribution: AttributionPayload | null; matchedLeadId: string | null }> {
  const { supabaseAdmin, booking } = input;
  const now = input.now ?? new Date();
  const windowDays = resolveAttributionWindowDays();

  const { data: linkedLead } = await supabaseAdmin
    .from("leads")
    .select("id, attribution, last_activity_at")
    .eq("booking_id", booking.id)
    .order("last_activity_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let matchedLead = linkedLead ?? null;
  if (!matchedLead) {
    const phoneVariants = phoneSearchVariants(booking.phone).filter(
      (v) => v.replace(/\D/g, "").length >= 7,
    );
    if (phoneVariants.length > 0) {
      const refTime = booking.created_at ? new Date(booking.created_at) : now;
      const windowStartIso = new Date(refTime.getTime() - windowDays * 86_400_000).toISOString();
      let phoneLeadQuery = supabaseAdmin
        .from("leads")
        .select("id, attribution, last_activity_at")
        .in("phone", phoneVariants)
        .in("status", ["Interested", "Abandoned", "Converted"])
        .gte("last_activity_at", windowStartIso);
      if (booking.property_id) {
        phoneLeadQuery = phoneLeadQuery.eq("property_id", booking.property_id);
      }
      const { data: phoneLead } = await phoneLeadQuery
        .order("last_activity_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      matchedLead = phoneLead ?? null;
    }
  }

  const merged = inheritBookingAttribution(
    booking.attribution ?? null,
    (matchedLead?.attribution as AttributionPayload | null) ?? null,
    windowDays,
    now,
  );
  return { attribution: merged, matchedLeadId: matchedLead?.id ?? null };
}

/**
 * Reconciliation scan: finds eligible non-OTA confirmed/paid/checked-in bookings
 * that are missing a `conversion_events` `purchase` row (e.g. if an earlier
 * best-effort enqueue failed) and safely enqueues them without duplicates.
 */
export async function reconcileMissingPurchaseConversions(input: {
  supabaseAdmin: any;
  propertyId?: string;
  sinceIso?: string;
  limit?: number;
  now?: Date;
}): Promise<{
  scanned: number;
  missing: number;
  enqueuedQueued: number;
  enqueuedSkipped: number;
  errors: number;
}> {
  const { supabaseAdmin } = input;
  const now = input.now ?? new Date();
  const limit = Math.max(1, Math.min(200, input.limit ?? 50));
  const sinceIso = input.sinceIso ?? new Date(now.getTime() - 14 * 86_400_000).toISOString();

  let q = supabaseAdmin
    .from("bookings")
    .select(
      "id, property_id, booking_reference, status, amount, advance_paid, lead_source, source_channel, deleted_at, phone, created_at, attribution",
    )
    .is("deleted_at", null)
    .gt("amount", 0)
    .or(
      "status.in.(Advance Paid,Full Paid,Checked-In,Checked-Out,Stay Completed),and(status.eq.Confirmed,advance_paid.gt.0)",
    )
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (input.propertyId) q = q.eq("property_id", input.propertyId);

  const { data: bookings, error: bErr } = await q;
  if (bErr) throw bErr;
  const rows = (bookings ?? []) as any[];
  const eligible = rows.filter((b) => shouldEmitPurchaseForBooking(b));
  if (eligible.length === 0) {
    return { scanned: rows.length, missing: 0, enqueuedQueued: 0, enqueuedSkipped: 0, errors: 0 };
  }

  const { data: existingEvents, error: eErr } = await supabaseAdmin
    .from("conversion_events")
    .select("booking_id")
    .eq("event_name", "purchase")
    .eq("channel", "ga4_mp")
    .in(
      "booking_id",
      eligible.map((b) => b.id),
    );
  if (eErr) throw eErr;
  const hasEvent = new Set(((existingEvents ?? []) as any[]).map((r) => r.booking_id));
  const missingRows = eligible.filter((b) => !hasEvent.has(b.id));

  let enqueuedQueued = 0;
  let enqueuedSkipped = 0;
  let errors = 0;
  for (const b of missingRows) {
    try {
      const { attribution } = await resolveBookingAttributionWithLead({ supabaseAdmin, booking: b, now });
      const res = await enqueueBookingPurchaseConversion({
        supabaseAdmin,
        booking: b,
        attribution,
        now,
      });
      if (res.status === "queued") enqueuedQueued += 1;
      else if (res.status === "skipped") enqueuedSkipped += 1;
    } catch (err: any) {
      errors += 1;
      logConversionOutboxEvent("error", {
        action: "reconcile_purchase_failed",
        booking_id: b.id,
        booking_reference: b.booking_reference,
        event_name: "purchase",
        channel: "ga4_mp",
        error: err?.message ?? String(err),
      });
    }
  }

  return {
    scanned: rows.length,
    missing: missingRows.length,
    enqueuedQueued,
    enqueuedSkipped,
    errors,
  };
}

/**
 * Enqueues any verified `booking_payments` refunds (`is_refund = true`, `amount > 0`)
 * for a booking whose `purchase` conversion has now reached `status = 'sent'`.
 * Safe to call repeatedly; `enqueueVerifiedBookingRefundConversion` is idempotent per payment ID.
 */
export async function reconcileVerifiedRefundsForBooking(input: {
  supabaseAdmin: any;
  bookingId: string;
  now?: Date;
}): Promise<{ found: number; enqueued: number; skipped: number }> {
  const { supabaseAdmin, bookingId } = input;
  const now = input.now ?? new Date();
  if (!bookingId) return { found: 0, enqueued: 0, skipped: 0 };

  const { data: refunds, error: rErr } = await supabaseAdmin
    .from("booking_payments")
    .select("id, amount")
    .eq("booking_id", bookingId)
    .eq("is_refund", true)
    .gt("amount", 0);
  if (rErr) throw rErr;

  const refundRows = (refunds ?? []) as Array<{ id: string; amount: number }>;
  if (refundRows.length === 0) return { found: 0, enqueued: 0, skipped: 0 };

  const { data: booking, error: bErr } = await supabaseAdmin
    .from("bookings")
    .select(
      "id, property_id, booking_reference, status, amount, advance_paid, lead_source, source_channel, deleted_at, phone, created_at, attribution",
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!booking) return { found: refundRows.length, enqueued: 0, skipped: refundRows.length };

  let enqueued = 0;
  let skipped = 0;
  for (const r of refundRows) {
    const res = await enqueueVerifiedBookingRefundConversion({
      supabaseAdmin,
      booking: booking as any,
      refundedAmountInr: Number(r.amount),
      refundReference: String(r.id),
      now,
    });
    if (res.status === "queued") enqueued += 1;
    else if (res.status === "skipped") skipped += 1;
  }
  return { found: refundRows.length, enqueued, skipped };
}

/**
 * Admin reconciliation scan for verified refunds on recent `sent` purchases.
 * Recovers refunds that were not enqueued due to a transient DB error right
 * after purchase dispatch, while never re-queuing `sent`, `processing`,
 * `failed`, or `manual_review` refund rows.
 */
export async function reconcileMissingRefundConversions(input: {
  supabaseAdmin: any;
  propertyId?: string;
  sinceIso?: string;
  limit?: number;
  now?: Date;
}): Promise<{
  scannedPurchases: number;
  refundsFound: number;
  enqueuedQueued: number;
  enqueuedSkipped: number;
  errors: number;
}> {
  const { supabaseAdmin } = input;
  const now = input.now ?? new Date();
  const limit = Math.max(1, Math.min(200, input.limit ?? 50));
  const sinceIso = input.sinceIso ?? new Date(now.getTime() - 14 * 86_400_000).toISOString();

  let q = supabaseAdmin
    .from("conversion_events")
    .select("booking_id")
    .eq("event_name", "purchase")
    .eq("channel", "ga4_mp")
    .eq("status", "sent")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (input.propertyId) q = q.eq("property_id", input.propertyId);

  const { data: sentPurchases, error: pErr } = await q;
  if (pErr) throw pErr;

  const bookingIds = Array.from(
    new Set(
      ((sentPurchases ?? []) as Array<{ booking_id?: string | null }>)
        .map((r) => r.booking_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  let refundsFound = 0;
  let enqueuedQueued = 0;
  let enqueuedSkipped = 0;
  let errors = 0;

  for (const bookingId of bookingIds) {
    try {
      const res = await reconcileVerifiedRefundsForBooking({
        supabaseAdmin,
        bookingId,
        now,
      });
      refundsFound += res.found;
      enqueuedQueued += res.enqueued;
      enqueuedSkipped += res.skipped;
    } catch (err: any) {
      errors += 1;
      logConversionOutboxEvent("error", {
        action: "reconcile_refund_failed",
        booking_id: bookingId,
        event_name: "refund",
        channel: "ga4_mp",
        error: err?.message ?? String(err),
      });
    }
  }

  return {
    scannedPurchases: bookingIds.length,
    refundsFound,
    enqueuedQueued,
    enqueuedSkipped,
    errors,
  };
}

/**
 * Persists guest analytics consent withdrawal on the booking and marks any
 * unsent outbox rows (`queued`, `failed`, `processing`) for that booking as `skipped`.
 *
 * Concurrency boundary: clearing `lease_token` on `processing` rows prevents an
 * in-flight `dispatchConversionEventRow` from finalizing as `sent` (`lease_lost`),
 * but does not retract an external HTTP request already transmitted before withdrawal.
 * For strict mutual exclusion, wrap both withdrawal and dispatch in a per-booking
 * `pg_advisory_lock` / `FOR UPDATE` row lock.
 */
export async function withdrawAnalyticsConsentForBooking(input: {
  supabaseAdmin: any;
  bookingId: string;
  now?: Date;
}): Promise<{ ok: boolean; bookingId: string; skippedEvents: number }> {
  const { supabaseAdmin, bookingId } = input;
  const nowIso = (input.now ?? new Date()).toISOString();

  const { data: booking, error: bErr } = await supabaseAdmin
    .from("bookings")
    .select("id, phone, attribution")
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!booking) return { ok: false, bookingId, skippedEvents: 0 };

  const prevAttr = (booking.attribution && typeof booking.attribution === "object") ? booking.attribution : {};
  const nextAttr = {
    ...prevAttr,
    consent_analytics: false,
    consent_withdrawn_at: nowIso,
  };

  const { error: updBookingErr } = await supabaseAdmin
    .from("bookings")
    .update({ attribution: nextAttr } as any)
    .eq("id", bookingId);
  if (updBookingErr) throw updBookingErr;

  const { data: skippedRows, error: skipErr } = await supabaseAdmin
    .from("conversion_events")
    .update({
      status: "skipped",
      last_error: "consent_withdrawn",
      attribution: nextAttr,
      lease_token: null,
      lease_expires_at: null,
      updated_at: nowIso,
    })
    .eq("booking_id", bookingId)
    .in("status", ["queued", "failed", "processing"])
    .select("id");
  if (skipErr) throw skipErr;

  return {
    ok: true,
    bookingId,
    skippedEvents: Array.isArray(skippedRows) ? skippedRows.length : 0,
  };
}
