import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  computeFabHotelsRateDiscrepancy,
  buildFabHotelsPriceAdjustmentEmail,
  FABHOTELS_PRICE_ADJUSTMENT_CC,
  type FabHotelsRateRule,
} from "@/lib/fabhotels-rates";

const SAMPLE_RULES: FabHotelsRateRule[] = [
  {
    id: "rule-deluxe-festive",
    start_date: "2026-12-22",
    end_date: "2027-01-05",
    room_type: "Deluxe Room",
    single_rate_incl_gst: 3360,
    double_rate_incl_gst: 3920,
    notes: "Festive Season rates approved by Pratibha Tiwari",
    active: true,
  },
  {
    id: "rule-exec-festive",
    start_date: "2026-12-22",
    end_date: "2027-01-05",
    room_type: "Executive Room",
    single_rate_incl_gst: 3920,
    double_rate_incl_gst: 4480,
    active: true,
  },
];

describe("FabHotels Rate Discrepancy & Price Adjustment", () => {
  it("detects Single occupancy GST-inclusive shortfall accurately", () => {
    const res = computeFabHotelsRateDiscrepancy(
      {
        id: "b-1",
        lead_source: "OTA:FabHotels",
        booking_reference: "HEXB-FAB01",
        status: "Confirmed",
        check_in: "2026-12-24",
        check_out: "2026-12-26", // 2 nights
        adults: 1,
        amount: 5000, // ₹2,500/night incl GST
        room_details: "Deluxe Room",
      },
      [{ room_type: "Deluxe Room", rooms: 1, adults: 1, item_status: "Confirmed" }],
      SAMPLE_RULES,
      [],
    );

    expect(res.occupancyLabel).toBe("Single");
    expect(res.nights).toBe(2);
    expect(res.bookedRateInclGst).toBe(2500);
    expect(res.agreedRateInclGst).toBe(3360);
    expect(res.shortfallPerNight).toBe(860);
    expect(res.totalShortfallInclGst).toBe(1720);
    expect(res.hasDiscrepancy).toBe(true);
    expect(res.isResolved).toBe(false);
  });

  it("detects Double occupancy GST-inclusive shortfall across multiple rooms", () => {
    const res = computeFabHotelsRateDiscrepancy(
      {
        id: "b-2",
        ota_provider: "FabHotels",
        booking_reference: "HEXB-FAB02",
        status: "Checked-In",
        check_in: "2026-12-25",
        check_out: "2026-12-27", // 2 nights
        adults: 4, // 2 rooms * 2 adults = Double
        amount: 14000, // 14000 / (2 nights * 2 rooms) = ₹3,500/night
        room_details: "Executive Room × 2",
      },
      [
        { room_type: "Executive Room", rooms: 1, adults: 2, item_status: "Checked-In" },
        { room_type: "Executive Room", rooms: 1, adults: 2, item_status: "Confirmed" },
      ],
      SAMPLE_RULES,
      [],
    );

    expect(res.occupancyLabel).toBe("Double");
    expect(res.rooms).toBe(2);
    expect(res.nights).toBe(2);
    expect(res.bookedRateInclGst).toBe(3500);
    expect(res.agreedRateInclGst).toBe(4480);
    expect(res.shortfallPerNight).toBe(980);
    expect(res.totalShortfallInclGst).toBe(3920);
    expect(res.hasDiscrepancy).toBe(true);
  });

  it("returns no discrepancy when booked rate meets or exceeds agreed rate", () => {
    const res = computeFabHotelsRateDiscrepancy(
      {
        id: "b-3",
        lead_source: "FabHotels",
        status: "Confirmed",
        check_in: "2026-12-24",
        check_out: "2026-12-25",
        adults: 2,
        amount: 4000,
        room_details: "Deluxe Room",
      },
      [{ room_type: "Deluxe Room", rooms: 1, adults: 2, item_status: "Confirmed" }],
      SAMPLE_RULES,
      [],
    );

    expect(res.hasDiscrepancy).toBe(false);
    expect(res.shortfallPerNight).toBe(0);
    expect(res.totalShortfallInclGst).toBe(0);
  });

  it("clears discrepancy when fabhotels_price_adjustment_resolved activity exists", () => {
    const res = computeFabHotelsRateDiscrepancy(
      {
        id: "b-4",
        lead_source: "FabHotels",
        status: "Confirmed",
        check_in: "2026-12-24",
        check_out: "2026-12-26",
        adults: 1,
        amount: 5000,
        room_details: "Deluxe Room",
      },
      [{ room_type: "Deluxe Room", rooms: 1, adults: 1, item_status: "Confirmed" }],
      SAMPLE_RULES,
      [{ action: "fabhotels_price_adjustment_resolved", deleted_at: null }],
    );

    expect(res.isResolved).toBe(true);
    expect(res.hasDiscrepancy).toBe(false);
    expect(res.totalShortfallInclGst).toBe(1720);
  });

  it("builds exact GST-inclusive price adjustment email subject, recipients, and body", () => {
    const email = buildFabHotelsPriceAdjustmentEmail({
      externalRef: "FAB-998877",
      guestName: "Rohan Sharma",
      checkIn: "2026-12-24",
      checkOut: "2026-12-26",
      nights: 2,
      roomType: "Deluxe Room",
      occupancyLabel: "Single",
      bookedRateInclGst: 2500,
      agreedRateInclGst: 3360,
      totalShortfallInclGst: 1720,
      hotelName: "Hotel Excella",
    });

    expect(email.subject).toBe("Adjust price per Contract - FAB-998877 (Rohan Sharma)");
    expect(email.to).toBe("inventory@fabhotels.com");
    expect(email.cc).toEqual(["pratibha.tiwari@fabhotels.com"]);
    expect(email.cc).not.toContain("hotelexcellavizag@gmail.com");
    expect(email.text).toContain("Booking id - FAB-998877");
    expect(email.text).toContain("Guest name - Rohan Sharma");
    expect(email.text).toContain("Stay Dates - 2026-12-24 to 2026-12-26 (2 Night(s))");
    expect(email.text).toContain("Room Type - Deluxe Room (Single Occupancy)");
    expect(email.text).toContain("Booked Rate (Incl. GST) - ₹2,500/night");
    expect(email.text).toContain("Agreed / Requested Tariff (Incl. GST) - ₹3,360/night");
    expect(email.text).toContain("Total Price Difference Due (Incl. GST) - ₹1,720");
  });

  it("wires BookingPopover in house-view.tsx, bookings_.$id.tsx, bookings.tsx, and app-sidebar.tsx", () => {
    const root = process.cwd();
    const houseViewSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    const detailSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    const listSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/bookings.tsx"),
      "utf8",
    );
    const sidebarSrc = fs.readFileSync(
      path.join(root, "src/components/app-sidebar.tsx"),
      "utf8",
    );

    expect(houseViewSrc).toContain("Request Fab check-in");
    expect(houseViewSrc).toContain("FabHotelsPriceAdjustmentDialog");
    expect(houseViewSrc).toContain("activities={bookingActivities}");
    expect(houseViewSrc).toContain("FabHotelsResolveDiscrepancyDialog");
    expect(detailSrc).toContain("FabHotels Rate Discrepancy Detected");
    expect(detailSrc).toContain("Request Price Adjustment");
    expect(detailSrc).toContain("activities={bookingActivities}");
    expect(detailSrc).toContain("Mark Discrepancy Resolved");
    expect(listSrc).toContain("Rate Discrepancy");
    expect(sidebarSrc).toContain("/rates/fabhotels");
    expect(sidebarSrc).toContain("FabHotel Rates");

    const routeTreeSrc = fs.readFileSync(
      path.join(root, "src/routeTree.gen.ts"),
      "utf8",
    );
    expect(routeTreeSrc).toContain("id: '/rates_/fabhotels'");
    expect(routeTreeSrc).not.toContain("AuthenticatedRatesRouteChildren");
  });
});
