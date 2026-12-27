import { describe, expect, it, vi } from "vitest";
import { assertBookingConversionEnqueueAuthorized } from "@/lib/conversion-events.functions";
import {
  reconcileMissingPurchaseConversions,
  resolveBookingAttributionWithLead,
} from "@/lib/conversion-dispatcher.server";

function makeCallerSupabase({
  visibleBookingId,
  perms = [],
  isAdmin = false,
}: {
  visibleBookingId: string | null;
  perms?: string[];
  isAdmin?: boolean;
}) {
  return {
    from: (table: string) => {
      if (table !== "bookings") throw new Error(`Unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: visibleBookingId ? { id: visibleBookingId } : null,
              error: null,
            }),
          }),
        }),
      };
    },
    rpc: async (fn: string) => {
      if (fn === "my_permissions") return { data: perms, error: null };
      if (fn === "is_admin") return { data: isAdmin, error: null };
      throw new Error(`Unexpected rpc ${fn}`);
    },
  };
}

describe("Conversion scoping, authz, and OTA filter safeguards", () => {
  it("denies enqueue authorization when booking is hidden by caller RLS", async () => {
    const caller = makeCallerSupabase({
      visibleBookingId: null,
      perms: ["bookings.edit"],
      isAdmin: false,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(caller, "user-1", "booking-1"),
    ).resolves.toBe(false);
  });

  it("denies enqueue authorization when caller lacks booking/payment permissions and is not admin", async () => {
    const caller = makeCallerSupabase({
      visibleBookingId: "booking-1",
      perms: ["housekeeping.view"],
      isAdmin: false,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(caller, "user-1", "booking-1"),
    ).resolves.toBe(false);
  });

  it("denies create-only callers and explicit admin permission denies, while allowing reception operational permissions", async () => {
    const createOnlyCaller = makeCallerSupabase({
      visibleBookingId: "booking-1",
      perms: ["bookings.create"],
      isAdmin: false,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(createOnlyCaller, "user-1", "booking-1"),
    ).resolves.toBe(false);

    const adminDeniedCaller = makeCallerSupabase({
      visibleBookingId: "booking-1",
      perms: [],
      isAdmin: true,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(adminDeniedCaller, "user-1", "booking-1"),
    ).resolves.toBe(false);

    const checkinCaller = makeCallerSupabase({
      visibleBookingId: "booking-1",
      perms: ["house_view.checkin"],
      isAdmin: false,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(checkinCaller, "user-1", "booking-1"),
    ).resolves.toBe(true);

    const paymentCaller = makeCallerSupabase({
      visibleBookingId: "booking-1",
      perms: ["house_view.add_payments"],
      isAdmin: false,
    });
    await expect(
      assertBookingConversionEnqueueAuthorized(paymentCaller, "user-1", "booking-1"),
    ).resolves.toBe(true);
  });

  it("scopes phone-variant lead attribution lookup to booking.property_id", async () => {
    const eqCalls: Array<[string, unknown]> = [];
    const makeLeadsChain = (result: any) => {
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          eqCalls.push([col, val]);
          return chain;
        },
        in: () => chain,
        gte: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: result, error: null }),
      };
      return chain;
    };

    const supabaseAdmin = {
      from: (table: string) => {
        if (table !== "leads") throw new Error(`Unexpected table ${table}`);
        return makeLeadsChain(null);
      },
    };

    await resolveBookingAttributionWithLead({
      supabaseAdmin,
      booking: {
        id: "booking-prop-b",
        property_id: "sunrise-inn",
        phone: "9876543210",
        created_at: "2026-12-27T10:00:00.000Z",
        attribution: null,
      },
      now: new Date("2026-12-27T10:00:00.000Z"),
    });

    expect(eqCalls).toContainEqual(["booking_id", "booking-prop-b"]);
    expect(eqCalls).toContainEqual(["property_id", "sunrise-inn"]);
  });

  it("filters Confirmed with advance_paid > 0 in reconcileMissingPurchaseConversions while excluding OTA bookings", async () => {
    let orFilter = "";
    const upsertedRows: any[] = [];

    const supabaseAdmin = {
      from: (table: string) => {
        if (table === "bookings") {
          const chain: any = {
            select: () => chain,
            is: () => chain,
            gt: () => chain,
            or: (expr: string) => {
              orFilter = expr;
              return chain;
            },
            gte: () => chain,
            order: () => chain,
            limit: async () => ({
              data: [
                {
                  id: "ota-confirmed-1",
                  property_id: "hotel-excella",
                  booking_reference: "HEXB-OTA1",
                  status: "Confirmed",
                  amount: 3000,
                  advance_paid: 1000,
                  lead_source: "FabHotels",
                  source_channel: "ota:fabhotels",
                  deleted_at: null,
                  phone: null,
                  created_at: "2026-12-27T08:00:00.000Z",
                  attribution: { consent_analytics: true },
                },
                {
                  id: "direct-confirmed-1",
                  property_id: "hotel-excella",
                  booking_reference: "HEXB-DIR1",
                  status: "Confirmed",
                  amount: 4000,
                  advance_paid: 1000,
                  lead_source: "Direct",
                  source_channel: "walk_in",
                  deleted_at: null,
                  phone: null,
                  created_at: "2026-12-27T08:00:00.000Z",
                  attribution: { consent_analytics: true },
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        if (table === "conversion_events") {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({ data: null, error: null }),
            in: async () => ({ data: [], error: null }),
            upsert: (rows: any) => {
              upsertedRows.push(rows);
              return {
                select: () => ({
                  maybeSingle: async () => ({
                    data: { id: "ce-1", status: "queued" },
                    error: null,
                  }),
                }),
              };
            },
          };
          return chain;
        }
        if (table === "leads") {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({ data: null, error: null }),
          };
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const res = await reconcileMissingPurchaseConversions({
      supabaseAdmin,
      now: new Date("2026-12-27T10:00:00.000Z"),
    });

    expect(orFilter).toContain("and(status.eq.Confirmed,advance_paid.gt.0)");
    expect(res.missing).toBe(1);
    expect(res.enqueuedQueued).toBe(1);
    expect(upsertedRows).toHaveLength(1);
    expect(upsertedRows[0].booking_id).toBe("direct-confirmed-1");
  });
});
