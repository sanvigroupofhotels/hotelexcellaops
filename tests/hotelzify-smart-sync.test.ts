import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PARSERS, detectOtaLeadSource } from "@/lib/ota-email-parser";
import { buildOtaGmailQuery, buildOtaImport, DEFAULT_OTA_CATEGORY_MAP, normalizeSenderEmails } from "@/lib/ota-import-rules";
import { buildOtaSmartLinkPatch, findExistingBookingForOtaSync, phoneKey } from "@/lib/ota-smart-sync";

describe("Hotelzify Smart Sync & Parser", () => {
  it("parses Hotelzify sample email with online payment, taxes-inclusive fields, and 6 guests", () => {
    const email = [
      "Booking ID: 900611",
      "Booking Status: Confirmed",
      "Guest Name: Muthukrishnan T",
      "Mobile: +91 9900269069",
      "Check In: 25 Dec 2026",
      "Check Out: 28 Dec 2026",
      "Guests: 6",
      "Room Name: Deluxe Room",
      "Total Amount (Incl. of Taxes): ₹25,311.57",
      "Amount Paid (Incl. of Taxes): ₹25,311.57",
      "Amount To Pay (Incl. of Taxes): ₹0",
      "Payment Mode: online",
    ].join("\n");

    const { booking, errors } = PARSERS.hotelzify(email, "Booking Confirmation - 900611", {});
    expect(errors).toEqual([]);
    expect(booking).toMatchObject({
      external_ref: "900611",
      guest_name: "Muthukrishnan T",
      check_in: "2026-12-25",
      check_out: "2026-12-28",
      guests: 6,
      amount_paid: 25311.57,
      payment_mode: "online",
      booking_status: "Confirmed",
    });

    const plan = buildOtaImport(
      {
        room_details: "",
        rooms: null,
        guests: booking!.guests,
        check_in: booking!.check_in,
        check_out: booking!.check_out,
        total_amount: booking!.total_amount,
        payment_mode: booking!.payment_mode,
        amount_paid: booking!.amount_paid,
        balance_due: booking!.balance_due,
      },
      0.05,
      DEFAULT_OTA_CATEGORY_MAP,
    );
    expect(plan.room).toEqual({ rooms: 3, room_type: "Oak Room" });
    expect(plan.advance).toBe(25311.57);
  });

  it("deduplicates by phone number + overlapping stay dates when external_ref is not yet linked", async () => {
    const existingRow = {
      id: "booking-existing-1",
      phone: "+919900269069",
      email: null,
      customer_id: "cust-1",
      advance_paid: 0,
      status: "Pending",
      property_id: "hotel-excella",
      external_ref: null,
      integration_id: null,
    };

    const calls: string[] = [];
    const makeChain = (stepResult: any) => {
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          calls.push(`eq:${col}=${val}`);
          return chain;
        },
        is: () => chain,
        not: () => chain,
        ilike: (col: string, val: any) => {
          calls.push(`ilike:${col}=${val}`);
          return chain;
        },
        lt: () => chain,
        gt: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: stepResult, error: null }),
      };
      return chain;
    };

    let step = 0;
    const supabaseMock = {
      from: () => {
        step++;
        // Step A (by external_ref) returns null; Step B (by phone + overlap) returns existingRow
        return makeChain(step === 1 ? null : existingRow);
      },
    };

    expect(phoneKey("+91 99002-69069")).toBe("9900269069");

    const found = await findExistingBookingForOtaSync(supabaseMock, {
      integrationId: "intg-hotelzify",
      propertyId: "hotel-excella",
      externalRef: "900611",
      phone: "+919900269069",
      guestName: "Muthukrishnan T",
      checkIn: "2026-12-25",
      checkOut: "2026-12-28",
    });

    expect(found.matchType).toBe("phone_overlap");
    expect(found.booking?.id).toBe("booking-existing-1");
    expect(calls).toContain("ilike:phone=%9900269069%");

    const patch = buildOtaSmartLinkPatch(found.booking!, {
      externalRef: "900611",
      integrationId: "intg-hotelzify",
      incomingStatus: "Confirmed",
    });
    expect(patch).toEqual({
      external_ref: "900611",
      integration_id: "intg-hotelzify",
      status: "Confirmed",
    });
  });

  it("uses 14d default lookback in buildOtaGmailQuery", () => {
    expect(buildOtaGmailQuery({ sender: "bookings@hotelzify.com" })).toBe(
      "from:bookings@hotelzify.com newer_than:14d",
    );
  });

  it("enables smart updates by default and processes all sender emails across all OTA providers", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/ota-email-sync-runner.ts"),
      "utf8",
    );
    expect(src).toContain("const allowUpdates: boolean = cfg.allow_updates !== false;");
    expect(src).toContain("cfg.strict_subject_filters === true && Array.isArray(cfg.subject_filters)");
    expect(src).toContain("!staffEdited");
  });

  it("builds multi-sender Gmail queries and auto-detects OTA lead sources", () => {
    expect(
      normalizeSenderEmails(["bookings@fabhotels.com", "reservations@booking.com, bookings@fabhotels.com"]),
    ).toEqual(["bookings@fabhotels.com", "reservations@booking.com"]);

    expect(
      buildOtaGmailQuery({
        senders: ["bookings@fabhotels.com", "reservations@booking.com"],
        days: 14,
      }),
    ).toBe("from:(bookings@fabhotels.com OR reservations@booking.com) newer_than:14d");

    expect(detectOtaLeadSource("bookings@fabhotels.com", "Reservation", "", "OTA", "custom")).toBe("FabHotels");
    expect(detectOtaLeadSource("noreply@booking.com", "New booking", "", "OTA", "custom")).toBe("Booking.com");
    expect(detectOtaLeadSource("custom@partner.com", "Booking", "", "Direct Partner", "custom")).toBe("Direct Partner");
  });
});
