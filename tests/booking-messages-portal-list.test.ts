import { describe, expect, it } from "vitest";
import { paymentLinkMessage } from "@/lib/booking-messages";
import type { BookingRow } from "@/lib/bookings-api";

describe("paymentLinkMessage portal capabilities list", () => {
  it("lists all Guest Portal capabilities including invoice download and arrival/departure details", () => {
    const booking = {
      id: "b1",
      booking_reference: "HEXB-199630",
      guest_name: "SYED SHABOODIN",
      phone: "9876543210",
      property_id: "hotel-excella",
      check_in: "2026-12-16",
      check_out: "2026-12-18",
      amount: 8000,
    } as unknown as BookingRow;

    const msg = paymentLinkMessage(booking, "https://guest.hotelexcella.in/portal/HEXB-199630");
    expect(msg).toContain("View Booking & Stay Details");
    expect(msg).toContain("Update Guest Details & Expected Arrival / Departure Time");
    expect(msg).toContain("Make Payments");
    expect(msg).toContain("Upload & Manage ID Documents");
    expect(msg).toContain("View / Download Invoice");
    expect(msg).toContain("Order Food");
    expect(msg).toContain("Raise Complaints");
    expect(msg).toContain("Submit a Review");
  });
});
