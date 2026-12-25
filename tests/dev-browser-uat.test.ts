import { describe, it, expect } from "vitest";
import {
  assertSupabaseOk,
  buildFixtureSpec,
  runCleanup,
} from "../scripts/dev-browser-uat.mjs";

describe("dev-browser-uat helpers & cleanup safety", () => {
  it("buildFixtureSpec uses QA_<MODULE>_<TESTCASE>_<RUNID> and relative dates", () => {
    const fixedDate = new Date("2026-12-25T10:00:00Z");
    const spec = buildFixtureSpec("998877", fixedDate);

    expect(spec.checkIn).toBe("2026-12-25");
    expect(spec.checkOut).toBe("2026-12-27");
    expect(spec.booking1Guest).toBe("QA_MOD01_TC009_998877");
    expect(spec.booking2Guest).toBe("QA_MOD02_TC006_998877");
    expect(spec.prop1Name).toContain("QA_MOD01_TC009_998877");
    expect(spec.room1Number).toContain("QA_MOD01_TC009_998877");
  });

  it("assertSupabaseOk throws immediately when Supabase returns an error", () => {
    expect(() =>
      assertSupabaseOk({ data: null, error: { message: "insert rejected" } }, "bookings.insert"),
    ).toThrow("bookings.insert: insert rejected");

    expect(assertSupabaseOk({ data: { id: "1" }, error: null }, "bookings.insert")).toEqual({
      id: "1",
    });
  });

  it("runCleanup deletes activity_log strictly by tracked property IDs and asserts baseline count", async () => {
    const calls = [];
    const sb = {
      from: (table) => ({
        delete: () => ({
          in: async (col, vals) => {
            calls.push({ op: "delete", table, col, vals });
            return { error: null };
          },
        }),
        select: () => ({
          in: async () => ({ count: 0, error: null }),
          then: (resolve) => resolve({ count: 8, error: null }),
        }),
      }),
      auth: {
        admin: {
          deleteUser: async (uid) => {
            calls.push({ op: "deleteUser", uid });
            return { error: null };
          },
        },
      },
    };

    await runCleanup(
      sb,
      {
        authUsers: ["u1"],
        userRoles: ["ur1"],
        bookings: ["b1"],
        bookingItems: ["bi1"],
        bookingRoomAssignments: ["bra1"],
        customers: ["c1"],
        rooms: ["r1"],
        properties: ["qa-mod01-tc009-123-1"],
      },
      8,
    );

    const activityCall = calls.find((c) => c.table === "activity_log");
    expect(activityCall).toEqual({
      op: "delete",
      table: "activity_log",
      col: "property_key",
      vals: ["qa-mod01-tc009-123-1"],
    });
  });

  it("runCleanup throws if delete fails, rows remain, or booking_payment_activities count shifts", async () => {
    const makeSb = ({ deleteErr = null, remainingCount = 0, bpaAfter = 8 } = {}) => ({
      from: (table) => ({
        delete: () => ({
          in: async () => ({ error: table === "rooms" ? deleteErr : null }),
        }),
        select: () => ({
          in: async () => ({ count: remainingCount, error: null }),
          then: (resolve) => resolve({ count: bpaAfter, error: null }),
        }),
      }),
      auth: {
        admin: { deleteUser: async () => ({ error: null }) },
      },
    });

    const registry = {
      authUsers: [],
      userRoles: [],
      bookings: [],
      bookingItems: [],
      bookingRoomAssignments: [],
      customers: [],
      rooms: ["r1"],
      properties: ["p1"],
    };

    await expect(
      runCleanup(makeSb({ deleteErr: { message: "fk violation" } }), registry, 8),
    ).rejects.toThrow("rooms delete failed: fk violation");

    await expect(
      runCleanup(makeSb({ remainingCount: 1 }), registry, 8),
    ).rejects.toThrow("cleanup incomplete: 1 tracked rows remain");

    await expect(
      runCleanup(makeSb({ bpaAfter: 9 }), registry, 8),
    ).rejects.toThrow("booking_payment_activities count changed: baseline=8, after=9");
  });
});
