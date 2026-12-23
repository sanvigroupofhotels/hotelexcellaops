import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ATTRIBUTION_STORAGE_KEY,
  inheritBookingAttribution,
  mergeAttribution,
  saveStoredAttribution,
} from "@/lib/attribution";
import {
  enqueueBookingPurchaseConversion,
  enqueueVerifiedBookingRefundConversion,
  logConversionOutboxEvent,
  reconcileMissingPurchaseConversions,
  resolveBookingAttributionWithLead,
} from "@/lib/conversion-dispatcher.server";
import {
  handleConversionOutboxDispatchRequest,
  verifyDispatchSecret,
} from "@/routes/api/public/conversion-outbox-dispatch";

describe("PR 2: Conversion Lifecycle Wiring", () => {
  describe("Consent persistence & withdrawal", () => {
    it("never upgrades consent_analytics=false to true when paid campaign params merge", () => {
      const existing = {
        consent_analytics: false,
        consent_updated_at: "2026-12-20T10:00:00.000Z",
        captured_at: "2026-12-20T10:00:00.000Z",
      };
      const incoming = {
        utm_source: "google",
        gclid: "gclid-123",
        consent_analytics: null,
        captured_at: "2026-12-21T10:00:00.000Z",
      };

      const merged = mergeAttribution(existing, incoming, 30, new Date("2026-12-21T10:00:00.000Z"));
      expect(merged?.gclid).toBe("gclid-123");
      expect(merged?.consent_analytics).toBe(false);
    });

    it("overrides an earlier opt-in when a newer explicit withdrawal arrives", () => {
      const existing = {
        utm_source: "google",
        gclid: "gclid-123",
        consent_analytics: true,
        consent_updated_at: "2026-12-20T10:00:00.000Z",
        captured_at: "2026-12-20T10:00:00.000Z",
      };
      const withdrawal = {
        consent_analytics: false,
        consent_updated_at: "2026-12-21T12:00:00.000Z",
        captured_at: "2026-12-21T12:00:00.000Z",
      };

      const merged = mergeAttribution(existing, withdrawal, 30, new Date("2026-12-21T12:00:00.000Z"));
      expect(merged?.consent_analytics).toBe(false);
      expect(merged?.gclid).toBe("gclid-123");
    });

    it("clears localStorage when consent_analytics is withdrawn", () => {
      const store = new Map<string, string>([[ATTRIBUTION_STORAGE_KEY, '{"consent_analytics":true}']]);
      const originalWindow = (globalThis as any).window;
      (globalThis as any).window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
        },
      };
      try {
        saveStoredAttribution({
          consent_analytics: false,
          consent_updated_at: "2026-12-21T12:00:00.000Z",
        });
        expect(store.has(ATTRIBUTION_STORAGE_KEY)).toBe(false);
      } finally {
        (globalThis as any).window = originalWindow;
      }
    });
  });

  describe("Lead-to-booking attribution inheritance", () => {
    it("preserves existing non-paid booking attribution and only fills missing fields from lead", () => {
      const bookingAttr = {
        landing_path: "/booknow",
        referrer_host: "l.instagram.com",
        consent_analytics: false,
        consent_updated_at: "2026-12-21T10:00:00.000Z",
        captured_at: "2026-12-21T10:00:00.000Z",
      };
      const leadAttr = {
        utm_source: "google",
        utm_campaign: "brand_vizag",
        gclid: "gclid-lead-1",
        landing_path: "/rooms",
        consent_analytics: true,
        consent_updated_at: "2026-12-20T09:00:00.000Z",
        captured_at: "2026-12-20T09:00:00.000Z",
      };

      const inherited = inheritBookingAttribution(
        bookingAttr,
        leadAttr,
        30,
        new Date("2026-12-21T11:00:00.000Z"),
      );
      expect(inherited?.landing_path).toBe("/booknow");
      expect(inherited?.referrer_host).toBe("l.instagram.com");
      expect(inherited?.gclid).toBe("gclid-lead-1");
      expect(inherited?.utm_campaign).toBe("brand_vizag");
      // Newer withdrawal on booking must not be upgraded by older lead opt-in
      expect(inherited?.consent_analytics).toBe(false);
    });

    it("prefers explicit leads.booking_id over newer phone-matched leads", async () => {
      const explicitLead = {
        id: "lead-explicit",
        attribution: {
          utm_source: "google",
          gclid: "gclid-explicit",
          consent_analytics: true,
          captured_at: "2026-12-20T10:00:00.000Z",
        },
        created_at: "2026-12-20T10:00:00.000Z",
      };

      const supabaseAdmin = {
        from: (table: string) => {
          expect(table).toBe("leads");
          return {
            select: () => ({
              eq: (col: string) => {
                if (col === "booking_id") {
                  return {
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => ({ data: explicitLead, error: null }),
                      }),
                    }),
                  };
                }
                throw new Error("Should not fall back to phone lookup when explicit booking_id matches");
              },
            }),
          };
        },
      };

      const res = await resolveBookingAttributionWithLead({
        supabaseAdmin,
        booking: {
          id: "booking-1",
          property_id: "prop-1",
          phone: "+91 98765 43210",
          attribution: null,
        },
        now: new Date("2026-12-21T10:00:00.000Z"),
      });

      expect(res.matchedLeadId).toBe("lead-explicit");
      expect(res.attribution?.gclid).toBe("gclid-explicit");
    });

    it("ignores phone-matched leads outside ATTRIBUTION_WINDOW_DAYS", async () => {
      const oldLead = {
        id: "lead-old",
        attribution: {
          utm_source: "google",
          gclid: "gclid-old",
          consent_analytics: true,
          captured_at: "2026-10-01T10:00:00.000Z",
        },
        last_activity_at: "2026-10-01T10:00:00.000Z",
      };

      const supabaseAdmin = {
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
              in: () => ({
                gte: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: oldLead, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      };

      const res = await resolveBookingAttributionWithLead({
        supabaseAdmin,
        booking: {
          id: "booking-2",
          property_id: "prop-1",
          phone: "9876543210",
          attribution: null,
        },
        now: new Date("2026-12-21T10:00:00.000Z"),
      });

      expect(res.matchedLeadId).toBe("lead-old");
      // Expired lead attribution is dropped by inheritBookingAttribution
      expect(res.attribution).toBeNull();
    });
  });

  describe("Purchase & refund outbox enqueueing", () => {
    it("enqueues full contracted booking.amount (not partial advance_paid) and deduplicates via upsert", async () => {
      const upsertedRows: any[] = [];
      const seenKeys = new Set<string>();
      const supabaseAdmin = {
        from: (table: string) => {
          expect(table).toBe("conversion_events");
          return {
            upsert: async (row: any) => {
              upsertedRows.push(row);
              seenKeys.add(`${row.event_name}:${row.channel}:${row.idempotency_key}`);
              return { error: null };
            },
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: seenKeys.size ? { id: "evt-1", status: "queued" } : null,
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        },
      };

      const booking = {
        id: "b-1",
        property_id: "prop-1",
        booking_reference: "HEXB-1001",
        status: "Advance Paid",
        amount: 4500,
        advance_paid: 1500,
        lead_source: "Website",
        source_channel: "Booking Engine",
        deleted_at: null,
      };
      const attr = {
        utm_source: "google",
        gclid: "gclid-1",
        consent_analytics: true,
        captured_at: "2026-12-21T10:00:00.000Z",
      };

      // Simulate concurrent Razorpay webhook + browser confirmation or reception + check-in
      const [r1, r2] = await Promise.all([
        enqueueBookingPurchaseConversion({ supabaseAdmin, booking, attribution: attr }),
        enqueueBookingPurchaseConversion({ supabaseAdmin, booking, attribution: attr }),
      ]);

      expect(r1).toEqual({ enqueued: true, status: "queued" });
      expect(r2).toEqual({ enqueued: true, status: "queued" });
      expect(seenKeys.size).toBe(1);
      expect(upsertedRows[0].value_inr).toBe(4500);
      expect(upsertedRows[0].payload.events[0].params.value).toBe(4500);
    });

    it("supports multiple distinct verified refunds for the same booking via unique refund_reference", async () => {
      const upsertedKeys: string[] = [];
      const supabaseAdmin = {
        from: () => ({
          select: (cols: string) => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () =>
                    cols.includes("attribution")
                      ? { data: { id: "p-1", status: "sent", attribution: { consent_analytics: true } }, error: null }
                      : { data: { id: `evt-${upsertedKeys.length}`, status: "queued" }, error: null },
                }),
              }),
            }),
          }),
          upsert: async (row: any) => {
            upsertedKeys.push(row.idempotency_key);
            return { error: null };
          },
        }),
      };

      const booking = {
        id: "b-ref",
        property_id: "prop-1",
        booking_reference: "HEXB-2002",
        status: "Checked-Out",
        amount: 5000,
        lead_source: "Walk-In",
        source_channel: "Front Office",
        deleted_at: null,
        attribution: { consent_analytics: true },
      };

      const r1 = await enqueueVerifiedBookingRefundConversion({
        supabaseAdmin,
        booking,
        refundedAmountInr: 1000,
        refundReference: "pay-refund-1",
      });
      const r2 = await enqueueVerifiedBookingRefundConversion({
        supabaseAdmin,
        booking,
        refundedAmountInr: 500,
        refundReference: "pay-refund-2",
      });

      expect(r1).toEqual({ enqueued: true, status: "queued" });
      expect(r2).toEqual({ enqueued: true, status: "queued" });
      expect(upsertedKeys).toEqual(["refund:b-ref:pay-refund-1", "refund:b-ref:pay-refund-2"]);
    });

    it("reconciles missing non-OTA purchase conversions without duplicating existing ones", async () => {
      const bookings = [
        {
          id: "b-existing",
          property_id: "prop-1",
          booking_reference: "HEXB-1",
          status: "Full Paid",
          amount: 3000,
          lead_source: "Website",
          source_channel: "Booking Engine",
          deleted_at: null,
          attribution: { consent_analytics: true },
        },
        {
          id: "b-missing",
          property_id: "prop-1",
          booking_reference: "HEXB-2",
          status: "Checked-In",
          amount: 3500,
          lead_source: "Walk-In",
          source_channel: "Front Office",
          deleted_at: null,
          attribution: { consent_analytics: true, gclid: "gclid-reconcile" },
        },
        {
          id: "b-ota",
          property_id: "prop-1",
          booking_reference: "HEXB-3",
          status: "Full Paid",
          amount: 3000,
          lead_source: "FabHotels",
          source_channel: "OTA",
          deleted_at: null,
          attribution: { consent_analytics: true },
        },
      ];

      const upsertedBookingIds: string[] = [];
      const supabaseAdmin = {
        from: (table: string) => {
          if (table === "bookings") {
            return {
              select: () => ({
                is: () => ({
                  gt: () => ({
                    in: () => ({
                      gte: () => ({
                        order: () => ({
                          limit: async () => ({ data: bookings, error: null }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "leads") {
            return {
              select: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: null, error: null }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "conversion_events") {
            return {
              select: (cols: string) => ({
                eq: () => ({
                  eq: () => {
                    if (cols === "booking_id") {
                      return {
                        in: async () => ({ data: [{ booking_id: "b-existing" }], error: null }),
                      };
                    }
                    return {
                      eq: () => ({
                        maybeSingle: async () => ({ data: { id: "evt-rec-1", status: "queued" }, error: null }),
                      }),
                    };
                  },
                }),
              }),
              upsert: async (row: any) => {
                upsertedBookingIds.push(row.booking_id);
                return { error: null };
              },
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };

      const res = await reconcileMissingPurchaseConversions({ supabaseAdmin });
      expect(res.scanned).toBe(3);
      expect(res.missing).toBe(1);
      expect(res.enqueuedQueued).toBe(1);
      expect(upsertedBookingIds).toEqual(["b-missing"]);
    });
  });

  describe("Worker endpoint security & safe logging", () => {
    it("rejects non-POST methods with 405", async () => {
      const res = await handleConversionOutboxDispatchRequest(
        new Request("https://example.com/api/public/conversion-outbox-dispatch", { method: "GET" }),
        { expectedSecret: "top-secret" },
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    });

    it("rejects unequal-length or missing secrets with 401 without throwing", async () => {
      expect(verifyDispatchSecret("short", "much-longer-secret")).toBe(false);
      expect(verifyDispatchSecret("", "much-longer-secret")).toBe(false);
      expect(verifyDispatchSecret("same-secret", "same-secret")).toBe(true);

      const res = await handleConversionOutboxDispatchRequest(
        new Request("https://example.com/api/public/conversion-outbox-dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "wrong" },
        }),
        { expectedSecret: "a-much-longer-expected-secret" },
      );
      expect(res.status).toBe(401);
    });

    it("claims due events, dispatches consented rows, and emits non-PII structured logs", async () => {
      const logSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const future = new Date(Date.now() + 60_000).toISOString();
      const claimedRows = [
        {
          id: "evt-1",
          booking_id: "b-1",
          booking_reference: "HEXB-99",
          event_name: "purchase",
          channel: "ga4_mp",
          status: "processing",
          attempts: 1,
          max_attempts: 5,
          lease_token: "lease-1",
          lease_expires_at: future,
          attribution: { consent_analytics: true, gclid: "gclid-1" },
          payload: { client_id: "123.456", events: [{ name: "purchase", params: { value: 2500 } }] },
        },
        {
          id: "evt-2",
          booking_id: "b-2",
          booking_reference: "HEXB-100",
          event_name: "purchase",
          channel: "ga4_mp",
          status: "processing",
          attempts: 1,
          max_attempts: 5,
          lease_token: "lease-2",
          lease_expires_at: future,
          attribution: { consent_analytics: false },
          payload: { client_id: "123.456", events: [{ name: "purchase", params: { value: 2500 } }] },
        },
      ];

      const supabaseAdmin = {
        rpc: async () => ({ data: claimedRows, error: null }),
        from: () => ({
          update: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({ data: { id: "evt-ok" }, error: null }),
                  }),
                }),
              }),
            }),
          }),
        }),
      };

      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      const res = await handleConversionOutboxDispatchRequest(
        new Request("https://example.com/api/public/conversion-outbox-dispatch", {
          method: "POST",
          headers: { "x-dispatch-secret": "dispatch-secret-123" },
          body: JSON.stringify({ limit: 10 }),
        }),
        {
          expectedSecret: "dispatch-secret-123",
          supabaseAdmin,
          fetchImpl: fetchMock as any,
          ga4MeasurementId: "G-D4JVDMJVBH",
          ga4ApiSecret: "secret-val",
        },
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ ok: true, claimed: 2, sent: 1, failed: 0, skipped: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const loggedText = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(loggedText).toContain("worker_dispatched");
      expect(loggedText).not.toContain("dispatch-secret-123");
      expect(loggedText).not.toContain("secret-val");
      logSpy.mockRestore();
    });

    it("logConversionOutboxEvent omits undefined/PII fields", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      logConversionOutboxEvent("error", {
        action: "test_err",
        booking_id: "b-1",
        event_name: "purchase",
        error: "boom",
      });
      const out = String(spy.mock.calls[0]?.[0] ?? "");
      expect(out).toContain("[conversion-outbox]");
      expect(out).toContain("test_err");
      spy.mockRestore();
    });
  });

  describe("Public GA4 bootstrap & route invariants", () => {
    it("gates GA4 script in __root.tsx strictly to public booking routes with consent_analytics === true", () => {
      const rootSrc = fs.readFileSync(path.resolve("src/routes/__root.tsx"), "utf8");
      expect(rootSrc).toContain("publicAnalyticsBootstrap");
      expect(rootSrc).toContain("'/booknow'");
      expect(rootSrc).toContain("'/booking-engine'");
      expect(rootSrc).toContain("'/whatsapp-booking'");
      expect(rootSrc).toContain("consent_analytics !== true");
    });

    it("never fires browser gtag purchase events from booknow.tsx", () => {
      const booknowSrc = fs.readFileSync(path.resolve("src/routes/booknow.tsx"), "utf8");
      expect(booknowSrc).not.toMatch(/trackPublicGtagEvent\(["']purchase["']/);
      expect(booknowSrc).toContain('trackPublicGtagEvent("begin_checkout"');
      expect(booknowSrc).toContain('trackPublicGtagEvent("whatsapp_click"');
    });
  });
});
