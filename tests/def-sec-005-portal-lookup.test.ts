import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  assertPortalLookupRateLimit,
  consumeSharedPortalLookupRateLimit,
  executeLookupPortalToken,
  resetPortalLookupRateLimitForTests,
} from "@/lib/portal.functions";

const REPO_ROOT = process.cwd();

describe("DEF-SEC-005 — Shared DB Portal Token Lookup Rate Limiting & DB Phone Filtering", () => {
  beforeEach(() => {
    resetPortalLookupRateLimitForTests();
  });

  it("enforces shared DB RPC consume_portal_lookup_attempt across simulated distributed isolates", async () => {
    const counts = new Map<string, number>();
    const makeIsolateSupabase = () => ({
      rpc: async (fn: string, args: { p_client_key: string; p_max_attempts: number }) => {
        expect(fn).toBe("consume_portal_lookup_attempt");
        const next = (counts.get(args.p_client_key) ?? 0) + 1;
        if (next > args.p_max_attempts) {
          return { data: { allowed: false, attempts: next - 1, max_attempts: args.p_max_attempts }, error: null };
        }
        counts.set(args.p_client_key, next);
        return { data: { allowed: true, attempts: next, max_attempts: args.p_max_attempts }, error: null };
      },
    });

    // Simulate 10 requests across 10 different serverless isolates sharing the DB RPC
    await Promise.all(
      Array.from({ length: 10 }, () =>
        consumeSharedPortalLookupRateLimit(makeIsolateSupabase(), "203.0.113.99"),
      ),
    );

    // 11th request from any isolate is blocked by the shared DB counter
    await expect(
      consumeSharedPortalLookupRateLimit(makeIsolateSupabase(), "203.0.113.99"),
    ).rejects.toThrow(/Too many lookup attempts/);
  });

  it("fails closed on non-PGRST202 RPC errors and falls back to isolate limiter only on PGRST202", async () => {
    const dbErrorClient = {
      rpc: async () => ({ data: null, error: { code: "50000", message: "db down" } }),
    };
    await expect(
      consumeSharedPortalLookupRateLimit(dbErrorClient, "203.0.113.10"),
    ).rejects.toMatchObject({ code: "50000" });

    const missingRpcClient = {
      rpc: async () => ({ data: null, error: { code: "PGRST202", message: "not found" } }),
    };
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      await expect(
        consumeSharedPortalLookupRateLimit(missingRpcClient, "203.0.113.11", t0 + i * 1000),
      ).resolves.toBeUndefined();
    }
    await expect(
      consumeSharedPortalLookupRateLimit(missingRpcClient, "203.0.113.11", t0 + 11_000),
    ).rejects.toThrow(/Too many lookup attempts/);
  });

  it("enforces sliding-window rate limits per client key and resets after window expires", () => {
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      expect(() => assertPortalLookupRateLimit("203.0.113.5", t0 + i * 1000)).not.toThrow();
    }
    expect(() => assertPortalLookupRateLimit("203.0.113.5", t0 + 11_000)).toThrow(
      /Too many lookup attempts/,
    );
    expect(() => assertPortalLookupRateLimit("203.0.113.6", t0 + 11_000)).not.toThrow();
    expect(() =>
      assertPortalLookupRateLimit("203.0.113.5", t0 + 15 * 60 * 1000 + 10_001),
    ).not.toThrow();
  });

  it("returns uniform NOT_FOUND error for invalid/expired tokens without leaking token state", async () => {
    const supabaseAdmin = {
      rpc: async () => ({ data: { allowed: true }, error: null }),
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
      rpc: async () => ({ data: { allowed: true }, error: null }),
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

  it("maintains byte-for-byte parity between Drizzle 0103 and Supabase mirror", () => {
    const dSql = readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0103_portal_lookup_rate_limit_rpc.sql"),
      "utf8",
    );
    const sSql = readFileSync(
      path.join(REPO_ROOT, "supabase/migrations/20261227110000_portal_lookup_rate_limit_rpc.sql"),
      "utf8",
    );
    expect(dSql).toBe(sSql);
    expect(dSql).toContain("consume_portal_lookup_attempt");
    expect(dSql).toContain("pg_advisory_xact_lock");
    expect(dSql).toContain("GRANT EXECUTE ON FUNCTION public.consume_portal_lookup_attempt");
  });

  it("registers migration 0103 in Drizzle _journal.json with consistent metadata", () => {
    const journal = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8"),
    ) as {
      entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>;
    };
    const prev = journal.entries.find((e) => e.idx === 102);
    const entry = journal.entries.find((e) => e.tag === "0103_portal_lookup_rate_limit_rpc");
    expect(prev).toBeDefined();
    expect(entry).toEqual({
      idx: 103,
      version: "7",
      when: expect.any(Number),
      tag: "0103_portal_lookup_rate_limit_rpc",
      breakpoints: true,
    });
    expect(entry!.when).toBeGreaterThan(prev!.when);
  });
});
