import { describe, expect, it, vi } from "vitest";
import {
  computeEligibleRooms,
  countActiveAssignmentsInWindow,
  evaluateCheckInFlowCompletion,
  resolveAssignmentTargetItemId,
  selectUnassignedItemIdForAssignment,
} from "@/components/room-assignment-dialog";
import { normalizeRoomType } from "@/lib/booking-room-assignments-api";

const rooms = [
  { id: "r-301", room_number: "301", room_type: "Oak" },
  { id: "r-302", room_number: "302", room_type: "Oak" },
  { id: "r-303", room_number: "303", room_type: "Oak" },
  { id: "r-304", room_number: "304", room_type: "Oak" },
  { id: "r-401", room_number: "401", room_type: "Maple" },
];

const canon = (raw?: string | null) => {
  const n = normalizeRoomType(raw);
  if (n === "oak") return "Oak";
  if (n === "maple") return "Maple";
  return (raw ?? "").trim();
};

describe("multi-room check-in & RoomAssignmentDialog helpers", () => {
  it("walks a 3-room Oak booking through Room 1 → Room 2 → Room 3 without stale room collisions", () => {
    const items = [
      { id: "item-1", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 0 },
      { id: "item-2", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 1 },
      { id: "item-3", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 2 },
    ];
    const assignments: Array<{ id: string; room_id: string; start_date: string; end_date: string }> = [];
    const sessionAssignedRoomIds = new Set<string>();
    const sessionAssignedItemIds = new Set<string>();
    const onAllAssigned = vi.fn();

    const getAvailable = () =>
      computeEligibleRooms({
        rooms,
        pickedCategory: "Oak",
        assignments,
        sessionAssignedRoomIds,
        availabilityStart: "2026-12-13",
        checkOut: "2026-12-15",
        mode: "checkin-flow",
        blocks: [],
        occupiedRoomIds: new Set<string>(),
        isBlocked: () => false,
      });

    // Step 1: Assign Room 301 to item-1
    expect(getAvailable().map((r) => r.id)).toEqual(["r-301", "r-302", "r-303", "r-304"]);
    const itemId1 = selectUnassignedItemIdForAssignment(items, "Oak", canon, sessionAssignedItemIds);
    expect(itemId1).toBe("item-1");

    // Simulate optimistic session update BEFORE React Query's assignments refetch resolves
    sessionAssignedRoomIds.add("r-301");
    sessionAssignedItemIds.add(itemId1!);

    // Step 2: Room 301 MUST be excluded immediately even while assignments[] is still empty!
    const availFor2 = getAvailable();
    expect(availFor2.map((r) => r.id)).toEqual(["r-302", "r-303", "r-304"]);
    expect(availFor2.find((r) => r.id === "r-301")).toBeUndefined();

    // Explicit item_id selection skips item-1 immediately and picks item-2
    const itemId2 = selectUnassignedItemIdForAssignment(items, "Oak", canon, sessionAssignedItemIds);
    expect(itemId2).toBe("item-2");

    // Now simulate backend state catching up after Room 1 & Room 2
    items[0].assigned_room_id = "r-301";
    assignments.push({ id: "a-1", room_id: "r-301", start_date: "2026-12-13", end_date: "2026-12-15" });
    sessionAssignedRoomIds.add("r-302");
    sessionAssignedItemIds.add(itemId2!);

    // Step 3: Both Room 301 and Room 302 are excluded immediately; picks item-3
    const availFor3 = getAvailable();
    expect(availFor3.map((r) => r.id)).toEqual(["r-303", "r-304"]);
    const itemId3 = selectUnassignedItemIdForAssignment(items, "Oak", canon, sessionAssignedItemIds);
    expect(itemId3).toBe("item-3");

    items[1].assigned_room_id = "r-302";
    items[2].assigned_room_id = "r-303";
    assignments.push({ id: "a-2", room_id: "r-302", start_date: "2026-12-13", end_date: "2026-12-15" });
    assignments.push({ id: "a-3", room_id: "r-303", start_date: "2026-12-13", end_date: "2026-12-15" });
    if (assignments.length >= items.length) onAllAssigned();

    expect(onAllAssigned).toHaveBeenCalledTimes(1);
    expect(selectUnassignedItemIdForAssignment(items, "Oak", canon, sessionAssignedItemIds)).toBeNull();
  });

  it("prefers matching room category when multiple unassigned items of mixed types exist", () => {
    const mixedItems = [
      { id: "it-maple", room_type: "Maple Room", assigned_room_id: null, item_status: "Confirmed", position: 0 },
      { id: "it-oak", room_type: "Oak Room", assigned_room_id: null, item_status: "Confirmed", position: 1 },
    ];
    expect(selectUnassignedItemIdForAssignment(mixedItems, "Oak", canon)).toBe("it-oak");
    expect(selectUnassignedItemIdForAssignment(mixedItems, "Maple", canon)).toBe("it-maple");
  });

  it("falls back to first active unassigned item when category is overridden", () => {
    const items = [
      { id: "it-cancelled", room_type: "Oak Room", assigned_room_id: null, item_status: "Cancelled", position: 0 },
      { id: "it-oak", room_type: "Oak Room", assigned_room_id: null, item_status: "Confirmed", position: 1 },
    ];
    expect(selectUnassignedItemIdForAssignment(items, "Maple", canon)).toBe("it-oak");
  });

  it("excludes rooms occupied by other bookings and blocked rooms, but allows historical closed segments", () => {
    const avail = computeEligibleRooms({
      rooms,
      pickedCategory: "Oak",
      assignments: [
        // Historical segment that ended before check-in should NOT block r-301
        { id: "old-seg", room_id: "r-301", start_date: "2026-12-10", end_date: "2026-12-12" },
        // Active overlapping segment MUST block r-302
        { id: "active-seg", room_id: "r-302", start_date: "2026-12-13", end_date: "2026-12-15" },
      ],
      availabilityStart: "2026-12-13",
      checkOut: "2026-12-15",
      mode: "checkin-flow",
      blocks: [],
      occupiedRoomIds: new Set(["r-303"]),
      isBlocked: (_b, rid) => rid === "r-304",
    });
    expect(avail.map((r) => r.id)).toEqual(["r-301"]);
  });

  it("completes immediately after assigning targetItemId on a 3-room booking without looping onto the same item", () => {
    const items = [
      { id: "item-1", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 0 },
      { id: "item-2", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 1 },
      { id: "item-3", room_type: "Oak Room", assigned_room_id: null as string | null, item_status: "Confirmed", position: 2 },
    ];
    const targetItemId = "item-3";
    const resolved = resolveAssignmentTargetItemId({
      targetItemId,
      activeItems: items,
      assignments: [],
      preferredCategory: "Oak",
      canonicalize: canon,
      sessionAssignedItemIds: new Set(),
    });
    expect(resolved).toBe("item-3");

    // After saving Room 105 onto item-3, completion evaluates as true immediately for that room
    // even though item-1 and item-2 remain unassigned.
    items[2].assigned_room_id = "r-301";
    const completion = evaluateCheckInFlowCompletion({
      targetItemId,
      assignedItemId: "item-3",
      latestAssignments: [
        { item_id: "item-3", start_date: "2026-12-26", end_date: "2026-12-28", ended_reason: null },
      ],
      latestItems: items,
      availabilityStart: "2026-12-26",
      checkOut: "2026-12-28",
      fallbackRequired: 3,
    });
    expect(completion.isComplete).toBe(true);

    // Even if resolveAssignmentTargetItemId is called again with a stale targetItemId, it must NOT
    // collide with the already-assigned item-3; it falls through to item-1.
    const nextResolved = resolveAssignmentTargetItemId({
      targetItemId,
      activeItems: items,
      assignments: [{ item_id: "item-3", ended_reason: null }],
      preferredCategory: "Oak",
      canonicalize: canon,
      sessionAssignedItemIds: new Set(["item-3"]),
    });
    expect(nextResolved).toBe("item-1");
  });

  it("excludes Removed/Cancelled items and closed ended_reason segments from completion count", () => {
    const latestItems = [
      { id: "item-1", assigned_room_id: "r-301", item_status: "Confirmed" },
      { id: "item-2", assigned_room_id: "r-302", item_status: "Confirmed" },
      { id: "item-removed", assigned_room_id: null, item_status: "Removed" },
      { id: "item-cancelled", assigned_room_id: null, item_status: "Cancelled" },
    ];
    const latestAssignments = [
      // Historical closed segment must NOT count toward latestCount / totalAssigned
      { item_id: "item-1", start_date: "2026-12-26", end_date: "2026-12-28", ended_reason: "room_change" },
      { item_id: "item-1", start_date: "2026-12-26", end_date: "2026-12-28", ended_reason: null },
      { item_id: "item-2", start_date: "2026-12-26", end_date: "2026-12-28", ended_reason: null },
    ];

    expect(countActiveAssignmentsInWindow(latestAssignments, "2026-12-26", "2026-12-28")).toBe(2);

    const completion = evaluateCheckInFlowCompletion({
      targetItemId: null,
      latestAssignments,
      latestItems,
      availabilityStart: "2026-12-26",
      checkOut: "2026-12-28",
      fallbackRequired: 4,
    });
    expect(completion.latestCount).toBe(2);
    expect(completion.latestRequired).toBe(2);
    expect(completion.isComplete).toBe(true);
  });
});
