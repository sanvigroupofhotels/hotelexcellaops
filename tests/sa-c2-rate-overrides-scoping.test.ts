import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const filters: Array<[string, string, unknown]> = [];
const upsertCalls: Array<{ payload: any; opts: any }> = [];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
    },
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        delete: () => chain,
        eq: (k: string, v: unknown) => {
          filters.push([table, k, v]);
          return chain;
        },
        gte: () => chain,
        lte: () => chain,
        in: () => chain,
        order: () => Promise.resolve({ data: [], error: null }),
        then: (resolve: any, reject: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
        upsert: (payload: any, opts: any) => {
          upsertCalls.push({ payload, opts });
          return Promise.resolve({ error: null });
        },
      };
      return chain;
    },
  },
}));

import {
  bulkApplyOverrides,
  deleteRateOverride,
  listRateOverrides,
  upsertRateOverride,
} from "@/lib/rates-api";

describe("SA-C2 — rate_overrides property_id scoping", () => {
  beforeEach(() => {
    filters.length = 0;
    upsertCalls.length = 0;
  });

  it("filters listRateOverrides by property_id (and omits filter for 'all')", async () => {
    await listRateOverrides({ from: "2026-12-01", to: "2026-12-31", propertyId: "hotel-the-sunrise-inn" });
    expect(filters).toContainEqual(["rate_overrides", "property_id", "hotel-the-sunrise-inn"]);

    filters.length = 0;
    await listRateOverrides({ from: "2026-12-01", to: "2026-12-31", propertyId: "all" });
    expect(filters.some(([, k]) => k === "property_id")).toBe(false);
  });

  it("upserts single overrides with property_id and composite conflict key", async () => {
    await upsertRateOverride({
      property_id: "hotel-the-sunrise-inn",
      room_type: "Deluxe",
      date: "2026-12-20",
      rate: 3500,
    });
    expect(upsertCalls).toHaveLength(1);
    expect(upsertCalls[0].payload.property_id).toBe("hotel-the-sunrise-inn");
    expect(upsertCalls[0].opts).toEqual({ onConflict: "property_id,room_type,date" });
  });

  it("scopes deleteRateOverride by property_id", async () => {
    await deleteRateOverride("Deluxe", "2026-12-20", "hotel-the-sunrise-inn");
    expect(filters).toContainEqual(["rate_overrides", "property_id", "hotel-the-sunrise-inn"]);
    expect(filters).toContainEqual(["rate_overrides", "room_type", "Deluxe"]);
    expect(filters).toContainEqual(["rate_overrides", "date", "2026-12-20"]);
  });

  it("bulkApplyOverrides writes property_id on every row and uses composite conflict key", async () => {
    await bulkApplyOverrides({
      property_id: "hotel-the-sunrise-inn",
      room_type: "Deluxe",
      from: "2026-12-20",
      to: "2026-12-21",
      rate: 3800,
    });
    expect(upsertCalls).toHaveLength(1);
    expect(upsertCalls[0].payload).toHaveLength(2);
    expect(upsertCalls[0].payload.every((r: any) => r.property_id === "hotel-the-sunrise-inn")).toBe(true);
    expect(upsertCalls[0].opts).toEqual({ onConflict: "property_id,room_type,date" });
  });

  it("wires propertyId in use-resolved-rate.ts and rates.tsx", () => {
    const hookSrc = readFileSync(path.resolve(process.cwd(), "src/hooks/use-resolved-rate.ts"), "utf8");
    const ratesSrc = readFileSync(path.resolve(process.cwd(), "src/routes/_authenticated/rates.tsx"), "utf8");
    expect(hookSrc).toContain('queryKey: ["rate-overrides", propertyId, check_in, check_out]');
    expect(hookSrc).toContain("listRateOverrides({ from: check_in, to: check_out, propertyId })");
    expect(ratesSrc).toContain("listRateOverrides({ from: monthStart, to: monthEnd, room_types: typeNames, propertyId })");
    expect(ratesSrc).toContain("bulkApplyOverrides({ property_id: propertyId,");
    expect(ratesSrc).toContain("upsertRateOverride({ property_id: propertyId,");
    expect(ratesSrc).toContain("deleteRateOverride(cell.room_type, cell.date, propertyId)");
  });
});
