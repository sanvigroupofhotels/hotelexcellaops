import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  queries: [] as Array<{ table: string; eqs: Array<[string, unknown]> }>,
}));

vi.mock("@/context/property-context", () => ({
  DEFAULT_PROPERTY_ID: "hotel-excella",
  getRawActivePropertyIdSnapshot: () => "all",
  resolveConcretePropertyId: (p?: string | null) => (!p || p === "all" ? "hotel-excella" : p),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "u-1" } } }),
    },
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: unknown) => {
          eqs.push([c, v]);
          return chain;
        },
        not: () => chain,
        gte: () => chain,
        lte: () => chain,
        lt: () => chain,
        order: () => chain,
        limit: () => {
          state.queries.push({ table, eqs: [...eqs] });
          return Promise.resolve({ data: [], error: null });
        },
        then: (resolve: any) => {
          state.queries.push({ table, eqs: [...eqs] });
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  },
}));

import { listLaundryQueue } from "@/lib/laundry-queue-api";
import { previewPickup, createBatch } from "@/lib/laundry-batches-api";
import { fetchHkTasksInRange } from "@/lib/reporting/hk-reporting";
import { fetchLaundryQueueBefore } from "@/lib/reporting/laundry-reporting";
import { upsertRoomRate, upsertRateOverride, deleteRateOverride, bulkApplyOverrides } from "@/lib/rates-api";

describe("PR 2 Group View ('all') and fail-closed property checks", () => {
  beforeEach(() => {
    state.queries = [];
  });

  it("never passes literal 'all' to .eq('rooms.property_id', ...) in laundry and reporting queries", async () => {
    await listLaundryQueue("queued", "all");
    await previewPickup("2026-07-02", "all");
    await fetchHkTasksInRange("2026-07-01", "2026-07-02", "all");
    await fetchLaundryQueueBefore("2026-07-02", "all");

    for (const q of state.queries) {
      expect(q.eqs).not.toContainEqual(["rooms.property_id", "all"]);
      expect(q.eqs).not.toContainEqual(["property_id", "all"]);
    }
  });

  it("fails closed on createBatch when property_id is missing or 'all'", async () => {
    await expect(
      createBatch({
        vendor_id: "v-1",
        vendor_name_at_time: "WeWash",
        business_date: "2026-07-02",
        lines: [{ linen_type_id: "l-1", linen_name_at_time: "Sheet", qty_heos_queue: 0, qty_sent: 2 }],
        performer: { id: "s-1", name: "Staff" },
        property_id: "all",
      }),
    ).rejects.toThrow(/specific property/i);
  });

  it("fails closed on rate writes when property_id is missing or 'all'", async () => {
    await expect(
      upsertRoomRate({ room_type: "Oak", default_rate: 2500, weekday_rate: null, weekend_rate: null }, "all"),
    ).rejects.toThrow(/specific property/i);
    await expect(
      upsertRateOverride({ property_id: "all", room_type: "Oak", date: "2026-07-02", rate: 3000 }),
    ).rejects.toThrow(/specific property/i);
    await expect(deleteRateOverride("Oak", "2026-07-02", "all")).rejects.toThrow(/specific property/i);
    await expect(
      bulkApplyOverrides({ property_id: "all", room_type: "Oak", from: "2026-07-01", to: "2026-07-02", rate: 3000 }),
    ).rejects.toThrow(/specific property/i);
  });
});
