import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildReceptionFoodBookingOptions } from "@/components/kitchen/reception-food-order-dialog";

describe("ReceptionFoodOrderDialog room resolution", () => {
  const rooms = [
    { id: "r101", room_number: "101" },
    { id: "r102", room_number: "102" },
    { id: "r201", room_number: "201" },
    { id: "r305", room_number: "305" },
  ];

  it("resolves single and multi-room checked-in bookings including null item_status", () => {
    const bkRows = [
      { id: "b1", booking_reference: "HEXB-1", guest_name: "Ravi", phone: "9876543210", status: "Checked-In" },
      { id: "b2", booking_reference: "HEXB-2", guest_name: "Priya", phone: "9876543211", status: "Checked-In" },
    ];
    const itemRows = [
      { id: "it1", booking_id: "b1", assigned_room_id: "r201", item_status: null },
      { id: "it2", booking_id: "b2", assigned_room_id: "r101", item_status: "Checked-In" },
      { id: "it3", booking_id: "b2", assigned_room_id: "r102", item_status: "Checked-In" },
      { id: "it4", booking_id: "b2", assigned_room_id: "r305", item_status: "Removed" },
    ];

    const res = buildReceptionFoodBookingOptions(bkRows, itemRows, [], rooms);
    expect(res[0]).toMatchObject({
      id: "b1",
      room_number: "201",
      rooms: [{ itemId: "it1", roomNumber: "201" }],
    });
    expect(res[1]).toMatchObject({
      id: "b2",
      room_number: "101",
      rooms: [
        { itemId: "it2", roomNumber: "101" },
        { itemId: "it3", roomNumber: "102" },
      ],
    });
  });

  it("falls back to open booking_room_assignments when item.assigned_room_id is null", () => {
    const bkRows = [
      { id: "b3", booking_reference: "HEXB-3", guest_name: "Kiran", phone: "9876543212", status: "Checked-In" },
    ];
    const itemRows = [
      { id: "it5", booking_id: "b3", assigned_room_id: null, item_status: "Checked-In" },
    ];
    const assignments = [
      { id: "a1", booking_id: "b3", booking_item_id: "it5", room_id: "r101", ended_reason: "room_change" },
      { id: "a2", booking_id: "b3", booking_item_id: "it5", room_id: "r305", ended_reason: null },
    ];

    const res = buildReceptionFoodBookingOptions(bkRows, itemRows, assignments, rooms);
    expect(res[0]).toMatchObject({
      id: "b3",
      room_number: "305",
      rooms: [{ itemId: "it5", roomNumber: "305" }],
    });
  });

  it("scopes booking_items and booking_room_assignments queries by bookingIds to avoid 1000-row truncation", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/components/kitchen/reception-food-order-dialog.tsx"),
      "utf8",
    );
    expect(src).toContain('.in("booking_id", bookingIds)');
  });
});
