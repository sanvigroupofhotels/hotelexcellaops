import { describe, expect, it } from "vitest";
import { computeHouseViewInsights, buildExtraMattressesWhatsAppMessage } from "@/lib/house-view-insights";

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
    expect(tomorrowRes.pendingDues.checkInsDueToday.totalAmount).toBe(0);
  });

  it("tracks Check-Ins Today dues with Unassigned room labels, transitions on check-in, and avoids double-counting", () => {
    const rooms = makeRooms(6);
    const itemsByBooking = new Map<string, any[]>();
    const assignmentsByBooking = new Map<string, any[]>();
    const chargesByBooking = new Map<string, number>([["b-arr-multi", 500]]);

    const bookings: any[] = [
      // Pre-assigned room r-1, arriving today, balance due ₹2,000 -> must still show ["Unassigned"]
      { id: "b-arr-1", booking_reference: "HEXB-CI1", guest_name: "Preassigned Arrival", status: "Confirmed", check_in: "2026-12-25", check_out: "2026-12-27", adults: 2, children: 0, amount: 3000, advance_paid: 1000 },
      // Multi-room arrival today (Pending), balance due ₹5,500 (5000 + 500 - 0) -> counted once
      { id: "b-arr-multi", booking_reference: "HEXB-CIM", guest_name: "Multi Arrival", status: "Pending", check_in: "2026-12-25", check_out: "2026-12-28", adults: 4, children: 0, amount: 5000, advance_paid: 0 },
      // Same-day / day-use arrival not yet checked in -> must appear in checkInsDueToday, NOT checkoutsDueToday
      { id: "b-sameday", booking_reference: "HEXB-SD1", guest_name: "Day Use Pending", status: "Confirmed", check_in: "2026-12-25", check_out: "2026-12-25", adults: 2, children: 0, amount: 1500, advance_paid: 0 },
      // Fully paid arrival -> must NOT appear
      { id: "b-paid", booking_reference: "HEXB-PD1", guest_name: "Paid Arrival", status: "Full Paid", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2500, advance_paid: 2500 },
      // Excluded / soft-deleted arrivals -> must contribute ₹0
      { id: "b-can", booking_reference: "HEXB-CX1", guest_name: "Cancelled Arr", status: "Cancelled", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2000, advance_paid: 0 },
      { id: "b-ns", booking_reference: "HEXB-NS1", guest_name: "NoShow Arr", status: "No-Show", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2000, advance_paid: 0 },
      { id: "b-dr", booking_reference: "HEXB-DR1", guest_name: "Draft Arr", status: "Draft", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2000, advance_paid: 0 },
      { id: "b-del", booking_reference: "HEXB-DL1", guest_name: "Deleted Arr", status: "Confirmed", check_in: "2026-12-25", check_out: "2026-12-26", adults: 2, children: 0, amount: 2000, advance_paid: 0, deleted_at: "2026-12-25T08:00:00Z" },
      // Checked-in checkout due today -> ₹1,200
      { id: "b-out", booking_reference: "HEXB-OUT", guest_name: "Checkout Due", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-25", adults: 2, children: 0, amount: 2200, advance_paid: 1000 },
    ];

    assignmentsByBooking.set("b-arr-1", [{ id: "as-1", booking_id: "b-arr-1", room_id: "r-1" }]);
    itemsByBooking.set("b-arr-multi", [
      { id: "it-ma1", booking_id: "b-arr-multi", room_type: "Oak Room", rooms: 1, check_in: "2026-12-25", check_out: "2026-12-28", adults: 2, children: 0 },
      { id: "it-ma2", booking_id: "b-arr-multi", room_type: "Oak Room", rooms: 1, check_in: "2026-12-25", check_out: "2026-12-28", adults: 2, children: 0 },
    ]);
    assignmentsByBooking.set("b-arr-multi", [
      { id: "as-ma1", booking_id: "b-arr-multi", item_id: "it-ma1", room_id: "r-2" },
      { id: "as-ma2", booking_id: "b-arr-multi", item_id: "it-ma2", room_id: "r-3" },
    ]);
    assignmentsByBooking.set("b-out", [{ id: "as-out", booking_id: "b-out", room_id: "r-4" }]);

    const beforeCheckIn = computeHouseViewInsights({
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

    expect(beforeCheckIn.pendingDues.checkInsDueToday.count).toBe(3);
    expect(beforeCheckIn.pendingDues.checkInsDueToday.totalAmount).toBe(9000);
    expect(beforeCheckIn.pendingDues.checkInsDueToday.items.map((i) => ({ ref: i.bookingReference, rooms: i.roomNumbers, due: i.balanceDue }))).toEqual([
      { ref: "HEXB-CI1", rooms: ["Unassigned"], due: 2000 },
      { ref: "HEXB-CIM", rooms: ["Unassigned"], due: 5500 },
      { ref: "HEXB-SD1", rooms: ["Unassigned"], due: 1500 },
    ]);
    expect(beforeCheckIn.pendingDues.checkoutsDueToday.count).toBe(1);
    expect(beforeCheckIn.pendingDues.checkoutsDueToday.totalAmount).toBe(1200);
    expect(beforeCheckIn.pendingDues.continuingInHouse.count).toBe(0);
    expect(beforeCheckIn.pendingDues.totalDueToday).toBe(
      beforeCheckIn.pendingDues.checkoutsDueToday.totalAmount
      + beforeCheckIn.pendingDues.continuingInHouse.totalAmount
      + beforeCheckIn.pendingDues.checkInsDueToday.totalAmount,
    );

    // Check in both b-arr-1 (multi-night -> continuingInHouse) and b-sameday (same-day -> checkoutsDueToday)
    bookings[0] = { ...bookings[0], status: "Checked-In" };
    bookings[2] = { ...bookings[2], status: "Checked-In" };
    assignmentsByBooking.set("b-sameday", [{ id: "as-sd1", booking_id: "b-sameday", room_id: "r-5" }]);

    const afterCheckIn = computeHouseViewInsights({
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

    expect(afterCheckIn.pendingDues.checkInsDueToday.items.map((i) => i.bookingReference)).toEqual(["HEXB-CIM"]);
    expect(afterCheckIn.pendingDues.checkInsDueToday.totalAmount).toBe(5500);
    expect(afterCheckIn.pendingDues.continuingInHouse.items.map((i) => i.bookingReference)).toEqual(["HEXB-CI1"]);
    expect(afterCheckIn.pendingDues.continuingInHouse.totalAmount).toBe(2000);
    expect(afterCheckIn.pendingDues.checkoutsDueToday.items.map((i) => i.bookingReference)).toEqual(["HEXB-SD1", "HEXB-OUT"]);
    expect(afterCheckIn.pendingDues.checkoutsDueToday.totalAmount).toBe(2700);
    expect(afterCheckIn.pendingDues.totalDueToday).toBe(10200);

    // Next day (2026-12-26): b-out & b-sameday departed; b-arr-multi is an arrival only on Dec 25, not Dec 26; b-arr-1 is still Checked-In & continuing
    const nextDay = computeHouseViewInsights({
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
    expect(nextDay.pendingDues.checkInsDueToday.totalAmount).toBe(0);
    expect(nextDay.pendingDues.checkoutsDueToday.totalAmount).toBe(0);
    expect(nextDay.pendingDues.continuingInHouse.items.map((i) => i.bookingReference)).toEqual(["HEXB-CI1"]);
    expect(nextDay.pendingDues.totalDueToday).toBe(2000);
  });

  it("computes Extra Mattresses Possibly Needed Today with per-slot distribution, confirmed vs possible, and exclusions", () => {
    const rooms = [
      { id: "r1", room_number: "101", room_type: "Oak", active: true },
      { id: "r2", room_number: "102", room_type: "Oak", active: true },
      { id: "r3", room_number: "103", room_type: "Oak", active: true },
      { id: "r4", room_number: "104", room_type: "Oak", active: true },
      { id: "r5", room_number: "105", room_type: "Oak", active: true },
      { id: "r6", room_number: "106", room_type: "Oak", active: true },
    ];

    const bookings = [
      // 1. 3 Adults in 1 room (Checked-In) -> possible, 1
      { id: "b1", booking_reference: "HEXB-3A", guest_name: "Three Adults", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-26" },
      // 2. 2 Adults + 1 Child in 1 room (Confirmed, unassigned arrival) -> possible, 1, Unassigned
      { id: "b2", booking_reference: "HEXB-2A1C", guest_name: "Family Arrival", status: "Confirmed", check_in: "2026-12-25", check_out: "2026-12-27" },
      // 3. 1 Adult + 1 Child in 1 room -> excluded
      { id: "b3", booking_reference: "HEXB-1A1C", guest_name: "Parent Child", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-26" },
      // 4. 4 Adults across 2 rooms (2 per room) -> excluded
      { id: "b4", booking_reference: "HEXB-4A2R", guest_name: "Two Rooms", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-26" },
      // 5. Explicit extra_bed = 1 across 2-room item -> distributed to 1 room only (confirmed)
      { id: "b5", booking_reference: "HEXB-EB", guest_name: "Extra Bed Multi", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-26" },
      // 6. Legacy booking with no item guest counts (3 adults) -> included once
      { id: "b6", booking_reference: "HEXB-LEG", guest_name: "Legacy Three", status: "Checked-In", check_in: "2026-12-24", check_out: "2026-12-26", adults: 3, children: 0 },
      // 7. Departure today -> excluded
      { id: "b7", booking_reference: "HEXB-DEP", guest_name: "Departing", status: "Checked-In", check_in: "2026-12-23", check_out: "2026-12-25" },
      // 8. Cancelled -> excluded
      { id: "b8", booking_reference: "HEXB-CAN", guest_name: "Cancelled", status: "Cancelled", check_in: "2026-12-25", check_out: "2026-12-26" },
      // 9. Same-day day-use stay (check_in === check_out === targetDate) -> excluded
      { id: "b9", booking_reference: "HEXB-DAY", guest_name: "Day Use", status: "Checked-In", check_in: "2026-12-25", check_out: "2026-12-25" },
    ];

    const itemsByBooking = new Map<string, any[]>([
      ["b1", [{ id: "i1", booking_id: "b1", position: 0, room_type: "Oak", rooms: 1, adults: 3, children: 0 }]],
      ["b2", [{ id: "i2", booking_id: "b2", position: 0, room_type: "Oak", rooms: 1, adults: 2, children: 1 }]],
      ["b3", [{ id: "i3", booking_id: "b3", position: 0, room_type: "Oak", rooms: 1, adults: 1, children: 1 }]],
      ["b4", [{ id: "i4", booking_id: "b4", position: 0, room_type: "Oak", rooms: 2, adults: 4, children: 0 }]],
      ["b5", [{ id: "i5", booking_id: "b5", position: 0, room_type: "Oak", rooms: 2, adults: 4, children: 0, extra_bed: 1 }]],
      ["b6", []],
      ["b7", [{ id: "i7", booking_id: "b7", position: 0, room_type: "Oak", rooms: 1, adults: 3, children: 0 }]],
      ["b8", [{ id: "i8", booking_id: "b8", position: 0, room_type: "Oak", rooms: 1, adults: 4, children: 0 }]],
      ["b9", [{ id: "i9", booking_id: "b9", position: 0, room_type: "Oak", rooms: 1, adults: 3, children: 0 }]],
    ]);

    const assignmentsByBooking = new Map<string, any[]>([
      ["b1", [{ booking_id: "b1", room_id: "r1", item_id: "i1", start_date: "2026-12-24", end_date: "2026-12-26" }]],
      ["b3", [{ booking_id: "b3", room_id: "r2", item_id: "i3", start_date: "2026-12-24", end_date: "2026-12-26" }]],
      ["b4", [
        { booking_id: "b4", room_id: "r3", item_id: "i4", start_date: "2026-12-24", end_date: "2026-12-26" },
        { booking_id: "b4", room_id: "r4", item_id: "i4", start_date: "2026-12-24", end_date: "2026-12-26" },
      ]],
      ["b5", [
        { booking_id: "b5", room_id: "r5", item_id: "i5", start_date: "2026-12-24", end_date: "2026-12-26" },
        { booking_id: "b5", room_id: "r6", item_id: "i5", start_date: "2026-12-24", end_date: "2026-12-26" },
      ]],
      ["b6", [{ booking_id: "b6", room_id: "r2", start_date: "2026-12-24", end_date: "2026-12-26" }]],
    ]);

    const res = computeHouseViewInsights({
      targetDate: "2026-12-25",
      bookings: bookings as any,
      itemsByBooking,
      assignmentsByBooking,
      rooms: rooms as any,
      blocks: [],
      chargesByBooking: new Map(),
      breakfastByBooking: new Map(),
      businessDate: "2026-12-25",
    });

    expect(res.extraMattressesToday.totalPossibleRooms).toBe(4);
    expect(res.extraMattressesToday.confirmedRooms).toBe(1);
    expect(res.extraMattressesToday.possibleRooms).toBe(3);
    expect(res.extraMattressesToday.totalEstimatedMattresses).toBe(4);

    const byRef = new Map(res.extraMattressesToday.items.map((i) => [i.bookingReference, i]));
    expect(byRef.get("HEXB-EB")).toMatchObject({ kind: "confirmed", stayState: "in_house", roomNumber: "105", estimatedMattresses: 1 });
    expect(byRef.get("HEXB-3A")).toMatchObject({ kind: "possible", stayState: "in_house", roomNumber: "101", reasonLabel: "3 Adults" });
    expect(byRef.get("HEXB-LEG")).toMatchObject({ kind: "possible", stayState: "in_house", roomNumber: "102", reasonLabel: "3 Adults" });
    expect(byRef.get("HEXB-2A1C")).toMatchObject({ kind: "possible", stayState: "arriving", roomNumber: "Unassigned", reasonLabel: "2 Adults · 1 Child" });
    expect(byRef.has("HEXB-1A1C")).toBe(false);
    expect(byRef.has("HEXB-4A2R")).toBe(false);
    expect(byRef.has("HEXB-DEP")).toBe(false);
    expect(byRef.has("HEXB-CAN")).toBe(false);
    expect(byRef.has("HEXB-DAY")).toBe(false);
  });

  it("formats a clean WhatsApp message for Extra Mattresses Needed with room number, first name, and count", () => {
    const msg = buildExtraMattressesWhatsAppMessage({
      dateLabel: "27 Dec 2026",
      propertyName: "Hotel Excella",
      items: [
        { roomNumber: "101", guestName: "Mr Raviraj Sahu", estimatedMattresses: 1, kind: "confirmed" },
        { roomNumber: "Unassigned", guestName: "Manisha Ramagalla", estimatedMattresses: 2, kind: "possible" },
      ],
      totalEstimatedMattresses: 3,
    });

    expect(msg).toContain("*Extra Mattresses Needed · 27 Dec 2026* (Hotel Excella)");
    expect(msg).toContain("• Room 101 — Raviraj: 1 mattress (Confirmed)");
    expect(msg).toContain("• Unassigned — Manisha: 2 mattresses (Possible)");
    expect(msg).toContain("Total: 3 mattresses across 2 rooms");
  });
});
