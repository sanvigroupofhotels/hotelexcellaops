import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pairStaySlotsToRooms } from "@/lib/stay-segments";

describe("manual checkout requirement", () => {
  it("never checks guests out from the authenticated layout", () => {
    const layout = readFileSync("src/routes/_authenticated.tsx", "utf8");
    expect(layout).not.toContain('rpc("sweep_stay_completed"');
  });
});

describe("single-room move recovery", () => {
  it("keeps 102 history then 103 without a phantom unassigned stay", () => {
    const booking = { id: "recovered", check_in: "2026-12-15", check_out: "2026-12-19", room_id: null };
    const items = new Map([[booking.id, [
      { id: "original", booking_id: booking.id, position: 0, rooms: 1, room_type: "Oak Room", item_status: "Checked-In", check_in: booking.check_in, check_out: booking.check_out },
      { id: "duplicate", booking_id: booking.id, position: 1, rooms: 1, room_type: "Oak Room", item_status: "Removed", check_in: booking.check_in, check_out: booking.check_out },
    ]]]);
    const assignments = new Map([[booking.id, [
      { id: "past", booking_id: booking.id, item_id: "original", room_id: "102", start_date: "2026-12-15", end_date: "2026-12-18", ended_reason: "room_change" },
      { id: "current", booking_id: booking.id, item_id: "original", room_id: "103", start_date: "2026-12-18", end_date: "2026-12-19", ended_reason: null },
    ]]]);
    const result = pairStaySlotsToRooms(booking, items, assignments, [
      { id: "102", room_number: "102", room_type: "Oak Room" },
      { id: "103", room_number: "103", room_type: "Oak Room" },
    ]);
    expect(result.unpaired).toHaveLength(0);
    expect(result.paired).toHaveLength(2);
  });
});