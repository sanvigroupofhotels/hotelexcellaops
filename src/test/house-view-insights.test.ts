import { describe, expect, it } from "vitest";
import { computeHouseViewInsights } from "@/lib/house-view-insights";

function makeRooms(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `r-${i + 1}`,
    room_number: `${101 + i}`,
    room_type: "Oak Room",
    housekeeping_status: "dirty",
    active: true,
  }));
}

describe("computeHouseViewInsights", () => {
  it("reconciles 24 rooms with 7 Checked-In, 15 reserved/unassigned, and 2 blocked as 0 truly vacant", () => {
    const rooms = makeRooms(24);
    const itemsByBooking = new Map<string, any[]>();
    const assignmentsByBooking = new Map<string, any[]>();
    const chargesByBooking = new Map<string, number>();
    const breakfastByBooking = new Map<string, boolean>();
    const bookings: any[] = [];

    // 7 Checked-In assigned rooms (r-1..r-7)
    for (let i = 0; i < 7; i++) {
      const bid = `ci-${i}`;
      bookings.push({
        id: bid,
        booking_reference: `HEXB-CI${i}`,
        guest_name: `InHouse ${i}`,
        status: "Checked-In",
        check_in: "2026-12-24",
        check_out: "2026-12-26",
        adults: 2,
        children: 0,
        amount: 3000,
        advance_paid: 3000,
      });
      itemsByBooking.set(bid, [
        { id: `it-${bid}`, booking_id: bid, room_type: "Oak Room", rooms: 1, check_in: "2026-12-24", check_out: "2026-12-26", adults: 2, children: 0 },
      ]);
      assignmentsByBooking.set(bid, [{ id: `as-${bid}`, booking_id: bid, room_id: `r-${i + 1}` }]);
    }

    // 15 Reserved / Unassigned rooms (Confirmed / Advance Paid)
    bookings.push({
      id: "res-group",
      booking_reference: "HEXB-RES",
      guest_name: "Reserved Group",
      status: "Confirmed",
      check_in: "2026-12-25",
      check_out: "2026-12-26",
      adults: 30,
      children: 0,
      amount: 45000,
      advance_paid: 0,
    });
    itemsByBooking.set("res-group", [
      { id: "it-res", booking_id: "res-group", room_type: "Oak Room", rooms: 15, check_in: "2026-12-25", check_out: "2026-12-26", adults: 30, children: 0 },
    ]);

    // 2 Maintenance blocked rooms (r-23, r-24)
    const blocks = [
      { id: "blk-1", room_id: "r-23", start_date: "2026-12-25", end_date: "2026-12-27", active: true },
      { id: "blk-2", room_id: "r-24", start_date: "2026-12-24", end_date: "2026-12-26", active: true },
    ];

    const res = computeHouseViewInsights({
      targetDate: "2026-12-25",
      bookings,
      itemsByBooking,
      assignmentsByBooking,
      rooms,
      blocks,
      chargesByBooking,
      breakfastByBooking,
      businessDate: "2026-12-25",
    });

    expect(res.totalRooms).toBe(24);
    expect(res.occupied).toBe(7);
    expect(res.reserved).toBe(15);
    expect(res.blocked).toBe(2);
    expect(res.trulyVacant).toBe(0);
    // Guests In-House counts only the 7 Checked-In rooms (14A), NOT the 30 expected reserved guests
    expect(res.guestsInHouse.adults).toBe(14);
    expect(res.guestsInHouse.expectedAdults).toBe(30);
  });

  it("handles arrivals, departures, split-stay leg dates, Scheduled for Checkout vs Housekeeping, and excludes Draft/Cancelled/No-Show", () => {
    const rooms = makeRooms(5);
    const itemsByBooking = new Map<string, any[]>();
    const assignmentsByBooking = new Map<string, any[]>();

    const bookings = [
      { id: "b-draft", booking_reference: "HEXB-DR", guest_name: "Draft", status: "Draft", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2500, advance_paid: 0 },
      { id: "b-can", booking_reference: "HEXB-CN", guest_name: "Cancelled", status: "Cancelled", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2500, advance_paid: 0 },
      { id: "b-ns", booking_reference: "HEXB-NS", guest_name: "NoShow", status: "No-Show", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2500, advance_paid: 0 },
      // Multi-room arrival today (1 Checked-In, 1 Confirmed pending)
      { id: "b-arr", booking_reference: "HEXB-AR", guest_name: "Arriving", status: "Confirmed", check_in: "2026-12-25", check_out: "2026-12-26", adults: 4, children: 0, amount: 5000, advance_paid: 0 },
      // Scheduled for Checkout today (Checked-In in r-2)
      { id: "b-dep-in", booking_reference: "HEXB-DO", guest_name: "Due Out", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 1, amount: 4000, advance_paid: 1000 },
      // Already Checked-Out today from r-3 (Housekeeping) and r-1 (same-day turnover already Checked-In!)
      { id: "b-out-3", booking_reference: "HEXB-HK", guest_name: "Left R3", status: "Checked-Out", check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0, amount: 3000, advance_paid: 3000 },
      { id: "b-out-1", booking_reference: "HEXB-TO", guest_name: "Left R1", status: "Checked-Out", check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0, amount: 3000, advance_paid: 3000 },
    ];

    itemsByBooking.set("b-arr", [
      { id: "it-a1", booking_id: "b-arr", room_type: "Oak Room", rooms: 1, check_in: "2026-12-25", check_out: "2026-12-26", item_status: "Checked-In", adults: 2, children: 0 },
      { id: "it-a2", booking_id: "b-arr", room_type: "Oak Room", rooms: 1, check_in: "2026-12-25", check_out: "2026-12-26", item_status: "Confirmed", adults: 2, children: 0 },
    ]);
    assignmentsByBooking.set("b-arr", [
      { id: "as-a1", booking_id: "b-arr", item_id: "it-a1", room_id: "r-1" },
    ]);
    assignmentsByBooking.set("b-dep-in", [{ id: "as-d1", booking_id: "b-dep-in", room_id: "r-2" }]);
    assignmentsByBooking.set("b-out-3", [{ id: "as-o3", booking_id: "b-out-3", room_id: "r-3" }]);
    assignmentsByBooking.set("b-out-1", [{ id: "as-o1", booking_id: "b-out-1", room_id: "r-1" }]);

    const res = computeHouseViewInsights({
      targetDate: "2026-12-25",
      bookings,
      itemsByBooking,
      assignmentsByBooking,
      rooms,
      blocks: [],
      chargesByBooking: new Map(),
      breakfastByBooking: new Map(),
      businessDate: "2026-12-25",
    });

    expect(res.arrivals).toEqual({ totalRooms: 2, totalBookings: 1, checkedIn: 1, pending: 1 });
    expect(res.scheduledForCheckout.map((r) => r.bookingReference)).toEqual(["HEXB-DO"]);
    // r-1 already has a new Checked-In guest (b-arr), so only r-3 is listed for Housekeeping
    expect(res.roomsForHousekeeping.map((r) => r.roomNumber)).toEqual(["103"]);
  });

  it("splits Pending Dues into Checkouts Due Today vs Continuing In-House without double-counting multi-room bookings", () => {
    const rooms = makeRooms(4);
    const itemsByBooking = new Map<string, any[]>();
    const assignmentsByBooking = new Map<string, any[]>();
    const chargesByBooking = new Map<string, number>([["b-multi-out", 500]]);

    const bookings = [
      // Multi-room booking departing today with ₹4,000 balance due (3500 + 500 - 0)
      { id: "b-multi-out", booking_reference: "HEXB-MO", guest_name: "Multi Out", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-25", adults: 4, children: 0, amount: 3500, advance_paid: 0 },
      // Continuing in-house past today with ₹2,000 due
      { id: "b-cont", booking_reference: "HEXB-CT", guest_name: "Continuing", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-27", adults: 2, children: 0, amount: 6000, advance_paid: 4000 },
      // Cancelled booking with amount > 0 must contribute 0 due
      { id: "b-can", booking_reference: "HEXB-CX", guest_name: "Cancelled", status: "Cancelled", check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0, amount: 5000, advance_paid: 0 },
    ];

    itemsByBooking.set("b-multi-out", [
      { id: "it-m1", booking_id: "b-multi-out", room_type: "Oak Room", rooms: 1, check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0 },
      { id: "it-m2", booking_id: "b-multi-out", room_type: "Oak Room", rooms: 1, check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0 },
    ]);
    assignmentsByBooking.set("b-multi-out", [
      { id: "as-m1", booking_id: "b-multi-out", item_id: "it-m1", room_id: "r-1" },
      { id: "as-m2", booking_id: "b-multi-out", item_id: "it-m2", room_id: "r-2" },
    ]);
    assignmentsByBooking.set("b-cont", [
      { id: "as-c1", booking_id: "b-cont", room_id: "r-3" },
    ]);

    const todayRes = computeHouseViewInsights({
      targetDate: "2026-12-25",
      bookings,
      itemsByBooking,
      assignmentsByBooking,
      rooms,
      blocks: [],
      chargesByBooking,
      breakfastByBooking: new Map(),
      businessDate: "2026-12-25",
    });

    expect(todayRes.pendingDues.checkoutsDueToday.count).toBe(1);
    expect(todayRes.pendingDues.checkoutsDueToday.totalAmount).toBe(4000);
    expect(todayRes.pendingDues.continuingInHouse.count).toBe(1);
    expect(todayRes.pendingDues.continuingInHouse.totalAmount).toBe(2000);
    expect(todayRes.pendingDues.totalDueToday).toBe(6000);

    // Date switching to tomorrow (2026-12-26): b-multi-out no longer covers tomorrow, only b-cont remains
    const tomorrowRes = computeHouseViewInsights({
      targetDate: "2026-12-26",
      bookings,
      itemsByBooking,
      assignmentsByBooking,
      rooms,
      blocks: [],
      chargesByBooking,
      breakfastByBooking: new Map(),
      businessDate: "2026-12-25",
    });
    expect(tomorrowRes.occupied).toBe(1);
    expect(tomorrowRes.pendingDues.checkoutsDueToday.totalAmount).toBe(0);
    expect(tomorrowRes.pendingDues.continuingInHouse.totalAmount).toBe(2000);
  });
});
