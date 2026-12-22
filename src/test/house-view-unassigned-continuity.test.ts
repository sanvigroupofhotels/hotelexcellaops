import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  placeHouseViewChips,
  resolveHouseViewChipRoomLabel,
} from "@/lib/house-view-placement";
import type { StayItemLike, StayRoomLike } from "@/lib/stay-segments";

const rooms: StayRoomLike[] = [
  { id: "r101", room_number: "101", room_type: "Oak Room" },
  { id: "r102", room_number: "102", room_type: "Oak Room" },
  { id: "r103", room_number: "103", room_type: "Oak Room" },
];

describe("BookingPopover unassigned room label", () => {
  it("returns the assigned Room number for Checked-In and completed stays", () => {
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Checked-In" }, rooms),
    ).toBe("Room 101");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", _itemStatus: "Checked-In", status: "Confirmed" }, rooms),
    ).toBe("Room 101");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Checked-Out" }, rooms),
    ).toBe("Room 101");
    expect(
      resolveHouseViewChipRoomLabel({ assigned_room_id: "r102", status: "Stay Completed" }, rooms),
    ).toBe("Room 102");
  });

  it("returns Unassigned for non-checked-in stays even when room_id is populated and _virtual is false", () => {
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Confirmed", _virtual: false }, rooms),
    ).toBe("Unassigned");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Advance Paid" }, rooms),
    ).toBe("Unassigned");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Full Paid" }, rooms),
    ).toBe("Unassigned");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "r101", status: "Pending" }, rooms),
    ).toBe("Unassigned");
  });

  it("falls back to Unassigned when Checked-In has a missing or unknown room_id", () => {
    expect(
      resolveHouseViewChipRoomLabel({ room_id: null, status: "Checked-In" }, rooms),
    ).toBe("Unassigned");
    expect(
      resolveHouseViewChipRoomLabel({ room_id: "unknown-room", status: "Checked-In" }, rooms),
    ).toBe("Unassigned");
  });

  it("wires resolveHouseViewChipRoomLabel into BookingPopover in house-view.tsx", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(src).toContain("resolveHouseViewChipRoomLabel(b, rooms)");
    expect(src).toContain('<Field label="Room" value={roomLabel} />');
  });
});

describe("placeHouseViewChips multi-day unassigned room continuity", () => {
  it("keeps fragmented multi-night unassigned items (HEXB-CBA764 pattern) on the same continuous room rows without day-to-day splitting", () => {
    // Room 101 is occupied on Dec 23-24 by another assigned booking,
    // while Rooms 102 and 103 are free across the entire Dec 22-24 span.
    const blockerBooking = {
      id: "bk-blocker",
      booking_reference: "HEXB-BLK1",
      guest_name: "Blocker Guest",
      status: "Confirmed",
      check_in: "2026-12-23",
      check_out: "2026-12-24",
      adults: 2,
      children: 0,
    };
    const cbaBooking = {
      id: "bk-cba",
      booking_reference: "HEXB-CBA764",
      guest_name: "Multi Night Guest",
      status: "Confirmed",
      check_in: "2026-12-22",
      check_out: "2026-12-24",
      adults: 4,
      children: 0,
    };

    const itemsByBooking = new Map<string, StayItemLike[]>([
      [
        "bk-blocker",
        [
          {
            id: "it-blk",
            booking_id: "bk-blocker",
            room_type: "Oak Room",
            rooms: 1,
            check_in: "2026-12-23",
            check_out: "2026-12-24",
            assigned_room_id: "r101",
            item_status: "Confirmed",
          },
        ],
      ],
      [
        "bk-cba",
        [
          {
            id: "it-1",
            booking_id: "bk-cba",
            room_type: "Oak Room",
            rooms: 1,
            check_in: "2026-12-22",
            check_out: "2026-12-23",
            assigned_room_id: null,
            item_status: "Confirmed",
          },
          {
            id: "it-2",
            booking_id: "bk-cba",
            room_type: "Oak Room",
            rooms: 1,
            check_in: "2026-12-22",
            check_out: "2026-12-23",
            assigned_room_id: null,
            item_status: "Confirmed",
          },
          {
            id: "it-3",
            booking_id: "bk-cba",
            room_type: "Oak Room",
            rooms: 1,
            check_in: "2026-12-23",
            check_out: "2026-12-24",
            assigned_room_id: null,
            item_status: "Confirmed",
          },
          {
            id: "it-4",
            booking_id: "bk-cba",
            room_type: "Oak Room",
            rooms: 1,
            check_in: "2026-12-23",
            check_out: "2026-12-24",
            assigned_room_id: null,
            item_status: "Confirmed",
          },
        ],
      ],
    ]);

    const res = placeHouseViewChips({
      bookings: [blockerBooking, cbaBooking],
      itemsByBooking,
      assignmentsByBooking: new Map(),
      rooms,
      blocks: [],
      rangeStart: "2026-12-22",
      rangeEndExclusive: "2026-12-25",
      lateFractionByBooking: new Map(),
      outgoingLateSeed: new Map(),
      businessDate: "2026-12-22",
    });

    // Room 101 must only have the blocker (no Dec 22 fragment of HEXB-CBA764!)
    const r101Chips = res.byRoom.get("r101") ?? [];
    expect(r101Chips.map((c) => c.id)).toEqual(["bk-blocker"]);

    // Rooms 102 and 103 must each hold 2 consecutive nights of HEXB-CBA764 continuously
    const r102Chips = (res.byRoom.get("r102") ?? []).filter((c) => c.id === "bk-cba");
    const r103Chips = (res.byRoom.get("r103") ?? []).filter((c) => c.id === "bk-cba");
    expect(r102Chips.map((c) => `${c.check_in}->${c.check_out}`)).toEqual([
      "2026-12-22->2026-12-23",
      "2026-12-23->2026-12-24",
    ]);
    expect(r103Chips.map((c) => `${c.check_in}->${c.check_out}`)).toEqual([
      "2026-12-22->2026-12-23",
      "2026-12-23->2026-12-24",
    ]);
    expect(r102Chips.every((c) => c._virtual === true)).toBe(true);
    expect(r103Chips.every((c) => c._virtual === true)).toBe(true);
    expect(res.pendingArrivals).toHaveLength(0);
  });

  it("auto-adjusts shorter unassigned stays around multi-day unassigned stays and never splits a multi-day stay across rooms", () => {
    // 2 rooms: r101 is occupied on Dec 23-24; r102 is occupied on Dec 22-23? No:
    // Scenario A: r101 occupied Dec 23-24; r102 free Dec 22-24.
    // A 1-night unassigned booking (Dec 22-23) AND a 2-night unassigned booking (Dec 22-24) arrive.
    // The 2-night booking must get r102 continuously and the 1-night booking adjusts to r101.
    const twoRooms = rooms.slice(0, 2);
    const blocker = {
      id: "bk-b1",
      booking_reference: "HEXB-B1",
      guest_name: "Blocker",
      status: "Confirmed",
      check_in: "2026-12-23",
      check_out: "2026-12-24",
    };
    const oneNight = {
      id: "bk-1n",
      booking_reference: "HEXB-1N",
      guest_name: "One Night",
      status: "Confirmed",
      check_in: "2026-12-22",
      check_out: "2026-12-23",
    };
    const twoNight = {
      id: "bk-2n",
      booking_reference: "HEXB-2N",
      guest_name: "Two Night",
      status: "Confirmed",
      check_in: "2026-12-22",
      check_out: "2026-12-24",
    };
    const itemsA = new Map<string, StayItemLike[]>([
      ["bk-b1", [{ id: "ib1", booking_id: "bk-b1", room_type: "Oak Room", rooms: 1, check_in: "2026-12-23", check_out: "2026-12-24", assigned_room_id: "r101", item_status: "Confirmed" }]],
      ["bk-1n", [{ id: "i1n", booking_id: "bk-1n", room_type: "Oak Room", rooms: 1, check_in: "2026-12-22", check_out: "2026-12-23", assigned_room_id: null, item_status: "Confirmed" }]],
      ["bk-2n", [{ id: "i2n", booking_id: "bk-2n", room_type: "Oak Room", rooms: 1, check_in: "2026-12-22", check_out: "2026-12-24", assigned_room_id: null, item_status: "Confirmed" }]],
    ]);
    const resA = placeHouseViewChips({
      bookings: [blocker, oneNight, twoNight],
      itemsByBooking: itemsA,
      assignmentsByBooking: new Map(),
      rooms: twoRooms,
      blocks: [],
      rangeStart: "2026-12-22",
      rangeEndExclusive: "2026-12-25",
      lateFractionByBooking: new Map(),
      outgoingLateSeed: new Map(),
      businessDate: "2026-12-22",
    });
    expect((resA.byRoom.get("r102") ?? []).map((c) => c.id)).toEqual(["bk-2n"]);
    expect((resA.byRoom.get("r101") ?? []).map((c) => c.id)).toContain("bk-1n");
    expect(resA.pendingArrivals).toHaveLength(0);

    // Scenario B: No continuous room exists (r101 busy Dec 23-24, r102 busy Dec 22-23).
    // Fragmented 2-night booking must NOT split across r101 (Dec 22) and r102 (Dec 23); it goes to pendingArrivals.
    const blocker2 = {
      id: "bk-b2",
      booking_reference: "HEXB-B2",
      guest_name: "Blocker 2",
      status: "Confirmed",
      check_in: "2026-12-22",
      check_out: "2026-12-23",
    };
    const frag2Night = {
      id: "bk-frag",
      booking_reference: "HEXB-FRAG",
      guest_name: "Frag Guest",
      status: "Confirmed",
      check_in: "2026-12-22",
      check_out: "2026-12-24",
    };
    const itemsB = new Map<string, StayItemLike[]>([
      ["bk-b1", [{ id: "ib1", booking_id: "bk-b1", room_type: "Oak Room", rooms: 1, check_in: "2026-12-23", check_out: "2026-12-24", assigned_room_id: "r101", item_status: "Confirmed" }]],
      ["bk-b2", [{ id: "ib2", booking_id: "bk-b2", room_type: "Oak Room", rooms: 1, check_in: "2026-12-22", check_out: "2026-12-23", assigned_room_id: "r102", item_status: "Confirmed" }]],
      [
        "bk-frag",
        [
          { id: "if1", booking_id: "bk-frag", room_type: "Oak Room", rooms: 1, check_in: "2026-12-22", check_out: "2026-12-23", assigned_room_id: null, item_status: "Confirmed" },
          { id: "if2", booking_id: "bk-frag", room_type: "Oak Room", rooms: 1, check_in: "2026-12-23", check_out: "2026-12-24", assigned_room_id: null, item_status: "Confirmed" },
        ],
      ],
    ]);
    const resB = placeHouseViewChips({
      bookings: [blocker, blocker2, frag2Night],
      itemsByBooking: itemsB,
      assignmentsByBooking: new Map(),
      rooms: twoRooms,
      blocks: [],
      rangeStart: "2026-12-22",
      rangeEndExclusive: "2026-12-25",
      lateFractionByBooking: new Map(),
      outgoingLateSeed: new Map(),
      businessDate: "2026-12-22",
    });
    expect((resB.byRoom.get("r101") ?? []).some((c) => c.id === "bk-frag")).toBe(false);
    expect((resB.byRoom.get("r102") ?? []).some((c) => c.id === "bk-frag")).toBe(false);
    expect(resB.pendingArrivals.map((p) => p.booking.id)).toContain("bk-frag");
  });
});
