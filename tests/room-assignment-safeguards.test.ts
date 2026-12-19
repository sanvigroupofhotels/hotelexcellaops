import { describe, expect, it, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mockDb = vi.hoisted(() => {
  const state = {
    item: null as any,
    openSegs: [] as any[],
    siblings: [] as any[],
    assignments: [] as any[],
    updates: [] as { table: string; patch: any; filters: Record<string, any> }[],
    bookingsEqCalls: [] as { table: string; col: string; val: any }[],
    businessDate: "2026-12-19",
  };

  function makeBuilder(table: string) {
    const filters: Record<string, any> = {};
    let isUpdate = false;
    let updatePatch: any = null;
    const builder: any = {
      select: () => builder,
      update: (patch: any) => {
        isUpdate = true;
        updatePatch = patch;
        return builder;
      },
      insert: () => builder,
      delete: () => builder,
      eq: (col: string, val: any) => {
        filters[col] = val;
        state.bookingsEqCalls.push({ table, col, val });
        return builder;
      },
      neq: () => builder,
      is: (col: string, val: any) => {
        filters[`${col}:is`] = val;
        return builder;
      },
      in: () => builder,
      not: () => builder,
      or: () => builder,
      lt: () => builder,
      lte: () => builder,
      gt: () => builder,
      gte: () => builder,
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        if (table === "booking_items") return { data: state.item, error: null };
        if (table === "bookings") return { data: { property_id: "hotel-excella" }, error: null };
        if (table === "app_settings") return { data: { value: { date: state.businessDate } }, error: null };
        return { data: null, error: null };
      },
      single: async () => ({ data: { id: "new-1" }, error: null }),
      then: (resolve: any) => {
        if (isUpdate) {
          state.updates.push({ table, patch: updatePatch, filters });
          return resolve({ data: [], error: null });
        }
        if (table === "booking_room_assignments") return resolve({ data: state.openSegs, error: null });
        if (table === "booking_items") return resolve({ data: state.siblings, error: null });
        return resolve({ data: [], error: null });
      },
    };
    return builder;
  }

  return {
    state,
    supabase: {
      from: (table: string) => makeBuilder(table),
      auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "desk@excella.in" } } }) },
      rpc: async () => ({ data: null, error: null }),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({ supabase: mockDb.supabase }));
vi.mock("@/lib/db", () => ({ db: () => mockDb.supabase }));
vi.mock("@/lib/night-audit-api", () => ({
  getBusinessDate: vi.fn(async () => mockDb.state.businessDate),
}));
vi.mock("@/lib/hk-checkout-hook", () => ({
  onBookingItemCheckedOut: vi.fn(async () => {}),
  onBookingRoomMoved: vi.fn(async () => {}),
  onBookingCheckedIn: vi.fn(async () => {}),
}));
vi.mock("@/lib/booking-pricing-sync", () => ({
  recomputeBookingAmount: vi.fn(async () => ({ amount: 1000, subtotal: 952, taxes: 48 })),
  syncBookingRoomDetails: vi.fn(async () => "Oak Room × 1"),
}));
vi.mock("@/lib/booking-item-lifecycle", () => ({
  syncBookingStatusFromItems: vi.fn(async () => null),
}));

import { removeBookingItem, removeRoomFromBookingItem } from "@/lib/booking-item-operations-api";
import { rebalanceBookingItemTypes } from "@/lib/booking-room-assignments-api";
import { loadOperationalWindow } from "@/lib/operational-window";
import { listInHouseItems } from "@/lib/in-house";
import { generateContinueServiceTasks } from "@/lib/hk-generator";

describe("room assignment & multi-property safeguards", () => {
  beforeEach(() => {
    mockDb.state.updates = [];
    mockDb.state.bookingsEqCalls = [];
    mockDb.state.businessDate = "2026-12-19";
    mockDb.state.item = {
      id: "item-1",
      booking_id: "b-1",
      assigned_room_id: "room-101",
      item_status: "Confirmed",
      check_in: "2026-12-25",
      check_out: "2026-12-27",
      bookings: { property_id: "hotel-excella" },
    };
    mockDb.state.siblings = [
      { id: "item-1", item_status: "Confirmed" },
      { id: "item-2", item_status: "Confirmed" },
    ];
    mockDb.state.openSegs = [
      {
        id: "seg-future",
        booking_id: "b-1",
        room_id: "room-101",
        start_date: "2026-12-25",
        end_date: "2026-12-27",
      },
    ];
  });

  it("Bug 1: removeBookingItem closes future open assignment segments (ended_reason = 'item_removed')", async () => {
    await removeBookingItem({ itemId: "item-1", reason: "Guest reduced rooms" });
    const segUpdate = mockDb.state.updates.find((u) => u.table === "booking_room_assignments");
    expect(segUpdate).toBeDefined();
    expect(segUpdate?.patch).toEqual({
      end_date: "2026-12-25",
      ended_reason: "item_removed",
    });
    const itemUpdate = mockDb.state.updates.find((u) => u.table === "booking_items");
    expect(itemUpdate?.patch?.item_status).toBe("Removed");
    expect(itemUpdate?.patch?.assigned_room_id).toBeNull();
  });

  it("Bug 2: removeRoomFromBookingItem blocks unassign on Checked-In and Checked-Out items", async () => {
    mockDb.state.item.item_status = "Checked-In";
    await expect(
      removeRoomFromBookingItem({ itemId: "item-1", assignmentId: "seg-1" }),
    ).rejects.toThrow("Cannot unassign a room from a checked-in or checked-out stay");

    mockDb.state.item.item_status = "Checked-Out";
    await expect(
      removeRoomFromBookingItem({ itemId: "item-1", assignmentId: "seg-1" }),
    ).rejects.toThrow("Cannot unassign a room from a checked-in or checked-out stay");
  });

  it("Bug 3: rebalanceBookingItemTypes skips Removed, Cancelled, and Checked-Out items", async () => {
    await rebalanceBookingItemTypes(
      "b-1",
      { "Deluxe Room": 1 },
      [
        { id: "it-removed", room_type: "Oak Room", rooms: 1, position: 0, subtotal: 1000, item_status: "Removed" } as any,
        { id: "it-live", room_type: "Oak Room", rooms: 1, position: 1, subtotal: 1000, item_status: "Confirmed" } as any,
      ],
    );
    const updatedIds = mockDb.state.updates
      .filter((u) => u.table === "booking_items")
      .map((u) => u.filters.id);
    expect(updatedIds).toEqual(["it-live"]);
  });

  it("Bug 4 & 5: Booking Detail handles Day-Use activeAssignments and selected[it.id] for bulk checkout", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(src).toContain("const isDayUse = b.check_in === b.check_out;");
    expect(src).toContain("if (isDayUse) return a.start_date === b.check_in;");
    expect(src).toContain("selected[it.id] && nightsRemaining");
    expect(src).not.toContain("selectedItems.includes(it.id)");
  });

  it("Bug 8: Edit Booking excludes Removed and Cancelled items from form initialization", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id_.edit.tsx"),
      "utf8",
    );
    expect(src).toContain('it.item_status !== "Removed" && it.item_status !== "Cancelled"');
  });

  it("Bug 10: loadOperationalWindow and listInHouseItems never query .eq('property_id', 'all')", async () => {
    await loadOperationalWindow("2026-12-15", "2026-12-22", "all");
    await listInHouseItems("all", mockDb.supabase as any);
    const allFilters = mockDb.state.bookingsEqCalls.filter((c) => c.val === "all");
    expect(allFilters).toHaveLength(0);
  });

  it("Bug 12: generateContinueServiceTasks filters bookings by propertyId when provided", async () => {
    await generateContinueServiceTasks("2026-12-19", "hotel-the-sunrise-inn");
    expect(mockDb.state.bookingsEqCalls).toContainEqual({
      table: "bookings",
      col: "property_id",
      val: "hotel-the-sunrise-inn",
    });
  });
});
