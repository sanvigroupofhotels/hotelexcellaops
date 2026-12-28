import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockAllowed = true;
const blockedNamespaces = new Set<string>();
const rpcCalls: Array<{ fn: string; args: any }> = [];
const knownBookings: Record<string, any> = {};
let bookingsQueryCount = 0;

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      const ns = String(args?.p_client_key ?? "").split(":")[0];
      const allowed = mockAllowed && !blockedNamespaces.has(ns);
      return { data: { allowed, attempts: allowed ? 1 : 999 }, error: null };
    },
    from: (table: string) => ({
      select: () => ({
        eq: (col: string, val: string) => ({
          is: () => ({
            maybeSingle: async () => {
              if (table === "bookings") bookingsQueryCount += 1;
              return {
                data: table === "bookings" ? (knownBookings[val] ?? null) : null,
                error: null,
              };
            },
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
    blockedNamespaces.clear();
    rpcCalls.length = 0;
    bookingsQueryCount = 0;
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

  it("isolates shared-NAT guest polling per ref while stopping distinct unknown-ref guesses before DB lookup", async () => {
    knownBookings["HEXB-GUEST1"] = { id: "bk-1", booking_reference: "HEXB-GUEST1" };
    knownBookings["HEXB-GUEST2"] = { id: "bk-2", booking_reference: "HEXB-GUEST2" };

    const { resolvePortalRef } = await import("@/lib/portal.functions");

    // 1. Two guests on the same NAT IP poll their own valid refs using separate per-ref buckets + global IP polling budget
    await resolvePortalRef("HEXB-GUEST1", { purpose: "polling" });
    await resolvePortalRef("HEXB-GUEST2", { purpose: "polling" });
    expect(rpcCalls.map((c) => c.args.p_client_key)).toEqual([
      "portal-poll-ip:local",
      "portal-poll:local:hexb-guest1",
      "portal-poll-ip:local",
      "portal-poll:local:hexb-guest2",
    ]);
    expect(bookingsQueryCount).toBe(2);

    // 2. Many distinct unknown references from one IP are stopped by the global pre-lookup portal-poll-ip budget with 0 DB lookups
    rpcCalls.length = 0;
    bookingsQueryCount = 0;
    blockedNamespaces.add("portal-poll-ip");
    for (const guess of ["HEXB-GUESS1", "HEXB-GUESS2", "HEXB-GUESS3"]) {
      await expect(resolvePortalRef(guess, { purpose: "polling" })).rejects.toThrow(/Too many requests/i);
    }
    expect(bookingsQueryCount).toBe(0);
    expect(rpcCalls.every((c) => c.args.p_client_key === "portal-poll-ip:local")).toBe(true);

    // 3. Normal resolvePortalRef lookups remain protected by the stricter portal-ref budget with 0 DB lookups
    blockedNamespaces.clear();
    blockedNamespaces.add("portal-ref");
    rpcCalls.length = 0;
    bookingsQueryCount = 0;
    await expect(resolvePortalRef("HEXB-GUEST1")).rejects.toThrow(/Too many requests/i);
    expect(bookingsQueryCount).toBe(0);
    expect(rpcCalls[0]?.args?.p_client_key).toBe("portal-ref:local");
  });
});
