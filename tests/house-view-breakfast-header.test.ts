import { describe, expect, it } from "vitest";
import { computeDailyOccupancyInfoMap } from "@/lib/room-counts";

describe("House View daily breakfast header count", () => {
  const rooms = [
    { id: "r1", active: true },
    { id: "r2", active: true },
    { id: "r3", active: true },
  ];

  it("sums promised breakfast guests per day from active stays and excludes terminal/removed stays", () => {
    const bookings: any[] = [
      {
        id: "b1",
        status: "Checked-In",
        check_in: "2026-12-22",
        check_out: "2026-12-24",
        adults: 2,
        children: 1,
        advance_paid: 2000,
      },
      {
        id: "b2",
        status: "Confirmed",
        check_in: "2026-12-22",
        check_out: "2026-12-23",
        adults: 2,
        children: 0,
        advance_paid: 0,
      },
      {
        id: "b3",
        status: "Cancelled",
        check_in: "2026-12-22",
        check_out: "2026-12-24",
        adults: 4,
        children: 0,
      },
    ];

    const itemsByBooking = new Map<string, any[]>([
      [
        "b1",
        [
          {
            id: "i1",
            booking_id: "b1",
            room_id: "r1",
            check_in: "2026-12-22",
            check_out: "2026-12-24",
            breakfast_included: true,
            adults: 2,
            children: 1,
          },
        ],
      ],
      [
        "b2",
        [
          {
            id: "i2",
            booking_id: "b2",
            room_id: "r2",
            check_in: "2026-12-22",
            check_out: "2026-12-23",
            breakfast_included: false,
            adults: 2,
            children: 0,
          },
        ],
      ],
      [
        "b3",
        [
          {
            id: "i3",
            booking_id: "b3",
            room_id: "r3",
            check_in: "2026-12-22",
            check_out: "2026-12-24",
            breakfast_included: true,
            adults: 4,
            children: 0,
          },
        ],
      ],
    ]);

    const map = computeDailyOccupancyInfoMap(bookings, itemsByBooking, rooms, [
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
    ]);

    expect(map.get("2026-12-22")?.breakfastCount).toBe(3);
    expect(map.get("2026-12-23")?.breakfastCount).toBe(3);
    expect(map.get("2026-12-24")?.breakfastCount).toBe(0);
  });

  it("falls back to booking-level adults + children when item guest counts are unset", () => {
    const bookings: any[] = [
      {
        id: "b-fallback",
        status: "Advance Paid",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        adults: 3,
        children: 2,
        advance_paid: 1000,
      },
    ];
    const itemsByBooking = new Map<string, any[]>([
      [
        "b-fallback",
        [
          {
            id: "i-fb",
            booking_id: "b-fallback",
            room_id: "r1",
            check_in: "2026-12-25",
            check_out: "2026-12-26",
            breakfast_included: true,
            adults: 0,
            children: 0,
          },
        ],
      ],
    ]);

    const map = computeDailyOccupancyInfoMap(bookings, itemsByBooking, rooms, ["2026-12-25"]);
    expect(map.get("2026-12-25")?.breakfastCount).toBe(5);
  });

  it("excludes Draft bookings from breakfastCount", () => {
    const bookings: any[] = [
      {
        id: "b-draft",
        status: "Draft",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        adults: 2,
        children: 1,
        advance_paid: 0,
      },
    ];
    const itemsByBooking = new Map<string, any[]>([
      [
        "b-draft",
        [
          {
            id: "i-draft",
            booking_id: "b-draft",
            room_id: "r1",
            check_in: "2026-12-25",
            check_out: "2026-12-26",
            breakfast_included: true,
            adults: 2,
            children: 1,
          },
        ],
      ],
    ]);

    const map = computeDailyOccupancyInfoMap(bookings, itemsByBooking, rooms, ["2026-12-25"]);
    expect(map.get("2026-12-25")?.breakfastCount).toBe(0);
  });
});
