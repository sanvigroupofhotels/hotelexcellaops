import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  appendAttributionToUrl,
  inheritBookingAttribution,
  isAttributionExpired,
  mergeAttribution,
  parseAttributionFromSearch,
  resolveAttributionWindowDays,
} from "@/lib/attribution";
import {
  buildNonPiiGa4PurchasePayload,
  buildNonPiiGa4RefundPayload,
  computeNextRetryAt,
  dispatchConversionEventRow,
  enqueueBookingPurchaseConversion,
  enqueueVerifiedBookingRefundConversion,
  shouldEmitPurchaseForBooking,
  type ConversionOutboxRow,
} from "@/lib/conversion-dispatcher.server";

describe("Attribution precedence & configurable window", () => {
  it("parses paid click IDs & UTMs and preserves unexpired attribution on direct return", () => {
    const day1 = new Date("2026-12-01T10:00:00Z");
    const first = parseAttributionFromSearch("?utm_source=google&utm_medium=cpc&gclid=gcl_123", {
      consentAnalytics: true,
      now: day1,
    });
    expect(first?.gclid).toBe("gcl_123");
    expect(first?.consent_analytics).toBe(true);

    const day5 = new Date("2026-12-05T10:00:00Z");
    const directReturn = mergeAttribution(first, null, 30, day5);
    expect(directReturn?.gclid).toBe("gcl_123");
    expect(directReturn?.utm_source).toBe("google");

    const day6 = new Date("2026-12-06T10:00:00Z");
    const secondPaid = parseAttributionFromSearch("?utm_source=meta&fbclid=fb_999", {
      consentAnalytics: true,
      now: day6,
    });
    const overwritten = mergeAttribution(directReturn, secondPaid, 30, day6);
    expect(overwritten?.fbclid).toBe("fb_999");
    expect(overwritten?.gclid).toBeNull();
  });

  it("expires attribution after configurable window and inherits lead attribution onto booking", () => {
    expect(resolveAttributionWindowDays("45")).toBe(45);
    expect(resolveAttributionWindowDays(undefined)).toBe(30);

    const old = { utm_source: "google", gclid: "old_gcl", captured_at: "2026-11-01T00:00:00Z", consent_analytics: true };
    const now = new Date("2026-12-23T00:00:00Z");
    expect(isAttributionExpired(old, 30, now)).toBe(true);
    expect(mergeAttribution(old, null, 30, now)).toBeNull();

    const freshLead = { utm_source: "google", gclid: "lead_gcl", captured_at: "2026-12-22T00:00:00Z", consent_analytics: true };
    const inherited = inheritBookingAttribution(null, freshLead, 30, now);
    expect(inherited?.gclid).toBe("lead_gcl");

    const appended = appendAttributionToUrl("https://book.hotelexcella.in/booknow", inherited);
    expect(appended).toContain("gclid=lead_gcl");
    expect(appended).toContain("utm_source=google");
  });
});

describe("Conversion outbox rules, PII guard, consent, and verified refunds", () => {
  it("gates purchase on enforceable revenue commitment and excludes OTAs / unpaid holds", () => {
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Pending", amount: 3000, advance_paid: 0 })).toBe(false);
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Confirmed", amount: 3000, advance_paid: 0 })).toBe(false);
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Advance Paid", amount: 3000, advance_paid: 1000, lead_source: "FabHotels" })).toBe(false);
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Cancelled", amount: 3000, advance_paid: 1000 })).toBe(false);
    // Partial advance -> eligible, and value is full booking.amount
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Advance Paid", amount: 3500, advance_paid: 1000 })).toBe(true);
    // Pay-at-hotel Checked-In -> eligible
    expect(shouldEmitPurchaseForBooking({ id: "b1", status: "Checked-In", amount: 3500, advance_paid: 0 })).toBe(true);
  });

  it("uses full booking.amount for partial payments and excludes all guest PII from GA4 payload", () => {
    const payload = buildNonPiiGa4PurchasePayload({
      booking: {
        id: "bk-1",
        booking_reference: "HEXB-777",
        amount: 6400,
        advance_paid: 2000,
        source_channel: "BookingEngine",
      },
      attribution: {
        utm_source: "google",
        gclid: "gcl_abc",
        ga_client_id: "123.456",
        consent_analytics: true,
      },
    });
    const raw = JSON.stringify(payload);
    expect(payload.events[0].params.value).toBe(6400);
    expect(payload.events[0].params.transaction_id).toBe("HEXB-777");
    expect(payload.events[0].params.currency).toBe("INR");
    expect(raw).not.toContain("guest_name");
    expect(raw).not.toContain("phone");
    expect(raw).not.toContain("email");
  });

  it("requires explicit consent_analytics === true and safely promotes skipped -> queued when consent is later granted", async () => {
    const upsertSpy = vi.fn(async () => ({ error: null }));
    const updateEqCalls: Array<[string, any]> = [];
    let existingRow: any = null;
    const supabaseAdmin = {
      from: vi.fn(() => ({
        upsert: upsertSpy,
        select: vi.fn(() => {
          const chain: any = {
            eq: vi.fn(() => chain),
            maybeSingle: vi.fn(async () => ({ data: existingRow, error: null })),
          };
          return chain;
        }),
        update: vi.fn(() => {
          const chain: any = {
            eq: vi.fn((k: string, v: any) => {
              updateEqCalls.push([k, v]);
              return chain;
            }),
          };
          return chain;
        }),
      })),
    };

    const unknownConsent = await enqueueBookingPurchaseConversion({
      supabaseAdmin,
      booking: { id: "bk-2", booking_reference: "HEXB-2", status: "Full Paid", amount: 4000, advance_paid: 4000 },
      attribution: { utm_source: "google", consent_analytics: null },
    });
    expect(unknownConsent).toEqual({ enqueued: true, status: "skipped" });

    existingRow = { id: "ev-bk-3", status: "queued" };
    const grantedConsent = await enqueueBookingPurchaseConversion({
      supabaseAdmin,
      booking: { id: "bk-3", booking_reference: "HEXB-3", status: "Full Paid", amount: 4000, advance_paid: 4000 },
      attribution: { utm_source: "google", consent_analytics: true },
    });
    expect(grantedConsent).toEqual({ enqueued: true, status: "queued" });
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-3",
        event_name: "purchase",
        idempotency_key: "purchase:bk-3",
        status: "queued",
        value_inr: 4000,
      }),
      { onConflict: "event_name,channel,idempotency_key", ignoreDuplicates: true },
    );

    // Later consent granted for previously skipped row -> atomically promoted to queued
    existingRow = { id: "ev-bk-2", status: "skipped" };
    const promoted = await enqueueBookingPurchaseConversion({
      supabaseAdmin,
      booking: { id: "bk-2", booking_reference: "HEXB-2", status: "Full Paid", amount: 4000, advance_paid: 4000 },
      attribution: { utm_source: "google", consent_analytics: true },
    });
    expect(promoted).toEqual({ enqueued: true, status: "queued" });
    expect(updateEqCalls).toContainEqual(["id", "ev-bk-2"]);
    expect(updateEqCalls).toContainEqual(["status", "skipped"]);

    // Already-sent row is NEVER re-queued even when consent is re-submitted
    updateEqCalls.length = 0;
    existingRow = { id: "ev-bk-sent", status: "sent" };
    const alreadySent = await enqueueBookingPurchaseConversion({
      supabaseAdmin,
      booking: { id: "bk-sent", booking_reference: "HEXB-SENT", status: "Full Paid", amount: 4000, advance_paid: 4000 },
      attribution: { utm_source: "google", consent_analytics: true },
    });
    expect(alreadySent).toEqual({ enqueued: true, status: "sent" });
    expect(updateEqCalls).toHaveLength(0);
  });

  it("supports multiple independently verified partial refunds per booking with idempotency_key", async () => {
    const upsertSpy = vi.fn(async () => ({ error: null }));
    const makeDb = (priorPurchase: any, existingRefund: any = null) => ({
      from: vi.fn(() => ({
        select: vi.fn((cols: string) => {
          const chain: any = {
            eq: vi.fn(() => chain),
            maybeSingle: vi.fn(async () => ({
              data: cols.includes("attribution") ? priorPurchase : existingRefund,
              error: null,
            })),
          };
          return chain;
        }),
        upsert: upsertSpy,
      })),
    });

    // Cancellation with 0 refunded -> no refund event
    const zeroRefund = await enqueueVerifiedBookingRefundConversion({
      supabaseAdmin: makeDb({ id: "ev-1", status: "sent", attribution: { consent_analytics: true } }),
      booking: { id: "bk-4", booking_reference: "HEXB-4", amount: 5000 },
      refundedAmountInr: 0,
      refundReference: "rfnd_0",
    });
    expect(zeroRefund.enqueued).toBe(false);

    // First verified partial refund (₹1,000, rfnd_1)
    const refund1 = await enqueueVerifiedBookingRefundConversion({
      supabaseAdmin: makeDb({ id: "ev-1", status: "sent", attribution: { consent_analytics: true } }, { id: "ev-r1", status: "queued" }),
      booking: { id: "bk-4", booking_reference: "HEXB-4", amount: 5000 },
      refundedAmountInr: 1000,
      refundReference: "rfnd_1",
    });
    expect(refund1).toEqual({ enqueued: true, status: "queued" });

    // Second verified partial refund (₹500, rfnd_2) on the SAME booking
    const refund2 = await enqueueVerifiedBookingRefundConversion({
      supabaseAdmin: makeDb({ id: "ev-1", status: "sent", attribution: { consent_analytics: true } }, { id: "ev-r2", status: "queued" }),
      booking: { id: "bk-4", booking_reference: "HEXB-4", amount: 5000 },
      refundedAmountInr: 500,
      refundReference: "rfnd_2",
    });
    expect(refund2).toEqual({ enqueued: true, status: "queued" });

    expect(upsertSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ event_name: "refund", value_inr: 1000, idempotency_key: "refund:bk-4:rfnd_1" }),
      { onConflict: "event_name,channel,idempotency_key", ignoreDuplicates: true },
    );
    expect(upsertSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ event_name: "refund", value_inr: 500, idempotency_key: "refund:bk-4:rfnd_2" }),
      { onConflict: "event_name,channel,idempotency_key", ignoreDuplicates: true },
    );
  });

  it("dispatches to GA4 MP on 2xx and schedules exponential backoff on 5xx", async () => {
    const updates: any[] = [];
    const supabaseAdmin = {
      from: vi.fn((table?: string) => {
        if (table === "bookings") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn(async () => ({
                  data: { attribution: { consent_analytics: true } },
                  error: null,
                })),
              })),
            })),
          };
        }
        return {
          update: vi.fn((patch: any) => {
            updates.push(patch);
            const chain: any = {
              eq: vi.fn(() => chain),
              select: vi.fn(() => chain),
              maybeSingle: vi.fn(async () => ({ data: { id: "ev-9" }, error: null })),
            };
            return chain;
          }),
        };
      }),
    };
    const row: ConversionOutboxRow = {
      id: "ev-9",
      property_id: "hotel-excella",
      booking_id: "bk-9",
      booking_reference: "HEXB-9",
      event_name: "purchase",
      channel: "ga4_mp",
      status: "processing",
      value_inr: 3500,
      currency: "INR",
      attribution: { consent_analytics: true },
      payload: buildNonPiiGa4RefundPayload({
        booking: { id: "bk-9", booking_reference: "HEXB-9" },
        refundedAmountInr: 3500,
        attribution: { consent_analytics: true },
      }),
      attempts: 1,
      max_attempts: 5,
      next_retry_at: "2026-12-23T00:00:00Z",
      lease_token: "lease-ev-9",
      lease_expires_at: "2026-12-23T00:05:00Z",
      last_error: null,
      sent_at: null,
    };

    const okRes = await dispatchConversionEventRow({
      supabaseAdmin,
      row,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      fetchImpl: vi.fn(async () => new Response(null, { status: 204 })) as any,
      now: new Date("2026-12-23T00:00:00Z"),
    });
    expect(okRes.status).toBe("sent");

    const errRes = await dispatchConversionEventRow({
      supabaseAdmin,
      row,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      fetchImpl: vi.fn(async () => new Response("rate", { status: 503 })) as any,
      now: new Date("2026-12-23T00:00:00Z"),
    });
    expect(errRes.status).toBe("failed");
    expect(updates.at(-1).next_retry_at).toBe(computeNextRetryAt(1, new Date("2026-12-23T00:00:00Z")));
  });

  it("enforces service-role-only security, processing lease recovery, and meta_capi rejection", async () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261223110000_conversion_attribution_and_outbox.sql"),
      "utf8",
    );
    expect(sql).toContain("ALTER TABLE public.conversion_events ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON public.conversion_events FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT ALL ON public.conversion_events TO service_role");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.claim_due_conversion_events(integer, integer) FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.claim_due_conversion_events(integer, integer) TO service_role");
    expect(sql).toContain("status = 'processing'");
    expect(sql).toContain("lease_token = gen_random_uuid()");
    expect(sql).toContain("lease_expires_at IS NOT NULL");
    expect(sql).toContain("lease_expires_at <= now()");
    expect(sql).toContain("purchase_delivery_exhausted: lease_expired_after_max_attempts");
    expect(sql).toContain("AND attempts >= max_attempts");

    // Enqueue rejects unsupported meta_capi channel
    await expect(
      enqueueBookingPurchaseConversion({
        supabaseAdmin: { from: vi.fn() },
        booking: { id: "bk-m1", booking_reference: "HEXB-M1", status: "Full Paid", amount: 3000, advance_paid: 3000 },
        attribution: { consent_analytics: true },
        channel: "meta_capi",
      }),
    ).rejects.toThrow(/Unsupported conversion channel "meta_capi"/i);

    // Dispatcher never sends meta_capi rows to GA4 MP and fences update by lease_token
    const eqCalls: Array<[string, any]> = [];
    const fetchSpy = vi.fn();
    const supabaseAdmin = {
      from: vi.fn(() => ({
        update: vi.fn(() => {
          const chain: any = {
            eq: vi.fn((k: string, v: any) => {
              eqCalls.push([k, v]);
              return chain;
            }),
            select: vi.fn(() => chain),
            maybeSingle: vi.fn(async () => ({ data: { id: "ev-meta" }, error: null })),
          };
          return chain;
        }),
      })),
    };
    const metaRes = await dispatchConversionEventRow({
      supabaseAdmin,
      row: {
        id: "ev-meta",
        property_id: "hotel-excella",
        booking_id: "bk-m1",
        booking_reference: "HEXB-M1",
        event_name: "purchase",
        channel: "meta_capi",
        status: "processing",
        value_inr: 3000,
        currency: "INR",
        attribution: { consent_analytics: true },
        payload: {},
        attempts: 1,
        max_attempts: 5,
        next_retry_at: "2026-12-23T00:00:00Z",
        lease_token: "lease-uuid-1",
        lease_expires_at: "2026-12-23T00:02:00Z",
        last_error: null,
        sent_at: null,
      },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:00:00Z"),
    });
    expect(metaRes.status).toBe("failed");
    expect(metaRes.error).toContain("unsupported_channel: meta_capi");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(eqCalls).toContainEqual(["id", "ev-meta"]);
    expect(eqCalls).toContainEqual(["status", "processing"]);
    expect(eqCalls).toContainEqual(["lease_token", "lease-uuid-1"]);
  });

  it("refuses dispatch for missing, non-processing, expired, and stale lease tokens", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    const updateSpy = vi.fn();
    const noDb = { from: vi.fn(() => ({ update: updateSpy })) };

    const baseRow: ConversionOutboxRow = {
      id: "ev-lease",
      property_id: "hotel-excella",
      booking_id: "bk-l1",
      booking_reference: "HEXB-L1",
      event_name: "purchase",
      channel: "ga4_mp",
      status: "processing",
      value_inr: 4000,
      currency: "INR",
      attribution: { consent_analytics: true },
      payload: { client_id: "123", events: [] },
      attempts: 1,
      max_attempts: 5,
      next_retry_at: "2026-12-23T00:00:00Z",
      lease_token: "lease-active",
      lease_expires_at: "2026-12-23T00:05:00Z",
      last_error: null,
      sent_at: null,
    };

    // 1. Missing lease_token
    const missing = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, lease_token: null },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:00:00Z"),
    });
    expect(missing).toEqual({ status: "failed", error: "missing_lease_token" });

    // 2. Non-processing status
    const wrongStatus = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, status: "queued" },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:00:00Z"),
    });
    expect(wrongStatus.error).toContain("invalid_lease_state");

    // 3. Missing, empty, or malformed lease_expires_at
    const missingExpiry = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, lease_expires_at: null },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(missingExpiry).toEqual({ status: "failed", error: "invalid_lease_expiry" });

    const emptyExpiry = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, lease_expires_at: "   " },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(emptyExpiry).toEqual({ status: "failed", error: "invalid_lease_expiry" });

    const malformedExpiry = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, lease_expires_at: "not-a-valid-date" },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(malformedExpiry).toEqual({ status: "failed", error: "invalid_lease_expiry" });

    // 4. Expired lease_expires_at
    const expired = await dispatchConversionEventRow({
      supabaseAdmin: noDb,
      row: { ...baseRow, lease_expires_at: "2026-12-23T00:00:00Z" },
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(expired).toEqual({ status: "failed", error: "expired_lease_token" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();

    // 4. Stale lease_token (DB fenced update matches 0 rows because another worker reclaimed)
    const staleEq: Array<[string, any]> = [];
    const staleDb = {
      from: vi.fn(() => ({
        update: vi.fn(() => {
          const chain: any = {
            eq: vi.fn((k: string, v: any) => {
              staleEq.push([k, v]);
              return chain;
            }),
            select: vi.fn(() => chain),
            maybeSingle: vi.fn(async () => ({ data: null, error: null })),
          };
          return chain;
        }),
      })),
    };
    const staleRes = await dispatchConversionEventRow({
      supabaseAdmin: staleDb,
      row: baseRow,
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(staleRes).toEqual({ status: "failed", error: "lease_lost" });
    expect(staleEq).toContainEqual(["status", "processing"]);
    expect(staleEq).toContainEqual(["lease_token", "lease-active"]);
  });

  it("prevents duplicate GA4 refund deliveries on worker crash or ambiguous timeout", async () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261223110000_conversion_attribution_and_outbox.sql"),
      "utf8",
    );
    // SQL claim RPC must halt expired processing refund rows instead of auto-reclaiming them for re-POST
    expect(sql).toContain("ambiguous_refund_delivery: lease_expired_before_finalization");
    expect(sql).toContain("AND event_name = 'refund'");
    expect(sql).toContain("AND event_name = 'purchase'");
    expect(sql).toContain("REFERENCES public.bookings(id) ON DELETE SET NULL");
    expect(sql).not.toContain("ON DELETE CASCADE");

    // Verify Drizzle migration 0087 and journal parity
    const drizzleSql = fs.readFileSync(
      path.join(process.cwd(), "drizzle/migrations/0087_conversion_attribution_and_outbox.sql"),
      "utf8",
    );
    expect(drizzleSql).toContain("REFERENCES public.bookings(id) ON DELETE SET NULL");
    const journal = fs.readFileSync(
      path.join(process.cwd(), "drizzle/migrations/meta/_journal.json"),
      "utf8",
    );
    expect(journal).toContain("0087_conversion_attribution_and_outbox");

    // Simulate GA4 accepting a refund POST, followed by worker crash before DB finalization:
    // After lease expiry, the worker must NOT re-POST the same refund to GA4.
    const ga4Calls: string[] = [];
    const crashDb = {
      from: vi.fn((table?: string) => {
        if (table === "bookings") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn(async () => ({
                  data: { attribution: { consent_analytics: true } },
                  error: null,
                })),
              })),
            })),
          };
        }
        return {
          update: vi.fn(() => {
            const chain: any = {
              eq: vi.fn(() => chain),
              select: vi.fn(() => chain),
              maybeSingle: vi.fn(async () => {
                throw new Error("worker crashed before DB finalization");
              }),
            };
            return chain;
          }),
        };
      }),
    };
    const refundRow: ConversionOutboxRow = {
      id: "ev-rfnd-crash",
      property_id: "hotel-excella",
      booking_id: "bk-rfnd",
      booking_reference: "HEXB-RFND",
      event_name: "refund",
      channel: "ga4_mp",
      idempotency_key: "refund:bk-rfnd:rfnd_1",
      status: "processing",
      value_inr: 1500,
      currency: "INR",
      attribution: { consent_analytics: true },
      payload: buildNonPiiGa4RefundPayload({
        booking: { id: "bk-rfnd", booking_reference: "HEXB-RFND" },
        refundedAmountInr: 1500,
        attribution: { consent_analytics: true },
      }),
      attempts: 1,
      max_attempts: 5,
      next_retry_at: "2026-12-23T00:00:00Z",
      lease_token: "lease-rfnd-1",
      lease_expires_at: "2026-12-23T00:02:00Z",
      last_error: null,
      sent_at: null,
    };

    // 1. First worker POSTs to GA4 (204 accepted), then crashes before DB finalization
    await expect(
      dispatchConversionEventRow({
        supabaseAdmin: crashDb,
        row: refundRow,
        ga4MeasurementId: "G-TEST",
        ga4ApiSecret: "sec",
        fetchImpl: vi.fn(async (url: string) => {
          ga4Calls.push(url);
          return new Response(null, { status: 204 });
        }) as any,
        now: new Date("2026-12-23T00:01:00Z"),
      }),
    ).rejects.toThrow("worker crashed before DB finalization");
    expect(ga4Calls).toHaveLength(1);

    // 2. After lease expires at 00:03:00Z, even if a stale worker tries to dispatch, expired lease is rejected (GA4 still called only once!)
    const afterExpiry = await dispatchConversionEventRow({
      supabaseAdmin: crashDb,
      row: refundRow,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      fetchImpl: vi.fn(async (url: string) => {
        ga4Calls.push(url);
        return new Response(null, { status: 204 });
      }) as any,
      now: new Date("2026-12-23T00:03:00Z"),
    });
    expect(afterExpiry).toEqual({ status: "failed", error: "expired_lease_token" });
    expect(ga4Calls).toHaveLength(1);

    // 3. Network timeout / abort during refund POST halts automatic retries (attempts = max_attempts)
    const timeoutUpdates: any[] = [];
    const timeoutDb = {
      from: vi.fn((table?: string) => {
        if (table === "bookings") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn(async () => ({
                  data: { attribution: { consent_analytics: true } },
                  error: null,
                })),
              })),
            })),
          };
        }
        return {
          update: vi.fn((patch: any) => {
            timeoutUpdates.push(patch);
            const chain: any = {
              eq: vi.fn(() => chain),
              select: vi.fn(() => chain),
              maybeSingle: vi.fn(async () => ({ data: { id: "ev-rfnd-crash" }, error: null })),
            };
            return chain;
          }),
        };
      }),
    };
    const timeoutRes = await dispatchConversionEventRow({
      supabaseAdmin: timeoutDb,
      row: refundRow,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "sec",
      fetchImpl: vi.fn(async () => {
        throw new Error("The operation was aborted due to timeout");
      }) as any,
      now: new Date("2026-12-23T00:01:00Z"),
    });
    expect(timeoutRes.status).toBe("failed");
    expect(timeoutRes.error).toContain("ambiguous_refund_delivery:");
    expect(timeoutUpdates[0]).toMatchObject({
      status: "failed",
      attempts: 5,
    });
    expect(timeoutUpdates[0].last_error).toContain("ambiguous_refund_delivery:");
  });
});
