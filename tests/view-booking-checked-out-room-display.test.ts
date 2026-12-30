import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  pickLastStayedAssignment,
  resolveItemRoomDisplay,
} from "@/lib/booking-room-assignments-api";

const root = resolve(process.cwd());

const ROOMS = [
  { id: "room-101", room_number: "101", room_type: "Oak" },
  { id: "room-201", room_number: "201", room_type: "Oak" },
  { id: "room-301", room_number: "301", room_type: "Mapple" },
];

describe("View Booking & Timeline — Checked-Out Room Display", () => {
  it("resolves stayed room for single-room Checked-Out item with assigned_room_id = null and hides Unassigned", () => {
    const item = { id: "it-1", item_status: "Checked-Out", assigned_room_id: null, room_type: "Oak" };
    const assignments = [
      {
        id: "seg-1",
        item_id: "it-1",
        room_id: "room-201",
        start_date: "2026-12-28",
        end_date: "2026-12-30",
        ended_reason: "item_check_out",
        created_at: "2026-12-28T08:00:00Z",
      },
    ];

    const res = resolveItemRoomDisplay({
      item,
      activeAssignment: undefined,
      assignments,
      rooms: ROOMS,
    });

    expect(res.hasRoom).toBe(false);
    expect(res.displayRoom?.room_number).toBe("201");
    expect(res.hasDisplayRoom).toBe(true);
    expect(res.isStayedHistoryRoom).toBe(true);
    expect(res.showUnassignedWarning).toBe(false);
    expect(res.history).toHaveLength(1);
  });

  it("handles mixed multi-room booking: checked-out room shows stayed room while in-house room keeps live hasRoom actions", () => {
    const checkedOutItem = { id: "it-1", item_status: "Checked-Out", assigned_room_id: null, room_type: "Oak" };
    const inHouseItem = { id: "it-2", item_status: "Checked-In", assigned_room_id: "room-301", room_type: "Mapple" };
    const assignments = [
      {
        id: "seg-1",
        item_id: "it-1",
        room_id: "room-201",
        start_date: "2026-12-28",
        end_date: "2026-12-29",
        ended_reason: "booking_check_out",
        created_at: "2026-12-28T08:00:00Z",
      },
      {
        id: "seg-2",
        item_id: "it-2",
        room_id: "room-301",
        start_date: "2026-12-28",
        end_date: "2026-12-31",
        ended_reason: null,
        created_at: "2026-12-28T08:00:00Z",
      },
    ];

    const outRes = resolveItemRoomDisplay({
      item: checkedOutItem,
      activeAssignment: undefined,
      assignments,
      rooms: ROOMS,
    });
    expect(outRes.hasRoom).toBe(false);
    expect(outRes.displayRoom?.room_number).toBe("201");
    expect(outRes.showUnassignedWarning).toBe(false);

    const inRes = resolveItemRoomDisplay({
      item: inHouseItem,
      activeAssignment: assignments[1],
      assignments,
      rooms: ROOMS,
    });
    expect(inRes.hasRoom).toBe(true);
    expect(inRes.displayRoom?.room_number).toBe("301");
    expect(inRes.isStayedHistoryRoom).toBe(false);
    expect(inRes.showUnassignedWarning).toBe(false);
  });

  it("prefers item_check_out / booking_check_out over room_change after a mid-stay room move, and falls back cleanly", () => {
    const picked = pickLastStayedAssignment([
      {
        id: "seg-old",
        room_id: "room-101",
        ended_reason: "room_change",
        end_date: "2026-12-29",
        created_at: "2026-12-28T08:00:00Z",
      },
      {
        id: "seg-final",
        room_id: "room-201",
        ended_reason: "item_check_out",
        end_date: "2026-12-30",
        created_at: "2026-12-29T08:00:00Z",
      },
    ]);
    expect(picked?.room_id).toBe("room-201");

    const fallback = pickLastStayedAssignment([
      { id: "a", room_id: "room-101", ended_reason: null, end_date: "2026-12-29", created_at: "2026-12-28T08:00:00Z" },
      { id: "b", room_id: "room-301", ended_reason: null, end_date: "2026-12-30", created_at: "2026-12-29T08:00:00Z" },
    ]);
    expect(fallback?.room_id).toBe("room-301");

    expect(pickLastStayedAssignment([])).toBeNull();
  });

  it("shows Unassigned warning for upcoming unassigned items, and hides it for Cancelled / No-Show items", () => {
    const upcoming = resolveItemRoomDisplay({
      item: { id: "it-up", item_status: "Confirmed", assigned_room_id: null, room_type: "Oak" },
      activeAssignment: undefined,
      assignments: [],
      rooms: ROOMS,
    });
    expect(upcoming.displayRoom).toBeNull();
    expect(upcoming.hasDisplayRoom).toBe(false);
    expect(upcoming.showUnassignedWarning).toBe(true);

    for (const status of ["Cancelled", "No-Show"]) {
      const res = resolveItemRoomDisplay({
        item: { id: `it-${status}`, item_status: status, assigned_room_id: null, room_type: "Oak" },
        activeAssignment: undefined,
        assignments: [],
        rooms: ROOMS,
      });
      expect(res.displayRoom).toBeNull();
      expect(res.showUnassignedWarning).toBe(false);
    }
  });

  it("wires assignments into BookingItemTimeline and resolveItemRoomDisplay into RoomManagementGrid", () => {
    const timelineSrc = readFileSync(
      resolve(root, "src/components/booking-item-timeline.tsx"),
      "utf8",
    );
    expect(timelineSrc).toContain("assignments?: any[]");
    expect(timelineSrc).toContain("pickLastStayedAssignment(");

    const bookingDetailSrc = readFileSync(
      resolve(root, "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bookingDetailSrc).toContain("assignments={assignments as any[]}");
    expect(bookingDetailSrc).toContain("resolveItemRoomDisplay({");
  });
});
