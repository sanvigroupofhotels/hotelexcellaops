import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  resolveCrmDateRange,
  normalizeCrmChannel,
  computeCrmAnalytics,
  buildCrmCsv,
} from "../src/lib/crm-analytics";

describe("CRM Analytics engine", () => {
  describe("resolveCrmDateRange", () => {
    it("resolves today, 7d, month, 30d, and all presets accurately", () => {
      const today = "2026-12-21";
      expect(resolveCrmDateRange("today", today)).toEqual({
        from: "2026-12-21",
        to: "2026-12-21",
      });
      expect(resolveCrmDateRange("7d", today)).toEqual({
        from: "2026-12-15",
        to: "2026-12-21",
      });
      expect(resolveCrmDateRange("month", today)).toEqual({
        from: "2026-12-01",
        to: "2026-12-21",
      });
      expect(resolveCrmDateRange("30d", today)).toEqual({
        from: "2026-11-22",
        to: "2026-12-21",
      });
      expect(resolveCrmDateRange("all", today)).toEqual({
        from: null,
        to: null,
      });
    });
  });

  describe("normalizeCrmChannel", () => {
    it("maps canonical lead sources to channels and badges", () => {
      expect(normalizeCrmChannel("FabHotels")).toEqual({ channel: "FabHotels", badge: "FH" });
      expect(normalizeCrmChannel("fab hotel")).toEqual({ channel: "FabHotels", badge: "FH" });
      expect(normalizeCrmChannel("Hotelzify")).toEqual({ channel: "Hotelzify", badge: "H" });
      expect(normalizeCrmChannel("Dileep")).toEqual({ channel: "Dileep", badge: "D" });
      expect(normalizeCrmChannel("Dilip")).toEqual({ channel: "Dileep", badge: "D" });
      expect(normalizeCrmChannel("Shobhan")).toEqual({ channel: "Shobhan", badge: "S" });
      expect(normalizeCrmChannel("Walk-In")).toEqual({ channel: "Walk-In", badge: "W" });
      expect(normalizeCrmChannel(null)).toEqual({ channel: "Direct", badge: null });
      expect(normalizeCrmChannel("Direct")).toEqual({ channel: "Direct", badge: null });
    });
  });

  describe("computeCrmAnalytics", () => {
    const leads = [
      {
        id: "l1",
        created_at: "2026-12-20T10:00:00Z",
        status: "Converted",
        inbox_stage: "Negotiating",
        booking_id: "b1",
      },
      {
        id: "l2",
        created_at: "2026-12-19T10:00:00Z",
        status: "Open",
        inbox_stage: "Price Quoted",
      },
      {
        id: "l3",
        created_at: "2026-12-18T10:00:00Z",
        status: "Open",
        inbox_stage: "Followed Up",
      },
      {
        id: "l4",
        created_at: "2026-12-17T10:00:00Z",
        status: "Lost",
        lost_reason: "Price too high",
      },
      {
        id: "l5",
        created_at: "2026-12-16T10:00:00Z",
        status: "Abandoned",
        lost_reason: "No rooms available",
      },
      {
        // Outside 7d window
        id: "l6",
        created_at: "2026-11-01T10:00:00Z",
        status: "Open",
        inbox_stage: "Price Quoted",
      },
    ];

    const bookings = [
      {
        id: "b1",
        created_at: "2026-12-20T12:00:00Z",
        check_in: "2026-12-22",
        check_out: "2026-12-24",
        amount: 6000,
        lead_source: "FabHotels",
        guest_name: "Ramesh Kumar",
        phone: "9876543210",
        status: "Confirmed",
        deleted_at: null,
      },
      {
        id: "b2",
        created_at: "2026-12-19T12:00:00Z",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        amount: 3000,
        lead_source: "Dileep",
        guest_name: "Ramesh Kumar",
        phone: "+91 9876543210",
        status: "Advance Paid",
        deleted_at: null,
      },
      {
        id: "b3",
        created_at: "2026-12-18T12:00:00Z",
        check_in: "2026-12-19",
        check_out: "2026-12-20",
        amount: 4000,
        lead_source: "Walk-In",
        guest_name: "Suresh",
        phone: "9123456789",
        status: "Checked-Out",
        deleted_at: null,
      },
      {
        // Cancelled should be excluded
        id: "b4",
        created_at: "2026-12-18T12:00:00Z",
        check_in: "2026-12-19",
        check_out: "2026-12-20",
        amount: 5000,
        lead_source: "Hotelzify",
        guest_name: "Cancelled Guest",
        phone: "9000000001",
        status: "Cancelled",
        deleted_at: null,
      },
      {
        // Soft-deleted should be excluded
        id: "b5",
        created_at: "2026-12-18T12:00:00Z",
        check_in: "2026-12-19",
        check_out: "2026-12-20",
        amount: 5000,
        lead_source: "Shobhan",
        guest_name: "Deleted Guest",
        phone: "9000000002",
        status: "Confirmed",
        deleted_at: "2026-12-18T13:00:00Z",
      },
      {
        // No-Show should be excluded
        id: "b6",
        created_at: "2026-12-18T12:00:00Z",
        check_in: "2026-12-19",
        check_out: "2026-12-20",
        amount: 5000,
        lead_source: "Direct",
        guest_name: "NoShow Guest",
        phone: "9000000003",
        status: "No-Show",
        deleted_at: null,
      },
    ];

    it("computes funnel stages, lost reasons, channel metrics, and repeat guests accurately", () => {
      const res = computeCrmAnalytics({
        leads,
        bookings,
        preset: "7d",
        todayYmd: "2026-12-21",
      });

      expect(res.totalInquiries).toBe(5);
      expect(res.convertedLeads).toBe(1);
      expect(res.activeFollowUps).toBe(2);
      expect(res.lostOrAbandoned).toBe(2);
      expect(res.conversionRatePct).toBeCloseTo(20, 1);

      expect(res.funnel.map((f) => [f.key, f.count])).toEqual([
        ["captured", 5],
        ["followup", 2],
        ["converted", 1],
        ["lost", 2],
      ]);

      expect(res.lostReasons).toEqual(
        expect.arrayContaining([
          { reason: "Price too high", count: 1 },
          { reason: "No rooms available", count: 1 },
        ]),
      );

      // Only b1, b2, b3 are live
      expect(res.totalBookings).toBe(3);
      expect(res.totalRevenue).toBe(13000);

      const fab = res.channels.find((c) => c.channel === "FabHotels");
      expect(fab).toMatchObject({
        badge: "FH",
        bookingsCount: 1,
        roomNights: 2,
        revenue: 6000,
        abv: 6000,
      });

      // Ramesh Kumar has 2 stays (9876543210), Suresh has 1 stay
      expect(res.repeatGuestCount).toBe(1);
      expect(res.firstTimeGuestCount).toBe(1);
      expect(res.repeatGuestSharePct).toBeCloseTo(50, 1);
      expect(res.returningGuests).toHaveLength(1);
      expect(res.returningGuests[0]).toMatchObject({
        guestName: "Ramesh Kumar",
        totalStays: 2,
        totalSpend: 9000,
      });
    });
  });

  describe("buildCrmCsv", () => {
    it("escapes quotes, commas, and newlines per RFC-4180", () => {
      const csv = buildCrmCsv(
        ["Name", "Note"],
        [
          ['Ramesh "VIP"', "Line 1, Line 2"],
          ["Suresh", "Multi\nLine"],
        ],
      );
      expect(csv).toBe(
        'Name,Note\n"Ramesh ""VIP""","Line 1, Line 2"\nSuresh,"Multi\nLine"',
      );
    });
  });

  describe("analytics.tsx wiring", () => {
    it("uses live listLeads and listBookings instead of retired listQuotes and supports All Properties", () => {
      const analyticsPath = path.resolve(
        __dirname,
        "../src/routes/_authenticated/analytics.tsx",
      );
      const src = fs.readFileSync(analyticsPath, "utf8");
      expect(src).toContain("listLeads");
      expect(src).toContain("listBookings");
      expect(src).not.toContain("listQuotes");
      expect(src).toContain("isAllPropertiesMode");
    });
  });
});
