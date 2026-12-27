import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PARSERS, isInvalidRoomDetailValue } from "@/lib/ota-email-parser";
import { resolveOtaRooms } from "@/lib/ota-import-rules";
import { placeHouseViewChips } from "@/lib/house-view-placement";
import { groupStayAssignments, groupStayItems } from "@/lib/stay-segments";

const root = process.cwd();

describe("OTA room parsing, Unassigned fallback, and House View placement", () => {
  it("prefers Room Name / Room Type over an earlier Room: Adults: 2 line in Hotelzify/custom emails", () => {
    const email = [
      "Booking ID: 909156",
      "Guest Name: Raviraj Sahu",
      "Check-in: 2026-12-31",
      "Check-out: 2027-01-01",
      "Room: Adults: 2",
      "Room Type: Oak Room",
      "Total Guests: 2",
      "Total Amount: ₹2500",
    ].join("\n");

    const hotelzify = PARSERS.hotelzify(email, "Booking Confirmed #909156", {});
    expect(hotelzify.booking?.room_details).toBe("Oak Room");

    const custom = PARSERS.custom(email, "Booking Confirmed #909156", {});
    expect(custom.booking?.room_details).toBe("Oak Room");
  });

  it("rejects guest-count and bare-number values when no valid room label is present", () => {
    expect(isInvalidRoomDetailValue("Adults: 2")).toBe(true);
    expect(isInvalidRoomDetailValue("2 Adults")).toBe(true);
    expect(isInvalidRoomDetailValue("Children: 1")).toBe(true);
    expect(isInvalidRoomDetailValue("2")).toBe(true);
    expect(isInvalidRoomDetailValue("Oak Room")).toBe(false);

    const email = [
      "Booking ID: 909157",
      "Guest Name: Test Guest",
      "Check-in: 2026-12-31",
      "Check-out: 2027-01-01",
      "Room: Adults: 2",
      "Total Guests: 2",
      "Total Amount: ₹2500",
    ].join("\n");

    const parsed = PARSERS.hotelzify(email, "Booking Confirmed #909157", {});
    expect(parsed.booking?.room_details).toBe("");
  });

  it("maps rejected guest-count labels to Unassigned and prevents '2 Adults' from inflating room count to 2", () => {
    expect(resolveOtaRooms("Adults: 2", null, undefined, 2)).toEqual({
      rooms: 1,
      room_type: "Unassigned",
    });
    expect(resolveOtaRooms("2 Adults", null, undefined, 1)).toEqual({
      rooms: 1,
      room_type: "Unassigned",
    });
    expect(resolveOtaRooms("Guests: 3", null, undefined, 1)).toEqual({
      rooms: 1,
      room_type: "Unassigned",
    });
    expect(resolveOtaRooms("2", null, undefined, 2)).toEqual({
      rooms: 1,
      room_type: "Unassigned",
    });
  });

  it("routes unrecognized or Unassigned room types to pendingArrivals instead of placing into Mapple/Oak", () => {
    const rooms = [
      { id: "r1", room_number: "101", room_type: "Oak", floor: 1, active: true },
      { id: "r2", room_number: "106", room_type: "Mapple", floor: 1, active: true },
    ];
    const items = [
      {
        id: "item-1",
        booking_id: "b1",
        room_type: "Adults: 2",
        rooms: 1,
        check_in: "2026-12-31",
        check_out: "2027-01-01",
        status: "Confirmed",
      },
      {
        id: "item-2",
        booking_id: "b2",
        room_type: "Unassigned",
        rooms: 1,
        check_in: "2026-12-31",
        check_out: "2027-01-01",
        status: "Confirmed",
      },
    ];
    const bookings = [
      {
        id: "b1",
        booking_reference: "HEXB-37C361",
        guest_name: "Raviraj Sahu",
        check_in: "2026-12-31",
        check_out: "2027-01-01",
        status: "Confirmed",
        room_details: "Adults: 2 × 1",
        assigned_room_id: null,
        booking_items: [items[0]],
      },
      {
        id: "b2",
        booking_reference: "HEXB-999999",
        guest_name: "Unassigned Guest",
        check_in: "2026-12-31",
        check_out: "2027-01-01",
        status: "Confirmed",
        room_details: "Unassigned × 1",
        assigned_room_id: null,
        booking_items: [items[1]],
      },
    ];

    const placed = placeHouseViewChips({
      bookings: bookings as any,
      itemsByBooking: groupStayItems(items as any),
      assignmentsByBooking: groupStayAssignments([]),
      rooms: rooms as any,
      blocks: [],
      rangeStart: "2026-12-30",
      rangeEndExclusive: "2027-01-03",
      lateFractionByBooking: new Map(),
      outgoingLateSeed: new Map(),
      businessDate: "2026-12-31",
    });

    expect(placed.chipsByRoom.get("r1") ?? []).toHaveLength(0);
    expect(placed.chipsByRoom.get("r2") ?? []).toHaveLength(0);
    expect(placed.pendingArrivals).toHaveLength(2);
    expect(placed.pendingArrivals[0]?.tbaReason).toContain('Unrecognized room type "Adults: 2"');
    expect(placed.pendingArrivals[1]?.tbaReason).toContain("Unassigned");
  });

  it("ensures RoomAssignmentDialog falls back to real categories when nextSlotType is Unassigned", () => {
    const src = fs.readFileSync(
      path.join(root, "src/components/room-assignment-dialog.tsx"),
      "utf8",
    );
    expect(src).toContain('nextSlotType.trim().toLowerCase() !== "unassigned"');
  });
});
