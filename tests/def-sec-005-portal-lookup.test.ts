import { beforeEach, describe, expect, it } from "vitest";
import {
  assertPortalLookupRateLimit,
  executeLookupPortalToken,
  resetPortalLookupRateLimitForTests,
} from "@/lib/portal.functions";

describe("DEF-SEC-005 — Portal Token Lookup Rate Limiting & DB Phone Filtering", () => {
  beforeEach(() => {
    resetPortalLookupRateLimitForTests();
  });

  it("enforces sliding-window rate limits per client key and resets after window expires", () => {
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      expect(() => assertPortalLookupRateLimit("203.0.113.5", t0 + i * 1000)).not.toThrow();
    }
    expect(() => assertPortalLookupRateLimit("203.0.113.5", t0 + 11_000)).toThrow(
      /Too many lookup attempts/,
    );
    // Different IP is unaffected
    expect(() => assertPortalLookupRateLimit("203.0.113.6", t0 + 11_000)).not.toThrow();
    // Window expires after 15 minutes
    expect(() =>
      assertPortalLookupRateLimit("203.0.113.5", t0 + 15 * 60 * 1000 + 10_001),
    ).not.toThrow();
  });

  it("returns uniform NOT_FOUND error for invalid/expired tokens without leaking token state", async () => {
    const supabaseAdmin = {
      from: (table: string) => {
        if (table !== "booking_tokens") throw new Error(`Unexpected table ${table}`);
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { token: "a".repeat(32), revoked_at: "2026-12-01T00:00:00Z", expires_at: null },
                error: null,
              }),
            }),
          }),
        };
      },
    };

    await expect(
      executeLookupPortalToken(supabaseAdmin, { query: "a".repeat(32) }, { clientKey: "1.2.3.4" }),
    ).rejects.toThrow("We could not find a booking matching those details.");
  });

  it("filters phone lookups at the DB layer via .or() rather than scanning only 30 recent bookings", async () => {
    let orExpr = "";
    const supabaseAdmin = {
      from: (table: string) => {
        if (table === "bookings") {
          const chain: any = {
            select: () => chain,
            in: () => chain,
            is: () => chain,
            or: (expr: string) => {
              orExpr = expr;
              return chain;
            },
            order: () => chain,
            limit: async () => ({
              data: [
                {
                  id: "old-booking-1",
                  booking_reference: "HEXB-OLD1",
                  guest_name: "Test Guest",
                  phone: "+919876543210",
                  check_in: "2026-01-15",
                  check_out: "2026-01-16",
                  room_details: "Deluxe",
                  guests: 2,
                  amount: 3500,
                  status: "Confirmed",
                  created_at: "2026-01-10T00:00:00Z",
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        if (table === "booking_tokens") {
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({
                        data: { token: "tok-old-1", expires_at: "2027-12-31T00:00:00Z" },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const res = await executeLookupPortalToken(
      supabaseAdmin,
      { phone: "9876543210" },
      { clientKey: "1.2.3.5" },
    );
    expect(orExpr).toContain("phone.eq.+919876543210");
    expect(orExpr).toContain("phone.ilike.%9876543210");
    expect(res.token).toBe("tok-old-1");
  });
});
