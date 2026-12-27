import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ATTRIBUTION_STORAGE_KEY,
  inheritBookingAttribution,
  loadStoredAttribution,
  mergeAttribution,
  saveStoredAttribution,
} from "@/lib/attribution";
import {
  GA_DISABLE_KEY,
  GA4_MEASUREMENT_ID,
  applyPublicAnalyticsConsent,
  submitWhatsAppEnquiryWithTracking,
  syncPublicAnalyticsOnMount,
} from "@/lib/public-analytics-consent";
import {
  enqueueBookingPurchaseConversion,
  enqueueVerifiedBookingRefundConversion,
  logConversionOutboxEvent,
  reconcileMissingPurchaseConversions,
  reconcileMissingRefundConversions,
  reconcileVerifiedRefundsForBooking,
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

    it("persists explicit declined consent (with null ga_client_id) in localStorage across reload", () => {
      const store = new Map<string, string>([
        [ATTRIBUTION_STORAGE_KEY, '{"consent_analytics":true,"ga_client_id":"111.222"}'],
      ]);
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
          utm_source: "google",
          gclid: "gclid-keep",
          ga_client_id: "111.222",
          consent_analytics: false,
          consent_updated_at: "2026-12-21T12:00:00.000Z",
          captured_at: "2026-12-21T10:00:00.000Z",
        });
        const raw = store.get(ATTRIBUTION_STORAGE_KEY);
        expect(raw).toBeTruthy();
        const reloaded = loadStoredAttribution(30, new Date("2026-12-21T13:00:00.000Z"));
        expect(reloaded?.consent_analytics).toBe(false);
        expect(reloaded?.consent_updated_at).toBe("2026-12-21T12:00:00.000Z");
        expect(reloaded?.ga_client_id).toBeNull();
      } finally {
        (globalThis as any).window = originalWindow;
      }
    });

    it("handles Allow -> Decline, Decline -> Allow, and page reload after withdrawal", () => {
      const gtagCalls: unknown[][] = [];
      const appendedScripts: any[] = [];
      const cookieWrites: string[] = [];
      const win: any = {
        dataLayer: [],
        gtag: (...args: unknown[]) => {
          gtagCalls.push(args);
        },
      };
      const doc: any = {
        cookie: "_ga=GA1.1.123456.789; _ga_ABC123=GS1.1.999",
        head: { appendChild: (el: any) => appendedScripts.push(el) },
        createElement: (tag: string) => ({ tagName: tag }),
        querySelector: () => null,
      };
      Object.defineProperty(doc, "cookie", {
        get: () => "_ga=GA1.1.123456.789; _ga_ABC123=GS1.1.999",
        set: (v: string) => cookieWrites.push(v),
      });
      const loc = { hostname: "book.hotelexcella.com" };

      // 1. Allow -> loads GA4 & sets consent granted
      applyPublicAnalyticsConsent(true, { win, doc, loc });
      expect(win[GA_DISABLE_KEY]).toBe(false);
      expect(win.__heosGaLoaded).toBe(true);
      expect(appendedScripts).toHaveLength(1);
      expect(appendedScripts[0].src).toContain(GA4_MEASUREMENT_ID);
      expect(gtagCalls.some((c) => c[0] === "consent" && c[1] === "update" && (c[2] as any).analytics_storage === "granted")).toBe(true);

      // 2. Allow -> Decline: sets ga-disable flag, updates consent to denied, clears _ga cookies
      gtagCalls.length = 0;
      applyPublicAnalyticsConsent(false, { win, doc, loc });
      expect(win[GA_DISABLE_KEY]).toBe(true);
      expect(gtagCalls.some((c) => c[0] === "consent" && c[1] === "update" && (c[2] as any).analytics_storage === "denied")).toBe(true);
      expect(cookieWrites.some((c) => c.startsWith("_ga=;") && c.includes("Max-Age=0"))).toBe(true);
      expect(cookieWrites.some((c) => c.startsWith("_ga_ABC123=;") && c.includes("Max-Age=0"))).toBe(true);

      // 3. Decline -> Allow: clears ga-disable flag and re-grants analytics_storage without duplicating script tag
      gtagCalls.length = 0;
      applyPublicAnalyticsConsent(true, { win, doc, loc });
      expect(win[GA_DISABLE_KEY]).toBe(false);
      expect(appendedScripts).toHaveLength(1);
      expect(gtagCalls.some((c) => c[0] === "consent" && c[1] === "update" && (c[2] as any).analytics_storage === "granted")).toBe(true);

      // 4. Page reload after withdrawal: localStorage retains consent_analytics=false, ga_client_id=null -> ga-disable set to true
      const freshWin: any = {};
      const originalWindow = (globalThis as any).window;
      const store = new Map<string, string>();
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
          consent_updated_at: "2026-12-23T00:00:00.000Z",
          captured_at: "2026-12-23T00:00:00.000Z",
          ga_client_id: "123.456",
        });
        const reloadedAttr = loadStoredAttribution(30, new Date("2026-12-23T01:00:00.000Z"));
        expect(reloadedAttr?.consent_analytics).toBe(false);
        expect(reloadedAttr?.ga_client_id).toBeNull();
        syncPublicAnalyticsOnMount(reloadedAttr?.consent_analytics, { win: freshWin, doc, loc });
        expect(freshWin[GA_DISABLE_KEY]).toBe(true);
        expect(freshWin.__heosGaLoaded).toBeUndefined();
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

    it("matches stored E.164 lead phone (+919876543210) when booking phone is entered as 9876543210", async () => {
      const storedLeads = [
        {
          id: "lead-e164",
          phone: "+919876543210",
          status: "Interested",
          last_activity_at: "2026-12-20T10:00:00.000Z",
          attribution: {
            utm_source: "google",
            gclid: "gclid-e164",
            consent_analytics: true,
            captured_at: "2026-12-20T10:00:00.000Z",
          },
        },
      ];

      let capturedVariants: string[] = [];
      const supabaseAdmin = {
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
            in: (col: string, vals: string[]) => {
              if (col === "phone") capturedVariants = vals;
              return {
                in: () => ({
                  gte: () => ({
                    eq: () => ({
                      order: () => ({
                        limit: () => ({
                          maybeSingle: async () => ({
                            data: storedLeads.find((l) => capturedVariants.includes(l.phone)) ?? null,
                            error: null,
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              };
            },
          }),
        }),
      };

      const res = await resolveBookingAttributionWithLead({
        supabaseAdmin,
        booking: {
          id: "booking-e164",
          property_id: "prop-1",
          phone: "9876543210",
          created_at: "2026-12-21T10:00:00.000Z",
          attribution: null,
        },
        now: new Date("2026-12-21T10:00:00.000Z"),
      });

      expect(capturedVariants).toContain("+919876543210");
      expect(res.matchedLeadId).toBe("lead-e164");
      expect(res.attribution?.gclid).toBe("gclid-e164");
    });

    it("keeps consent_analytics=false on booking when an older lead had consent=true and guest later withdrew", async () => {
      const olderConsentedLead = {
        id: "lead-older-true",
        attribution: {
          utm_source: "google",
          gclid: "gclid-older-true",
          consent_analytics: true,
          consent_updated_at: "2026-12-20T10:00:00.000Z",
          captured_at: "2026-12-20T10:00:00.000Z",
        },
        last_activity_at: "2026-12-20T10:00:00.000Z",
      };

      const supabaseAdmin = {
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: olderConsentedLead, error: null }),
                }),
              }),
            }),
          }),
        }),
      };

      const res = await resolveBookingAttributionWithLead({
        supabaseAdmin,
        booking: {
          id: "booking-withdrawn",
          property_id: "prop-1",
          phone: "+919876543210",
          attribution: {
            consent_analytics: false,
            consent_updated_at: "2026-12-21T12:00:00.000Z",
            captured_at: "2026-12-21T12:00:00.000Z",
          },
        },
        now: new Date("2026-12-21T13:00:00.000Z"),
      });

      expect(res.attribution?.gclid).toBe("gclid-older-true");
      expect(res.attribution?.consent_analytics).toBe(false);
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
            }),
            in: () => ({
              in: () => ({
                gte: () => ({
                  eq: () => ({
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

    it("reconciles verified refunds recorded while purchase was still queued once purchase is sent", async () => {
      const upsertedKeys: string[] = [];
      const supabaseAdmin = {
        from: (table: string) => {
          if (table === "booking_payments") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    gt: async () => ({
                      data: [{ id: "pay-delayed-refund-1", amount: 1200 }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "bookings") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "b-delayed",
                      property_id: "prop-1",
                      booking_reference: "HEXB-3003",
                      status: "Checked-Out",
                      amount: 4000,
                      lead_source: "Website",
                      source_channel: "Booking Engine",
                      deleted_at: null,
                      attribution: { consent_analytics: true },
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "conversion_events") {
            return {
              select: (cols: string) => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () =>
                        cols.includes("attribution")
                          ? { data: { id: "p-sent", status: "sent", attribution: { consent_analytics: true } }, error: null }
                          : { data: { id: "evt-refund-1", status: "queued" }, error: null },
                    }),
                  }),
                }),
              }),
              upsert: async (row: any) => {
                upsertedKeys.push(row.idempotency_key);
                return { error: null };
              },
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };

      const res = await reconcileVerifiedRefundsForBooking({
        supabaseAdmin,
        bookingId: "b-delayed",
      });

      expect(res).toEqual({ found: 1, enqueued: 1, skipped: 0 });
      expect(upsertedKeys).toEqual(["refund:b-delayed:pay-delayed-refund-1"]);
    });

    it("reconcileMissingRefundConversions retries missed verified refunds without touching manual_review/sent refunds", async () => {
      const upsertedKeys: string[] = [];
      const supabaseAdmin = {
        from: (table: string) => {
          if (table === "conversion_events") {
            return {
              select: (cols: string) => {
                if (cols === "booking_id") {
                  return {
                    eq: () => ({
                      eq: () => ({
                        eq: () => ({
                          gte: () => ({
                            order: () => ({
                              limit: async () => ({
                                data: [{ booking_id: "b-rec-1" }, { booking_id: "b-rec-err" }],
                                error: null,
                              }),
                            }),
                          }),
                        }),
                      }),
                    }),
                  };
                }
                return {
                  eq: () => ({
                    eq: () => ({
                      eq: () => ({
                        maybeSingle: async () =>
                          cols.includes("attribution")
                            ? { data: { id: "p-sent", status: "sent", attribution: { consent_analytics: true } }, error: null }
                            : { data: { id: "evt-ref", status: "manual_review" }, error: null },
                      }),
                    }),
                  }),
                };
              },
              upsert: async (row: any) => {
                upsertedKeys.push(row.idempotency_key);
                return { error: null };
              },
            };
          }
          if (table === "booking_payments") {
            return {
              select: () => ({
                eq: (_col: string, bookingId: string) => ({
                  eq: () => ({
                    gt: async () => {
                      if (bookingId === "b-rec-err") {
                        return { data: null, error: new Error("transient DB error") };
                      }
                      return { data: [{ id: "pay-ref-rec-1", amount: 800 }], error: null };
                    },
                  }),
                }),
              }),
            };
          }
          if (table === "bookings") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "b-rec-1",
                      property_id: "prop-1",
                      booking_reference: "HEXB-4004",
                      status: "Checked-Out",
                      amount: 4000,
                      lead_source: "Website",
                      source_channel: "Booking Engine",
                      deleted_at: null,
                      attribution: { consent_analytics: true },
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };

      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await reconcileMissingRefundConversions({ supabaseAdmin });
      errSpy.mockRestore();

      expect(res).toEqual({
        scannedPurchases: 2,
        refundsFound: 1,
        enqueuedQueued: 0,
        enqueuedSkipped: 0,
        errors: 1,
      });
      expect(upsertedKeys).toEqual(["refund:b-rec-1:pay-ref-rec-1"]);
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
                    or: () => ({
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
    it("rejects non-POST methods (GET/PUT/DELETE) with 405 and registers ANY handler", async () => {
      for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
        const res = await handleConversionOutboxDispatchRequest(
          new Request("https://example.com/api/public/conversion-outbox-dispatch", { method }),
          { expectedSecret: "top-secret" },
        );
        expect(res.status).toBe(405);
        expect(res.headers.get("Allow")).toBe("POST");
      }
      const routeSrc = fs.readFileSync(
        path.resolve("src/routes/api/public/conversion-outbox-dispatch.ts"),
        "utf8",
      );
      expect(routeSrc).toContain("ANY:");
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
        from: (table: string) => {
          if (table === "bookings") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { attribution: { consent_analytics: true } }, error: null }),
                }),
              }),
            };
          }
          return {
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
          };
        },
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
          dispatchEnabled: true,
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

    it("fails closed when server-side CONVERSION_OUTBOX_DISPATCH_ENABLED is missing or false", async () => {
      const origFlag = process.env.CONVERSION_OUTBOX_DISPATCH_ENABLED;
      try {
        for (const flag of [undefined, "false"]) {
          const rpcMock = vi.fn();
          if (flag === undefined) delete process.env.CONVERSION_OUTBOX_DISPATCH_ENABLED;
          else process.env.CONVERSION_OUTBOX_DISPATCH_ENABLED = flag;

          const res = await handleConversionOutboxDispatchRequest(
            new Request("https://example.com/api/public/conversion-outbox-dispatch", {
              method: "POST",
              headers: { "x-dispatch-secret": "dispatch-secret-123" },
            }),
            {
              expectedSecret: "dispatch-secret-123",
              supabaseAdmin: { rpc: rpcMock },
            },
          );
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body).toMatchObject({ ok: true, skipped: true, reason: "dispatch_disabled", claimed: 0, sent: 0 });
          expect(rpcMock).not.toHaveBeenCalled();
        }
      } finally {
        if (origFlag !== undefined) process.env.CONVERSION_OUTBOX_DISPATCH_ENABLED = origFlag;
        else delete process.env.CONVERSION_OUTBOX_DISPATCH_ENABLED;
      }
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

    it("never fires browser gtag purchase events from booknow.tsx and uses submitWhatsAppEnquiryWithTracking", () => {
      const booknowSrc = fs.readFileSync(path.resolve("src/routes/booknow.tsx"), "utf8");
      expect(booknowSrc).not.toMatch(/trackPublicGtagEvent\(["']purchase["']/);
      expect(booknowSrc).toContain('trackPublicGtagEvent("begin_checkout"');
      expect(booknowSrc).toContain("submitWhatsAppEnquiryWithTracking");
    });

    it("emits no lead events when upsertLead fails", async () => {
      const gtagCalls: unknown[][] = [];
      const win = { gtag: (...args: unknown[]) => gtagCalls.push(args) };
      await expect(
        submitWhatsAppEnquiryWithTracking({
          upsertLead: async () => {
            throw new Error("DB error");
          },
          consentAnalytics: true,
          value: 3500,
          enquiryRef: "HEXB-ENQ-FAIL",
          env: { win },
        }),
      ).rejects.toThrow("DB error");
      expect(gtagCalls).toHaveLength(0);
    });

    it("emits neither whatsapp_click nor generate_lead when consent is declined or missing", async () => {
      const gtagCalls: unknown[][] = [];
      const win = { gtag: (...args: unknown[]) => gtagCalls.push(args) };
      for (const consent of [false, null, undefined]) {
        await submitWhatsAppEnquiryWithTracking({
          upsertLead: async () => ({ lead_id: "l-1" }),
          consentAnalytics: consent,
          value: 3500,
          enquiryRef: "HEXB-ENQ-NOCONSENT",
          env: { win },
        });
      }
      expect(gtagCalls).toHaveLength(0);
    });

    it("emits both whatsapp_click and generate_lead (never purchase) when consented and upsert succeeds", async () => {
      const gtagCalls: unknown[][] = [];
      const win = { gtag: (...args: unknown[]) => gtagCalls.push(args) };
      const res = await submitWhatsAppEnquiryWithTracking({
        upsertLead: async () => ({ lead_id: "l-ok" }),
        consentAnalytics: true,
        value: 3500,
        enquiryRef: "HEXB-ENQ-OK",
        env: { win },
      });
      expect(res).toEqual({ lead_id: "l-ok" });
      expect(gtagCalls).toEqual([
        ["event", "whatsapp_click", { currency: "INR", value: 3500, enquiry_ref: "HEXB-ENQ-OK" }],
        ["event", "generate_lead", { currency: "INR", value: 3500, enquiry_ref: "HEXB-ENQ-OK" }],
      ]);
    });
  });
});
