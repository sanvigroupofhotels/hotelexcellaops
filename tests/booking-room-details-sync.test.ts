import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { countOccupiedRoomsOnDate } from "@/lib/room-counts";
import { expandStaySlots, groupStayAssignments, groupStayItems, pairStaySlotsToRooms } from "@/lib/stay-segments";

describe("Booking room_details synchronization & HEXB-5F30AF restoration", () => {
  it("aggregates active non-removed booking_items into canonical room_details strings", () => {
    const tenOak = Array.from({ length: 10 }, (_, pos) => ({
      position: pos,
      room_type: "Oak",
      rooms: 1,
      item_status: "Confirmed",
    }));
    expect(summarizeActiveBookingRoomDetails(tenOak)).toBe("Oak × 10");

    // Simulate 9 of 10 rooms marked Removed (only position 6 active — HEXB-5F30AF bug state)
    const oneActive = tenOak.map((item, idx) => ({
      ...item,
      item_status: idx === 6 ? "Confirmed" : "Removed",
    }));
    expect(summarizeActiveBookingRoomDetails(oneActive)).toBe("Oak × 1");

    // Multi-category summary preserves first-seen position ordering
    expect(
      summarizeActiveBookingRoomDetails([
        { position: 0, room_type: "Oak", rooms: 1, item_status: "Checked-In" },
        { position: 1, room_type: "Mapple", rooms: 1, item_status: "Removed" },
        { position: 2, room_type: "Oak", rooms: 1, item_status: "Confirmed" },
        { position: 3, room_type: "Mapple", rooms: 1, item_status: "Confirmed" },
      ]),
    ).toBe("Oak × 2, Mapple × 1");

    // Sunrise Inn example
    expect(
      summarizeActiveBookingRoomDetails([
        { position: 0, room_type: "Deluxe Double", rooms: 2, item_status: "Confirmed" },
        { position: 1, room_type: "Deluxe Single", rooms: 1, item_status: "Confirmed" },
        { position: 2, room_type: "Deluxe Double", rooms: 1, item_status: "Confirmed" },
      ]),
    ).toBe("Deluxe Double × 3, Deluxe Single × 1");

    // All Removed returns null so callers never blank room_details destructively
    expect(
      summarizeActiveBookingRoomDetails([{ position: 0, room_type: "Oak", rooms: 1, item_status: "Removed" }]),
    ).toBeNull();
  });

  it("renders 10 House View slots across 2026-12-16..2026-12-18 once HEXB-5F30AF items are restored", () => {
    const booking: any = {
      id: "0806a014-583d-4601-bf40-1203031a9f50",
      booking_reference: "HEXB-5F30AF",
      status: "Confirmed",
      check_in: "2026-12-16",
      check_out: "2026-12-18",
      room_id: null,
    };

    const brokenItems = Array.from({ length: 10 }, (_, pos) => ({
      id: `item-${pos}`,
      booking_id: booking.id,
      position: pos,
      room_type: "Oak",
      rooms: 1,
      check_in: "2026-12-16",
      check_out: "2026-12-18",
      item_status: pos === 6 ? "Confirmed" : "Removed",
    }));

    expect(expandStaySlots(booking, brokenItems)).toHaveLength(1);

    const restoredItems = brokenItems.map((it) => ({
      ...it,
      item_status: "Confirmed",
      removed_at: null,
      removed_reason: null,
    }));

    const slots = expandStaySlots(booking, restoredItems);
    expect(slots).toHaveLength(10);
    expect(summarizeActiveBookingRoomDetails(restoredItems)).toBe("Oak × 10");

    const paired = pairStaySlotsToRooms(
      booking,
      groupStayItems(restoredItems),
      groupStayAssignments([]),
      [],
    );
    // All 10 unassigned active items appear as virtual placeholders on House View
    expect(paired.unpaired).toHaveLength(10);
    // Assigned count stays 0 until physical rooms are assigned
    expect(
      countOccupiedRoomsOnDate(
        [booking],
        groupStayItems(restoredItems),
        groupStayAssignments([]),
        [],
        "2026-12-16",
      ).occupied.size,
    ).toBe(0);
  });

  it("wires recomputeBookingAmount and syncParent to keep room_details in sync", () => {
    const pricingSyncSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-pricing-sync.ts"), "utf8");
    expect(pricingSyncSrc).toContain("summarizeActiveBookingRoomDetails");
    expect(pricingSyncSrc).toContain("room_details");
    expect(pricingSyncSrc).toContain("syncBookingRoomDetails");

    const opsSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-item-operations-api.ts"), "utf8");
    expect(opsSrc).toContain("syncBookingRoomDetails");
    expect(opsSrc).toContain("recomputeBookingAmount");
    expect(opsSrc).toContain("logItemActivity");
  });

  it("prepares idempotent 0032 restoration & trigger SQL with pg_trigger_depth guard and audit logging", () => {
    const sql32 = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0032_restore_hexb_5f30af_and_room_details_sync_trigger.sql"),
      "utf8",
    );
    expect(sql32).toContain("0806a014-583d-4601-bf40-1203031a9f50");
    expect(sql32).toContain("item_status = 'Confirmed'");
    expect(sql32).toContain("removed_at = NULL");
    expect(sql32).toContain("removed_reason = NULL");
    expect(sql32).toContain("pg_trigger_depth() > 1");
    expect(sql32).toContain("trg_booking_items_sync_room_details");
    expect(sql32).toContain("booking_item_activities");
    expect(sql32).toContain("item_restored");
  });
});
