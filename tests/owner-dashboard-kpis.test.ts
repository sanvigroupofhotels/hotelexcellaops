import { describe, expect, it } from "vitest";
import { executeOwnerDashboardKpis } from "@/lib/owner-dashboard.functions";

describe("Owner Dashboard KPIs pagination, deleted_at, and IST boundaries (DEF-RISK-003)", () => {
  it("rejects non-admin/non-owner callers", async () => {
    const supabase = {
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "fo_staff" }], error: null }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    await expect(
      executeOwnerDashboardKpis(supabase, "u-fo", {
        range_start: "2026-12-27",
        range_end: "2026-12-27",
        property_id: "hotel-excella",
      }),
    ).rejects.toThrow(/Forbidden/);
  });

  it("paginates beyond 1,000 rows, filters deleted_at, and uses +05:30 IST boundaries", async () => {
    const recorded: Record<
      string,
      { isNulls: Array<[string, unknown]>; gtes: Array<[string, unknown]>; ltes: Array<[string, unknown]>; ranges: Array<[number, number]> }
    > = {};

    const cashRows = Array.from({ length: 1200 }, (_, i) => ({
      id: `cash-${i}`,
      kind: "collection",
      amount: 10,
    }));

    const supabase = {
      from: (table: string) => {
        if (!recorded[table]) recorded[table] = { isNulls: [], gtes: [], ltes: [], ranges: [] };
        const state = {
          isNulls: [] as Array<[string, unknown]>,
          gtes: [] as Array<[string, unknown]>,
          ltes: [] as Array<[string, unknown]>,
          range: null as [number, number] | null,
        };

        const builder: any = {
          select: () => builder,
          eq: () => builder,
          not: () => builder,
          in: () => builder,
          lt: () => builder,
          gt: () => builder,
          order: () => builder,
          is: (col: string, val: unknown) => {
            state.isNulls.push([col, val]);
            recorded[table].isNulls.push([col, val]);
            return builder;
          },
          gte: (col: string, val: unknown) => {
            state.gtes.push([col, val]);
            recorded[table].gtes.push([col, val]);
            return builder;
          },
          lte: (col: string, val: unknown) => {
            state.ltes.push([col, val]);
            recorded[table].ltes.push([col, val]);
            return builder;
          },
          maybeSingle: async () => ({
            data: table === "app_settings" ? { value: "2026-12-27" } : null,
            error: null,
          }),
          range: (from: number, to: number) => {
            state.range = [from, to];
            recorded[table].ranges.push([from, to]);
            return builder;
          },
          then: (resolve: (v: unknown) => void) => {
            if (table === "user_roles") {
              resolve({ data: [{ role: "owner" }], error: null });
              return;
            }
            if (state.range) {
              const [from, to] = state.range;
              if (table === "cash_transactions") {
                resolve({ data: cashRows.slice(from, to + 1), error: null });
                return;
              }
              if (table === "rooms" && from === 0) {
                resolve({ data: [{ id: "r1", room_type: "Deluxe", active: true }], error: null });
                return;
              }
              if (table === "booking_payments" && from === 0) {
                resolve({ data: [{ amount: 500, is_refund: false }], error: null });
                return;
              }
              if (table === "booking_charges" && from === 0) {
                resolve({ data: [{ amount: 100 }], error: null });
                return;
              }
            }
            resolve({ data: [], error: null });
          },
        };
        return builder;
      },
    };

    const res = await executeOwnerDashboardKpis(supabase, "u-owner", {
      range_start: "2026-12-27",
      range_end: "2026-12-27",
      property_id: "hotel-excella",
    });

    // 1,200 cash rows require 3 pages: 0..499, 500..999, 1000..1499
    expect(recorded.cash_transactions.ranges).toEqual([
      [0, 499],
      [500, 999],
      [1000, 1499],
    ]);
    expect(res.kpis.cash_balance).toBe(12000);
    expect(res.kpis.collections).toBe(500);
    expect(res.kpis.total_revenue).toBe(100);

    // deleted_at filters present across bookings and inner-joined tables
    expect(recorded.bookings.isNulls).toContainEqual(["deleted_at", null]);
    expect(recorded.booking_items.isNulls).toContainEqual(["bookings.deleted_at", null]);
    expect(recorded.booking_payments.isNulls).toContainEqual(["bookings.deleted_at", null]);
    expect(recorded.booking_charges.isNulls).toContainEqual(["bookings.deleted_at", null]);

    // +05:30 IST boundaries enforced on booking_payments and booking_charges
    expect(recorded.booking_payments.gtes).toContainEqual(["occurred_at", "2026-12-27T00:00:00+05:30"]);
    expect(recorded.booking_payments.ltes).toContainEqual(["occurred_at", "2026-12-27T23:59:59.999+05:30"]);
    expect(recorded.booking_charges.gtes).toContainEqual(["occurred_at", "2026-12-27T00:00:00+05:30"]);
    expect(recorded.booking_charges.ltes).toContainEqual(["occurred_at", "2026-12-27T23:59:59.999+05:30"]);
  });
});
