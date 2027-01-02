import { describe, expect, it } from "vitest";
import { allocateRequestedRooms } from "../src/lib/booking-engine-rooms";

const SAMPLE_TYPES = [
  { room_type_key: "Oak", type: "Oak Room", available: 4 },
  { room_type_key: "Maple", type: "Maple Room", available: 4 },
];

describe("allocateRequestedRooms (?rooms= prefill on /booknow)", () => {
  it("allocates requested rooms across Oak and Maple (e.g. 6 rooms for 12 adults)", () => {
    const res = allocateRequestedRooms(SAMPLE_TYPES, 6);
    expect(res).toEqual({
      counts: { Oak: 4, Maple: 2 },
      assignedRooms: 6,
      shortfall: 0,
    });
  });

  it("prioritizes preferred ?room= when specified", () => {
    const res = allocateRequestedRooms(SAMPLE_TYPES, 3, "Maple Room");
    expect(res).toEqual({
      counts: { Maple: 3 },
      assignedRooms: 3,
      shortfall: 0,
    });
  });

  it("caps at live availability and reports shortfall without failing", () => {
    const res = allocateRequestedRooms(SAMPLE_TYPES, 10);
    expect(res).toEqual({
      counts: { Oak: 4, Maple: 4 },
      assignedRooms: 8,
      shortfall: 2,
    });
  });

  it("handles zero availability cleanly", () => {
    const res = allocateRequestedRooms(
      [
        { room_type_key: "Oak", type: "Oak Room", available: 0 },
        { room_type_key: "Maple", type: "Maple Room", available: 0 },
      ],
      2,
    );
    expect(res).toEqual({
      counts: {},
      assignedRooms: 0,
      shortfall: 2,
    });
  });
});
