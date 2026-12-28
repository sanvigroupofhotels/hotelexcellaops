import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockAllowed = true;
const rpcCalls: Array<{ fn: string; args: any }> = [];

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      return { data: { allowed: mockAllowed, attempts: mockAllowed ? 1 : 999 }, error: null };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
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

  it("enforces shared rate limiting in resolvePortalRef", async () => {
    mockAllowed = false;
    const { resolvePortalRef } = await import("@/lib/portal.functions");
    await expect(resolvePortalRef("HEXB-123456")).rejects.toThrow(/Too many requests/i);
    expect(rpcCalls[0]?.args?.p_client_key).toMatch(/^portal-ref:/);
  });
});
