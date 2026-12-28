import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockAllowed = true;
const rpcCalls: Array<{ fn: string; args: any }> = [];
const knownBookings: Record<string, any> = {};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      return { data: { allowed: mockAllowed, attempts: mockAllowed ? 1 : 999 }, error: null };
    },
    from: (table: string) => ({
      select: () => ({
        eq: (col: string, val: string) => ({
          is: () => ({
            maybeSingle: async () => ({
              data: table === "bookings" ? (knownBookings[val] ?? null) : null,
              error: null,
            }),
            order: () => ({
              limit: () => ({
                maybeSingle: async () => ({
                  data: table === "booking_tokens" ? { token: `tok-${val}` } : null,
                  error: null,
                }),
              }),
            }),
          }),
          maybeSingle: async () => ({
            data: table === "booking_tokens" && col === "booking_id" ? { token: `tok-${val}` } : null,
            error: null,
          }),
        }),
      }),
    }),
  },
}));

describe("Public API & portal rate limiting", () => {
  const origFoodKey = process.env.WEBSITE_ORDER_API_KEY;

  beforeEach(() => {
    mockAllowed = true;
    rpcCalls.length = 0;
    for (const k of Object.keys(knownBookings)) delete knownBookings[k];
    process.env.WEBSITE_ORDER_API_KEY = "test-website-order-key";
  });

  afterEach(() => {
    if (origFoodKey === undefined) delete process.env.WEBSITE_ORDER_API_KEY;
    else process.env.WEBSITE_ORDER_API_KEY = origFoodKey;
  });

  it("returns 429 from /api/public/website-enquiry when rate limit is exceeded", async () => {
    mockAllowed = false;
    const { Route } = await import("@/routes/api/public/website-enquiry");
    const post = (Route as any).options.server.handlers.POST;
    const res = await post({
      request: new Request("https://example.test/api/public/website-enquiry", {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.10", "content-type": "application/json" },
        body: JSON.stringify({ guest_name: "Test", phone: "9999999999" }),
      }),
    });
    expect(res.status).toBe(429);
    expect(rpcCalls[0]).toEqual({
      fn: "consume_portal_lookup_attempt",
      args: { p_client_key: "website-enquiry:203.0.113.10", p_window_minutes: 15, p_max_attempts: 20 },
    });
  });

  it("returns 429 from /api/public/food-menu and /api/public/food-orders when rate limit is exceeded", async () => {
    mockAllowed = false;
    const [{ Route: menuRoute }, { Route: orderRoute }] = await Promise.all([
      import("@/routes/api/public/food-menu"),
      import("@/routes/api/public/food-orders"),
    ]);

    const menuRes = await (menuRoute as any).options.server.handlers.GET({
      request: new Request("https://example.test/api/public/food-menu", {
        method: "GET",
        headers: { "x-website-order-key": "test-website-order-key", "cf-connecting-ip": "203.0.113.11" },
      }),
    });
    expect(menuRes.status).toBe(429);

    const orderRes = await (orderRoute as any).options.server.handlers.POST({
      request: new Request("https://example.test/api/public/food-orders", {
        method: "POST",
        headers: {
          "x-website-order-key": "test-website-order-key",
          "cf-connecting-ip": "203.0.113.12",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      }),
    });
    expect(orderRes.status).toBe(429);
    expect(rpcCalls.map((c) => c.args.p_client_key)).toEqual([
      "food-menu:203.0.113.11",
      "food-orders:203.0.113.12",
    ]);
  });

  it("isolates routine booking-reference polling per guest ref while still throttling guessed references", async () => {
    knownBookings["HEXB-GUEST1"] = { id: "bk-1", booking_reference: "HEXB-GUEST1" };
    knownBookings["HEXB-GUEST2"] = { id: "bk-2", booking_reference: "HEXB-GUEST2" };

    const { resolvePortalRef } = await import("@/lib/portal.functions");

    // Two guests on the same NAT IP polling their own valid booking_reference use separate portal-poll buckets
    await resolvePortalRef("HEXB-GUEST1", { purpose: "polling" });
    await resolvePortalRef("HEXB-GUEST2", { purpose: "polling" });
    expect(rpcCalls.map((c) => c.args.p_client_key)).toEqual([
      "portal-poll:local:hexb-guest1",
      "portal-poll:local:hexb-guest2",
    ]);

    // Guessing an unknown booking_reference (even with purpose: "polling") is throttled before DB lookup on portal-poll
    // and also consumes the strict per-IP portal-ref bucket when not found
    rpcCalls.length = 0;
    mockAllowed = false;
    await expect(resolvePortalRef("HEXB-UNKNOWN", { purpose: "polling" })).rejects.toThrow(/Too many requests/i);
    expect(rpcCalls[0]?.args?.p_client_key).toBe("portal-poll:local:hexb-unknown");

    // Default resolvePortalRef on booking_reference also enforces portal-ref
    rpcCalls.length = 0;
    await expect(resolvePortalRef("HEXB-GUEST1")).rejects.toThrow(/Too many requests/i);
    expect(rpcCalls[0]?.args?.p_client_key).toBe("portal-ref:local");
  });
});
