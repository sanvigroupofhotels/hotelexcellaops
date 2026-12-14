import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const updatedItems: Array<{ id: string; patch: Record<string, any> }> = [];
  const addAssignment = vi.fn();
  const moveBookingItemRoom = vi.fn();
  const checkInBookingItem = vi.fn();

  const makeBuilder = (table: string) => {
    let pendingPatch: Record<string, any> | null = null;
    let targetId: string | null = null;
    const chain: any = {
      update: (patch: Record<string, any>) => {
        pendingPatch = patch;
        return chain;
      },
      eq: (col: string, val: any) => {
        if (col === "id") targetId = val;
        return chain;
      },
      then: (resolve: (v: any) => void) => {
        if (table === "booking_items" && pendingPatch && targetId) {
          updatedItems.push({ id: targetId, patch: pendingPatch });
        }
        return resolve({ data: null, error: null });
      },
    };
    return chain;
  };

  return {
    updatedItems,
    addAssignment,
    moveBookingItemRoom,
    checkInBookingItem,
    supabase: {
      from: (table: string) => makeBuilder(table),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: mocks.supabase,
}));

vi.mock("@/lib/booking-room-assignments-api", () => ({
  listAssignments: vi.fn(async () => []),
  addAssignment: mocks.addAssignment,
  normalizeRoomType: (s?: string | null) => String(s ?? "").toLowerCase().replace(/\s*room\s*/g, "").trim(),
}));

vi.mock("@/lib/booking-item-operations-api", () => ({
  checkInBookingItem: mocks.checkInBookingItem,
  checkOutBookingItem: vi.fn(),
  moveBookingItemRoom: mocks.moveBookingItemRoom,
}));

vi.mock("@/lib/rooms-api", () => ({
  listRooms: vi.fn(async () => []),
  listOccupiedRoomIds: vi.fn(async () => new Set<string>()),
}));

import { bulkCheckIn, bulkSaveMatrixAssignments } from "@/lib/booking-item-bulk";

describe("bulkSaveMatrixAssignments & partial bulkCheckIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updatedItems.length = 0;
    mocks.addAssignment.mockResolvedValue(undefined);
    mocks.moveBookingItemRoom.mockResolvedValue(undefined);
    mocks.checkInBookingItem.mockResolvedValue(undefined);
  });

  it("links room assignments by exact explicit item_id and saves occupant name, phone, and notes", async () => {
    const items = [
      { id: "item-1", room_type: "Oak Room", assigned_room_id: null, item_status: "Confirmed", check_in: "2026-12-14", check_out: "2026-12-16" },
      { id: "item-2", room_type: "Oak Room", assigned_room_id: null, item_status: "Confirmed", check_in: "2026-12-14", check_out: "2026-12-16" },
    ];

    const res = await bulkSaveMatrixAssignments({
      bookingId: "booking-18",
      check_in: "2026-12-14",
      check_out: "2026-12-16",
      items,
      entries: [
        {
          itemId: "item-1",
          roomId: "room-301",
          occupantName: "Arjun Rao",
          phone: "9876543210",
          notes: "Early arrival",
        },
        {
          itemId: "item-2",
          roomId: "room-302",
          occupantName: "Priya Nair",
          phone: "",
          notes: "Extra pillow",
        },
      ],
    });

    expect(res.succeeded).toEqual(["item-1", "item-2"]);
    expect(res.failed).toEqual([]);

    expect(mocks.updatedItems).toEqual([
      {
        id: "item-1",
        patch: {
          primary_occupant_name: "Arjun Rao",
          primary_phone: "9876543210",
          operational_notes: "Early arrival",
        },
      },
      {
        id: "item-2",
        patch: {
          primary_occupant_name: "Priya Nair",
          primary_phone: null,
          operational_notes: "Extra pillow",
        },
      },
    ]);

    expect(mocks.addAssignment).toHaveBeenCalledTimes(2);
    expect(mocks.addAssignment).toHaveBeenNthCalledWith(1, "booking-18", "room-301", {
      start_date: "2026-12-14",
      end_date: "2026-12-16",
      item_id: "item-1",
    });
    expect(mocks.addAssignment).toHaveBeenNthCalledWith(2, "booking-18", "room-302", {
      start_date: "2026-12-14",
      end_date: "2026-12-16",
      item_id: "item-2",
    });
  });

  it("checks in only selected items (partial group check-in) and forwards allowOverride", async () => {
    const items = [
      { id: "item-1", primary_occupant_name: "Guest 1", item_status: "Confirmed" },
      { id: "item-2", primary_occupant_name: "Guest 2", item_status: "Confirmed" },
      { id: "item-3", primary_occupant_name: "Guest 3", item_status: "Confirmed" },
    ];

    const selected = items.slice(0, 2);
    const res = await bulkCheckIn(selected, { allowOverride: true });

    expect(res.succeeded).toEqual(["item-1", "item-2"]);
    expect(res.failed).toEqual([]);
    expect(mocks.checkInBookingItem).toHaveBeenCalledTimes(2);
    expect(mocks.checkInBookingItem).toHaveBeenNthCalledWith(1, "item-1", { allowOverride: true });
    expect(mocks.checkInBookingItem).toHaveBeenNthCalledWith(2, "item-2", { allowOverride: true });
  });

  it("isolates per-item assignment errors without aborting sibling rooms", async () => {
    mocks.addAssignment
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Room conflict"))
      .mockResolvedValueOnce(undefined);

    const res = await bulkSaveMatrixAssignments({
      bookingId: "booking-18",
      check_in: "2026-12-14",
      check_out: "2026-12-16",
      entries: [
        { itemId: "item-1", roomId: "room-301", occupantName: "A" },
        { itemId: "item-2", roomId: "room-302", occupantName: "B" },
        { itemId: "item-3", roomId: "room-303", occupantName: "C" },
      ],
    });

    expect(res.succeeded).toEqual(["item-1", "item-3"]);
    expect(res.failed).toEqual([
      { itemId: "item-2", label: "B", error: "Room conflict" },
    ]);
  });

  it("routes already-assigned rooms through moveBookingItemRoom when swapping", async () => {
    const res = await bulkSaveMatrixAssignments({
      bookingId: "booking-18",
      check_in: "2026-12-14",
      check_out: "2026-12-16",
      items: [
        { id: "item-1", assigned_room_id: "room-301" },
        { id: "item-2", assigned_room_id: "room-302" },
      ],
      entries: [
        { itemId: "item-1", roomId: "room-301", notes: "Unchanged room" },
        { itemId: "item-2", roomId: "room-305", notes: "Swapped room" },
      ],
    });

    expect(res.succeeded).toEqual(["item-1", "item-2"]);
    expect(mocks.addAssignment).not.toHaveBeenCalled();
    expect(mocks.moveBookingItemRoom).toHaveBeenCalledTimes(1);
    expect(mocks.moveBookingItemRoom).toHaveBeenCalledWith({
      itemId: "item-2",
      newRoomId: "room-305",
    });
  });
});
