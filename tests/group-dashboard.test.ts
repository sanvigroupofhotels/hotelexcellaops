import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hasAdministratorAccess } from "@/lib/access-policy";
import {
  GROUP_PROPERTY_IDS,
  buildDateSeries,
  classifyCollectionMode,
  computeGroupDashboardMetrics,
  type GroupRoomRow,
} from "@/lib/group-dashboard";
import { DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID } from "@/lib/property-domain";

function makeRooms(propertyId: string, count: number, startNum: number): GroupRoomRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${propertyId}-rm-${idx + 1}`,
    property_id: propertyId,
    room_number: String(startNum + idx),
    room_type: propertyId === SUNRISE_INN_PROPERTY_ID ? (idx < 2 ? "Deluxe Single" : "Deluxe Double") : "Oak",
    active: true,
  }));
}

describe("Owner Group Consolidated Dashboard (All Properties)", () => {
  it("scopes strictly to hotel-excella and hotel-the-sunrise-inn", () => {
    expect(GROUP_PROPERTY_IDS).toEqual([DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID]);
  });

  it("classifies payment modes cleanly into cash, upi, gatewayCard, and other", () => {
    expect(classifyCollectionMode("Cash")).toBe("cash");
    expect(classifyCollectionMode("Counter Cash")).toBe("cash");
    expect(classifyCollectionMode("UPI")).toBe("upi");
    expect(classifyCollectionMode("Counter UPI")).toBe("upi");
    expect(classifyCollectionMode("GPay")).toBe("upi");
    expect(classifyCollectionMode("Card")).toBe("gatewayCard");
    expect(classifyCollectionMode("Razorpay")).toBe("gatewayCard");
    expect(classifyCollectionMode("Bank Transfer")).toBe("gatewayCard");
    expect(classifyCollectionMode("OTA")).toBe("other");
    expect(classifyCollectionMode("Hotelzify")).toBe("other");
  });

  it("aggregates combined 39-room occupancy, collections, dues, movements, and 7-day trend accurately", () => {
    const excellaRooms = makeRooms(DEFAULT_PROPERTY_ID, 24, 101);
    const sunriseRooms = makeRooms(SUNRISE_INN_PROPERTY_ID, 15, 201);
    const inactiveRoom: GroupRoomRow = {
      id: "inactive-rm",
      property_id: DEFAULT_PROPERTY_ID,
      room_number: "999",
      room_type: "Oak",
      active: false,
    };

    const metrics = computeGroupDashboardMetrics({
      activeDate: "2026-12-06",
      businessDate: "2026-12-06",
      calendarDate: "2026-12-06",
      properties: [
        { id: DEFAULT_PROPERTY_ID, name: "Hotel Excella", code: "HEX", booking_prefix: "HEXB-" },
        { id: SUNRISE_INN_PROPERTY_ID, name: "Hotel The Sunrise Inn", code: "TSI", booking_prefix: "TSIB-" },
      ],
      rooms: [...excellaRooms, ...sunriseRooms, inactiveRoom],
      bookings: [
        // Excella: checked-in multi-room booking (2 rooms occupied today, balance due)
        {
          id: "bk-hex-1",
          property_id: DEFAULT_PROPERTY_ID,
          booking_reference: "HEXB-1001",
          guest_name: "Arjun Rao",
          status: "Checked-In",
          check_in: "2026-12-05",
          check_out: "2026-12-08",
          adults: 3,
          children: 1,
          amount: 12000,
          advance_paid: 5000,
        },
        // Excella: arriving today & departing later, paid in full
        {
          id: "bk-hex-2",
          property_id: DEFAULT_PROPERTY_ID,
          booking_reference: "HEXB-1002",
          guest_name: "Priya Sen",
          status: "Confirmed",
          check_in: "2026-12-06",
          check_out: "2026-12-07",
          adults: 2,
          children: 0,
          amount: 4000,
          advance_paid: 4000,
        },
        // Excella: departing today & already Checked-Out (excluded from occupancy & open dues)
        {
          id: "bk-hex-3",
          property_id: DEFAULT_PROPERTY_ID,
          booking_reference: "HEXB-1003",
          guest_name: "Vikram Das",
          status: "Checked-Out",
          check_in: "2026-12-04",
          check_out: "2026-12-06",
          adults: 2,
          children: 0,
          amount: 6000,
          advance_paid: 5000,
        },
        // Excella: Cancelled stay (must be excluded everywhere)
        {
          id: "bk-hex-4",
          property_id: DEFAULT_PROPERTY_ID,
          booking_reference: "HEXB-1004",
          guest_name: "Cancelled Guest",
          status: "Cancelled",
          check_in: "2026-12-06",
          check_out: "2026-12-07",
          adults: 1,
          children: 0,
          amount: 3000,
          advance_paid: 0,
        },
        // Sunrise: checked-in today, balance due after extra charge
        {
          id: "bk-tsi-1",
          property_id: SUNRISE_INN_PROPERTY_ID,
          booking_reference: "TSIB-2001",
          guest_name: "Kavitha Nair",
          status: "Checked-In",
          check_in: "2026-12-06",
          check_out: "2026-12-08",
          adults: 2,
          children: 0,
          amount: 5000,
          advance_paid: 2000,
        },
        // Sunrise: checked-in yesterday, departing today
        {
          id: "bk-tsi-2",
          property_id: SUNRISE_INN_PROPERTY_ID,
          booking_reference: "TSIB-2002",
          guest_name: "Ramesh Iyer",
          status: "Checked-In",
          check_in: "2026-12-04",
          check_out: "2026-12-06",
          adults: 2,
          children: 1,
          amount: 5000,
          advance_paid: 1500,
        },
      ],
      items: [
        {
          id: "it-hex-1a",
          booking_id: "bk-hex-1",
          property_id: DEFAULT_PROPERTY_ID,
          position: 0,
          room_type: "Oak",
          assigned_room_id: excellaRooms[0].id,
          check_in: "2026-12-05",
          check_out: "2026-12-08",
        },
        {
          id: "it-hex-1b",
          booking_id: "bk-hex-1",
          property_id: DEFAULT_PROPERTY_ID,
          position: 1,
          room_type: "Oak",
          assigned_room_id: excellaRooms[1].id,
          check_in: "2026-12-05",
          check_out: "2026-12-08",
        },
        {
          id: "it-hex-2",
          booking_id: "bk-hex-2",
          property_id: DEFAULT_PROPERTY_ID,
          position: 0,
          room_type: "Oak",
          assigned_room_id: excellaRooms[2].id,
          check_in: "2026-12-06",
          check_out: "2026-12-07",
        },
        {
          id: "it-tsi-1",
          booking_id: "bk-tsi-1",
          property_id: SUNRISE_INN_PROPERTY_ID,
          position: 0,
          room_type: "Deluxe Double",
          assigned_room_id: sunriseRooms[2].id,
          check_in: "2026-12-06",
          check_out: "2026-12-08",
        },
      ],
      assignments: [
        {
          id: "as-hex-1a",
          booking_id: "bk-hex-1",
          item_id: "it-hex-1a",
          room_id: excellaRooms[0].id,
          start_date: "2026-12-05",
          end_date: "2026-12-08",
        },
        {
          id: "as-hex-1b",
          booking_id: "bk-hex-1",
          item_id: "it-hex-1b",
          room_id: excellaRooms[1].id,
          start_date: "2026-12-05",
          end_date: "2026-12-08",
        },
        {
          id: "as-hex-2",
          booking_id: "bk-hex-2",
          item_id: "it-hex-2",
          room_id: excellaRooms[2].id,
          start_date: "2026-12-06",
          end_date: "2026-12-07",
        },
        {
          id: "as-tsi-1",
          booking_id: "bk-tsi-1",
          item_id: "it-tsi-1",
          room_id: sunriseRooms[2].id,
          start_date: "2026-12-06",
          end_date: "2026-12-08",
        },
      ],
      charges: [
        { booking_id: "bk-tsi-1", amount: 500 },
      ],
      payments: [
        // 2026-12-06 IST: Cash + UPI + Razorpay + refund
        { booking_id: "bk-hex-1", amount: 3000, payment_mode: "Cash", occurred_at: "2026-12-06T04:00:00Z" },
        // Late UTC on Dec 5 = 00:45 IST on Dec 6!
        { booking_id: "bk-hex-2", amount: 4000, payment_mode: "UPI", occurred_at: "2026-12-05T19:15:00Z" },
        { booking_id: "bk-hex-3", amount: 1000, payment_mode: "Card", is_refund: true, occurred_at: "2026-12-06T06:00:00Z" },
        { booking_id: "bk-tsi-1", amount: 2000, payment_mode: "Razorpay", occurred_at: "2026-12-06T07:00:00Z" },
        { booking_id: "bk-tsi-2", amount: 1500, payment_mode: "Cash", occurred_at: "2026-12-05T08:00:00Z" },
      ],
      cashTransactions: [
        { property_id: DEFAULT_PROPERTY_ID, kind: "receipt", amount: 8000, active: true },
        { property_id: DEFAULT_PROPERTY_ID, kind: "expense", amount: 1500, active: true },
        { property_id: SUNRISE_INN_PROPERTY_ID, kind: "receipt", amount: 3200, active: true },
        { property_id: SUNRISE_INN_PROPERTY_ID, kind: "expense", amount: 200, active: false },
      ],
      trendDates: buildDateSeries("2026-12-06", 7),
    });

    // Combined Occupancy: 3 Excella + 1 Sunrise = 4 / 39 (note bk-tsi-2 checks out 2026-12-06 so does not cover 2026-12-06 night)
    expect(metrics.occupancy.totalRooms).toBe(39);
    expect(metrics.occupancy.occupiedRooms).toBe(4);
    expect(metrics.occupancy.occupancyPct).toBeCloseTo(10.3, 1);

    const excella = metrics.properties.find((p) => p.propertyId === DEFAULT_PROPERTY_ID)!;
    const sunrise = metrics.properties.find((p) => p.propertyId === SUNRISE_INN_PROPERTY_ID)!;
    expect(excella.totalRooms).toBe(24);
    expect(excella.occupiedRooms).toBe(3);
    expect(sunrise.totalRooms).toBe(15);
    expect(sunrise.occupiedRooms).toBe(1);

    // Collections on 2026-12-06 IST: Cash 3000, UPI 4000, Gateway/Card (2000 - 1000) = 1000 => 8000 total
    expect(metrics.collections.cash).toBe(3000);
    expect(metrics.collections.upi).toBe(4000);
    expect(metrics.collections.gatewayCard).toBe(1000);
    expect(metrics.collections.total).toBe(8000);
    expect(excella.collections.total).toBe(6000);
    expect(sunrise.collections.total).toBe(2000);
    expect(metrics.collections.cashDrawerBalance).toBe(9700); // (8000 - 1500) + 3200

    // Outstanding Dues: bk-hex-1 (7000) + bk-tsi-1 (5000 + 500 - 2000 = 3500) + bk-tsi-2 (3500) = 14000
    expect(metrics.outstandingDues).toBe(14000);
    expect(metrics.pendingFolioCount).toBe(3);
    expect(metrics.topPendingFolios[0].bookingReference).toBe("HEXB-1001");
    expect(metrics.topPendingFolios[0].balance).toBe(7000);
    expect(metrics.topPendingFolios.map((f) => f.bookingReference)).toContain("TSIB-2001");
    expect(metrics.topPendingFolios.map((f) => f.bookingReference)).not.toContain("HEXB-1003");

    // Movements: Arrivals today = bk-hex-2 + bk-tsi-1 = 2; Departures = bk-hex-3 + bk-tsi-2 = 2
    expect(metrics.movements.arrivalsToday).toBe(2);
    expect(metrics.movements.departuresToday).toBe(2);
    // In-house guests (Checked-In): bk-hex-1 (4) + bk-tsi-1 (2) + bk-tsi-2 (3) = 9
    expect(metrics.movements.inHouseGuests).toBe(9);
    expect(metrics.movements.inHouseStays).toBe(3);

    // 7-day trend spans Dec 30 -> Dec 06 with Dec 05 collections reflected on Dec 05
    expect(metrics.trend7d).toHaveLength(7);
    expect(metrics.trend7d[5].date).toBe("2026-12-05");
    expect(metrics.trend7d[5].sunriseCollections).toBe(1500);
    expect(metrics.trend7d[6].date).toBe("2026-12-06");
    expect(metrics.trend7d[6].collections).toBe(8000);
  });

  it("enforces Owner/Admin-only read-only RLS contract in server function & route", () => {
    expect(hasAdministratorAccess(["owner"])).toBe(true);
    expect(hasAdministratorAccess(["admin"])).toBe(true);
    expect(hasAdministratorAccess(["fo_staff"])).toBe(false);
    expect(hasAdministratorAccess(["housekeeping"])).toBe(false);

    const serverSrc = readFileSync(resolve(process.cwd(), "src/lib/owner-dashboard.functions.ts"), "utf8");
    const groupFnIdx = serverSrc.indexOf("getGroupDashboardMetrics");
    const groupFnSrc = serverSrc.slice(groupFnIdx);
    expect(groupFnSrc).not.toContain("supabaseAdmin");
    expect(groupFnSrc).toContain("hasAdministratorAccess");
    expect(groupFnSrc).toContain("reporting.analytics.view");

    const routeSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/group-dashboard.tsx"), "utf8");
    expect(routeSrc).toContain("Group Consolidated View · Sanvi Group of Hotels");
    expect(routeSrc).toContain("useUserRole");
    expect(routeSrc).toContain("usePermissions");
    expect(routeSrc).not.toContain(".insert(");
    expect(routeSrc).not.toContain(".update(");
    expect(routeSrc).not.toContain(".delete(");
  });
});
