import { describe, expect, it, vi } from "vitest";
import { resolveAssignmentWindow } from "@/lib/booking-room-assignments-api";
import {
  getFreeRoomsForWindow,
  pickAvailableRoomForStay,
  smartCheckInAllBookings,
} from "@/lib/night-audit-checkin";

describe("Night Audit inline room selection & Smart Check-In All", () => {
  const rooms = [
    { id: "r-101", room_number: "101", room_type: "Deluxe Room", property_id: "the-sunrise-inn", active: true },
    { id: "r-102", room_number: "102", room_type: "Deluxe Room", property_id: "the-sunrise-inn", active: true },
    { id: "r-201", room_number: "201", room_type: "Executive Room", property_id: "the-sunrise-inn", active: true },
    { id: "r-exc", room_number: "105", room_type: "Deluxe Room", property_id: "hotel-excella", active: true },
  ];

  it("1. scopes free rooms to property and excludes occupied/blocked rooms", () => {
    const free = getFreeRoomsForWindow({
      rooms,
      assignments: [
        { room_id: "r-101", start_date: "2026-12-13", end_date: "2026-12-15", ended_reason: null },
      ],
      blocks: [],
      isBlocked: (_b, rid) => rid === "r-201",
      propertyId: "the-sunrise-inn",
      checkIn: "2026-12-13",
      checkOut: "2026-12-14",
    });

    expect(free.map((r) => r.id)).toEqual(["r-102"]);
  });

  it("2. auto-assigns distinct free rooms across multiple bookings and honors inline selection", async () => {
    const assignedCalls: Array<{ bookingId: string; roomId: string; itemId?: string | null }> = [];
    const checkedInIds: string[] = [];

    const summary = await smartCheckInAllBookings(
      {
        bookings: [
          {
            id: "b1",
            booking_reference: "SUN-1",
            guest_name: "Guest A",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
            property_id: "the-sunrise-inn",
          },
          {
            id: "b2",
            booking_reference: "SUN-2",
            guest_name: "Guest B",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
            property_id: "the-sunrise-inn",
          },
        ],
        selectedRoomByBooking: { b1: "r-102" },
        allowOverride: true,
      },
      {
        rooms,
        assignments: [],
        blocks: [],
        isBlocked: () => false,
        listBookingItems: async (id) => [
          {
            id: `item-${id}`,
            room_type: "Deluxe Room",
            assigned_room_id: null,
            item_status: "Confirmed",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
          },
        ],
        addAssignment: async (bookingId, roomId, o) => {
          assignedCalls.push({ bookingId, roomId, itemId: o?.item_id });
        },
        setBookingStatus: async (id) => {
          checkedInIds.push(id);
        },
        logActivity: vi.fn(async () => {}),
      },
    );

    expect(summary.checkedIn.map((c) => c.id)).toEqual(["b1", "b2"]);
    expect(summary.skipped).toEqual([]);
    // b1 got inline selection r-102; b2 automatically got r-101 without colliding with r-102 or r-exc
    expect(assignedCalls).toEqual([
      { bookingId: "b1", roomId: "r-102", itemId: "item-b1" },
      { bookingId: "b2", roomId: "r-101", itemId: "item-b2" },
    ]);
    expect(checkedInIds).toEqual(["b1", "b2"]);
  });

  it("3. skips only the booking without an available matching room and checks in the rest", async () => {
    const summary = await smartCheckInAllBookings(
      {
        bookings: [
          {
            id: "b1",
            booking_reference: "SUN-1",
            guest_name: "Guest A",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
            property_id: "the-sunrise-inn",
          },
          {
            id: "b2",
            booking_reference: "SUN-2",
            guest_name: "Guest B",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
            property_id: "the-sunrise-inn",
          },
        ],
        allowOverride: true,
      },
      {
        rooms: [rooms[0]], // only 1 Deluxe room in Sunrise Inn
        assignments: [],
        blocks: [],
        isBlocked: () => false,
        listBookingItems: async (id) => [
          {
            id: `item-${id}`,
            room_type: "Deluxe Room",
            assigned_room_id: null,
            item_status: "Confirmed",
            check_in: "2026-12-13",
            check_out: "2026-12-14",
          },
        ],
        addAssignment: async () => {},
        setBookingStatus: async () => {},
        logActivity: vi.fn(async () => {}),
      },
    );

    expect(summary.checkedIn.map((c) => c.id)).toEqual(["b1"]);
    expect(summary.skipped).toHaveLength(1);
    expect(summary.skipped[0].id).toBe("b2");
    expect(summary.skipped[0].reason).toMatch(/No free Deluxe Room/i);
    expect(pickAvailableRoomForStay({ freeRooms: [], roomType: "Deluxe Room" })).toBeNull();
  });

  it("4. allows first-time room assignment on overdue arrivals where check_out <= business_date, while still blocking re-assignment after historical occupancy", () => {
    // Overdue booking TSIB-7332E4: check_in 12 Dec, check_out 13 Dec, business_date 13 Dec (or 14 Dec), no priorSegs
    expect(
      resolveAssignmentWindow({
        start_date: "2026-12-12",
        end_date: "2026-12-13",
        business_date: "2026-12-13",
        priorSegs: [],
      }),
    ).toEqual({ start_date: "2026-12-12", end_date: "2026-12-13" });

    // Re-assigning the same room after a prior segment ended at 2026-12-13 still throws
    expect(() =>
      resolveAssignmentWindow({
        start_date: "2026-12-12",
        end_date: "2026-12-13",
        business_date: "2026-12-13",
        priorSegs: [{ end_date: "2026-12-13" }],
      }),
    ).toThrow(/remaining stay window is empty/i);
  });
});
