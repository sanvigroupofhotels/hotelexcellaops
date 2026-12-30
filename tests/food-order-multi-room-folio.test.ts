import { describe, expect, it } from "vitest";
import { buildFolioLinkRoomOptions } from "@/components/food-order-notification-actions";

describe("Food Order Multi-Room Folio Linking", () => {
  it("expands a 10-room booking into all 10 selectable room options with exact item_id", () => {
    const rooms = Array.from({ length: 10 }, (_, idx) => ({
      id: `room-${idx + 1}`,
      room_number: String(101 + idx),
    }));
    const bkRows = [
      { id: "bk-1", booking_reference: "HEXB-MULTI", guest_name: "Corporate Group", status: "Checked-In" },
    ];
    const itemRows = Array.from({ length: 10 }, (_, idx) => ({
      id: `item-${idx + 1}`,
      booking_id: "bk-1",
      assigned_room_id: `room-${idx + 1}`,
      item_status: "Checked-In",
    }));

    const options = buildFolioLinkRoomOptions(bkRows, itemRows, [], rooms);
    expect(options).toHaveLength(10);
    expect(options.map((o) => o.room_number)).toEqual([
      "101", "102", "103", "104", "105", "106", "107", "108", "109", "110",
    ]);
    expect(options[6]).toMatchObject({
      key: "bk-1:item-7",
      id: "bk-1",
      item_id: "item-7",
      room_number: "107",
    });
  });

  it("uses open booking_room_assignments and excludes closed segments and Checked-Out/Cancelled items", () => {
    const rooms = [
      { id: "r1", room_number: "101" },
      { id: "r2", room_number: "102" },
      { id: "r3", room_number: "103" },
    ];
    const bkRows = [
      { id: "bk-2", booking_reference: "HEXB-2", guest_name: "Rama", status: "Checked-In" },
      { id: "bk-3", booking_reference: "HEXB-3", guest_name: "Unassigned Guest", status: "Confirmed" },
    ];
    const itemRows = [
      { id: "it-1", booking_id: "bk-2", assigned_room_id: "r1", item_status: "Checked-In" },
      { id: "it-2", booking_id: "bk-2", assigned_room_id: null, item_status: "Checked-In" },
      { id: "it-3", booking_id: "bk-2", assigned_room_id: "r3", item_status: "Checked-Out" },
    ];
    const assignments = [
      { id: "a1", booking_id: "bk-2", item_id: "it-2", room_id: "r2", ended_reason: null },
      { id: "a2", booking_id: "bk-2", item_id: "it-1", room_id: "r3", ended_reason: "room_change" },
    ];

    const options = buildFolioLinkRoomOptions(bkRows, itemRows, assignments, rooms);
    expect(options.map((o) => `${o.booking_reference}:${o.room_number ?? "Unassigned"}:${o.item_id ?? "none"}`)).toEqual([
      "HEXB-2:101:it-1",
      "HEXB-2:102:it-2",
      "HEXB-3:Unassigned:none",
    ]);
  });
});
