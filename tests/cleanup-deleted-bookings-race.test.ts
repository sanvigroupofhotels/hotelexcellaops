import { describe, expect, it } from "vitest";
import { purgeExpiredDeletedBookings } from "@/routes/api/public/cleanup-deleted-bookings";

describe("Recycle Bin Purge Race Condition Guardrail", () => {
  it("re-verifies deleted_at IS NOT NULL and deleted_at < cutoffIso inside the DELETE query", async () => {
    const calls: string[] = [];
    const mockDb = {
      from(table: string) {
        expect(table).toBe("bookings");
        return {
          select() {
            return {
              not() {
                return {
                  lt: async () => ({
                    data: [
                      { id: "b-expired", booking_reference: "HEXB-1" },
                      { id: "b-restored-midflight", booking_reference: "HEXB-2" },
                    ],
                    error: null,
                  }),
                };
              },
            };
          },
          delete() {
            calls.push("delete");
            return {
              in(_col: string, ids: string[]) {
                expect(ids).toEqual(["b-expired", "b-restored-midflight"]);
                return {
                  not(col: string, op: string, val: null) {
                    calls.push(`not:${col}:${op}:${val}`);
                    return {
                      lt(ltCol: string, ltVal: string) {
                        calls.push(`lt:${ltCol}:${Boolean(ltVal)}`);
                        return {
                          select: async () => ({
                            // Simulate b-restored-midflight having been restored before DELETE ran
                            data: [{ id: "b-expired" }],
                            error: null,
                          }),
                        };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      },
    };

    const res = await purgeExpiredDeletedBookings(mockDb, Date.UTC(2026, 11, 19), 45);
    expect(calls).toEqual(["delete", "not:deleted_at:is:null", "lt:deleted_at:true"]);
    expect(res.purged_bookings).toBe(1);
    expect(res.purged_ids).toEqual(["b-expired"]);
  });
});
