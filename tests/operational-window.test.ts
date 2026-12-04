import { describe, it, expect, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { operationalWindow, readWindowPages } from "@/lib/operational-window";
import { placeHouseViewChips } from "@/lib/house-view-placement";
import { groupStayItems, groupStayAssignments } from "@/lib/stay-segments";

describe("operational window", () => {
  it("buffers the viewed week by seven days on both sides", () => {
    expect(operationalWindow("2026-12-04")).toEqual({ start: "2026-11-27", end: "2026-12-18" });
  });
  it("reads beyond 1000 rows without losing the target item", async () => {
    const rows = Array.from({ length: 1352 }, (_, id) => ({ id }));
    const result = await readWindowPages(async (from, to) => ({ data: rows.slice(from, to + 1), error: null }));
    expect(result).toHaveLength(1352);
    expect(result.at(-1)?.id).toBe(1351);
  });
  it("rejects partial data when a later page fails", async () => {
    await expect(readWindowPages(async (from) => ({ data: from === 0 ? Array(500).fill(1) : null, error: from ? new Error("failed") : null }))).rejects.toThrow("failed");
  });
  it("places an unassigned Maple booking into 206 when 106 is occupied, not Oak", () => {
    const stay = { check_in: "2026-12-04", check_out: "2026-12-05", status: "Confirmed" };
    const result = placeHouseViewChips({
      bookings: [{ ...stay, id: "occupied" }, { ...stay, id: "HEXB-9B12D0" }],
      itemsByBooking: groupStayItems([
        { ...stay, booking_id: "occupied", id: "i1", rooms: 1, room_type: "Mapple Room" },
        { ...stay, booking_id: "HEXB-9B12D0", id: "i2", rooms: 1, room_type: "Mapple Room" },
      ]),
      assignmentsByBooking: groupStayAssignments([{ id: "a1", booking_id: "occupied", item_id: "i1", room_id: "106", start_date: stay.check_in, end_date: stay.check_out }]),
      rooms: [{ id: "101", room_number: "101", room_type: "Oak Room" }, { id: "106", room_number: "106", room_type: "Mapple Room" }, { id: "206", room_number: "206", room_type: "Mapple Room" }],
      blocks: [], rangeStart: "2026-12-04", rangeEndExclusive: "2026-12-11", businessDate: "2026-12-04",
      lateFractionByBooking: new Map(), outgoingLateSeed: new Map(),
    });
    expect(result.byRoom.get("206")?.map(c => c.id)).toEqual(["HEXB-9B12D0"]);
    expect(result.byRoom.get("101") ?? []).toEqual([]);
  });
});