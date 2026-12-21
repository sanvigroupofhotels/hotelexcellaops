import { describe, expect, it } from "vitest";
import { getRoomRate } from "../src/lib/mock-data";
import {
  LEAD_STAGES,
  buildLeadReceptionWhatsappUrl,
  buildWhatsAppInboxTemplates,
  directOfferAmount,
  leadRoomLines,
  normalizeQuoteAdvance,
} from "../src/lib/whatsapp-inbox-tools";

describe("inbox booking prefill", () => {
  it("preserves mixed room counts and whole-party guests without locking stale 2250/2750 rates", () => {
    const lines = leadRoomLines({
      room_type_name: "Oak × 1, Mapple × 1",
      rooms: 2,
      adults: 4,
      children: 1,
      check_in: "2026-11-25",
      check_out: "2026-11-26",
    });
    expect(lines.map((l) => [l.room_type, l.rooms])).toEqual([
      ["Oak Room", 1],
      ["Mapple Room", 1],
    ]);
    expect(lines[0]?.rate).toBeNull();
    expect(lines[1]?.rate).toBeNull();
    expect(getRoomRate("Oak Room", false)).toBe(2500);
    expect(getRoomRate("Mapple Room", false)).toBe(3000);
    expect(lines.reduce((s, l) => s + l.adults, 0)).toBe(4);
    expect(lines.reduce((s, l) => s + l.children, 0)).toBe(1);
    expect(lines[0]?.check_in).toBe("2026-11-25");
  });

  it("retains explicit room count without a multiplier label", () => {
    expect(
      leadRoomLines({ room_type_name: "Oak", rooms: 2, adults: 4, children: 0, check_in: null, check_out: null })[0]
        ?.rooms,
    ).toBe(2);
  });

  it("accepts direct price only and rejects invalid offers", () => {
    expect(directOfferAmount("2200")).toBe(2200);
    for (const value of ["", "-1", "0", "NaN", "Infinity"]) expect(directOfferAmount(value)).toBeNull();
  });

  it("limits stages to the approved four choices", () => {
    expect([...LEAD_STAGES]).toEqual(["Price Quoted", "Followed Up", "Negotiating", "Call Back Later"]);
  });

  it("1. renders standard stay with no extras and no offer cleanly", () => {
    const tpls = buildWhatsAppInboxTemplates(
      {
        guest_name: "Priya Sharma",
        phone: "+919876543210",
        check_in: "2026-12-20",
        check_out: "2026-12-22",
        adults: 2,
        children: 0,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 5250,
        property_id: "hotel-excella",
      },
      null,
      { propertyId: "hotel-excella", propertyName: "Hotel Excella", phone: "+91 9985908131" },
    );
    const quote = tpls.find((t) => t.key === "quote")?.text ?? "";
    expect(quote).toContain("Hello Priya Sharma,");
    expect(quote).toContain("*Your Stay at Hotel Excella*");
    expect(quote).toContain("• Nights: 2");
    expect(quote).toContain("• Guests: 2 Adults");
    expect(quote).toContain("• Rooms: Oak Room × 1");
    expect(quote).toContain("2 nights × 1 Oak Room × 2,500: ₹5,000");
    expect(quote).not.toContain("• 2 nights ×");
    expect(quote).toContain("Total Price: ₹5,250 incl. taxes");
    expect(quote).not.toContain("Early check-in");
    expect(quote).not.toContain("Late checkout");
    expect(quote).not.toContain("Extra adult");
    expect(quote).not.toContain("You Save");
    expect(quote).not.toContain("Original Price");
    expect(quote).toContain("Please reply CONFIRM to proceed.");
    expect(quote).toContain("For assistance, call Reception: +91 9985908131");
  });

  it("2. includes early check-in, late check-out, extra adults, extra bed, and guest notes", () => {
    const tpls = buildWhatsAppInboxTemplates(
      {
        id: "lead-1",
        guest_name: "Arjun Verma",
        phone: "+919876543210",
        check_in: "2026-12-20",
        check_out: "2026-12-22",
        adults: 3,
        children: 1,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 7200,
        property_id: "hotel-excella",
        notes:
          "[Hotel Excella] Unsubmitted WhatsApp quote request. Before 6:00 AM (05:30 AM); After 4:00 PM (06:00 PM); Extra Bed: 1; Need sea-facing floor",
      },
      null,
      { propertyId: "hotel-excella", propertyName: "Hotel Excella" },
    );
    const quoteText = tpls.find((t) => t.key === "quote")?.text ?? "";
    expect(quoteText).toContain("3 Adults, 1 Child");
    expect(quoteText).toContain("Early check-in: Before 6:00 AM (full day) (05:30)");
    expect(quoteText).toContain("Late checkout: After 4:00 PM");
    expect(quoteText).toContain("Extra adult charge (1)");
    expect(quoteText).toContain("Extra bed: 1");
    expect(quoteText).toContain("Need sea-facing floor");

    const dispatchUrl = buildLeadReceptionWhatsappUrl({
      guest_name: "Arjun Verma",
      phone: "+919876543210",
      check_in: "2026-12-20",
      check_out: "2026-12-22",
      adults: 3,
      rooms: 1,
      room_type_name: "Oak Room",
      property_id: "hotel-the-sunrise-inn",
      notes: "6:00 AM – 8:00 AM",
    });
    expect(dispatchUrl).toContain("https://wa.me/919985908131?text=");
    expect(decodeURIComponent(dispatchUrl)).toContain("Hotel The Sunrise Inn");
    expect(decodeURIComponent(dispatchUrl)).toContain("Extra Adults: 1");
    expect(decodeURIComponent(dispatchUrl)).toContain("Early Check-In");
  });

  it("3. shows Total Price and Discounted Total when offer < original", () => {
    const quote = buildWhatsAppInboxTemplates(
      { guest_name: "Yash", check_in: "2026-12-16", check_out: "2026-12-18", adults: 2, rooms: 1, room_type_name: "Oak Room", estimated_total: 9000 },
      8000,
    )[0].text;
    expect(quote).toContain("Total Price: ₹9,000 incl. taxes");
    expect(quote).toContain("*Discounted Total  : 8,000*");
  });

  it("4. shows only final price when offer equals original", () => {
    const quote = buildWhatsAppInboxTemplates(
      { guest_name: "Yash", check_in: "2026-12-16", check_out: "2026-12-18", adults: 2, rooms: 1, room_type_name: "Oak Room", estimated_total: 9000 },
      9000,
    )[0].text;
    expect(quote).toContain("Total Price: ₹9,000 incl. taxes");
    expect(quote).not.toContain("Discounted Total");
    expect(quote).not.toContain("~");
  });

  it("5. shows only final price when offer is above original (no negative saving)", () => {
    const quote = buildWhatsAppInboxTemplates(
      { guest_name: "Yash", check_in: "2026-12-16", check_out: "2026-12-18", adults: 2, rooms: 1, room_type_name: "Oak Room", estimated_total: 9000 },
      10500,
    )[0].text;
    expect(quote).toContain("Total Price: ₹10,500 incl. taxes");
    expect(quote).not.toContain("Discounted Total");
    expect(quote).not.toContain("-₹");
  });

  it("6. calculates balance from valid ₹1,000 advance", () => {
    const quote = buildWhatsAppInboxTemplates(
      { guest_name: "Yash", check_in: "2026-12-16", check_out: "2026-12-18", adults: 2, rooms: 1, room_type_name: "Oak Room", estimated_total: 9000 },
      8000,
      { advanceAmount: 1000 },
    )[0].text;
    expect(quote).toContain("Advance to Confirm: ₹1,000");
    expect(quote).toContain("Balance at Hotel: ₹7,000");
  });

  it("7. blocks invalid advance above total", () => {
    const res = normalizeQuoteAdvance(9500, 8000);
    expect(res.value).toBeNull();
    expect(res.error).toContain("cannot exceed");

    const quote = buildWhatsAppInboxTemplates(
      { guest_name: "Yash", check_in: "2026-12-16", check_out: "2026-12-18", adults: 2, rooms: 1, room_type_name: "Oak Room", estimated_total: 8000 },
      null,
      { advanceAmount: 9500 },
    )[0].text;
    expect(quote).not.toContain("Advance to Confirm");
    expect(quote).not.toContain("Balance at Hotel");
  });

  it("8. includes existing portal payment URL for converted bookings", () => {
    const quote = buildWhatsAppInboxTemplates(
      {
        guest_name: "Yash",
        booking_id: "b-123",
        check_in: "2026-12-16",
        check_out: "2026-12-18",
        adults: 2,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 8000,
      },
      null,
      { paymentLinkUrl: "https://guest.hotelexcella.in/portal/HEXB-123456" },
    )[0].text;
    expect(quote).toContain("https://guest.hotelexcella.in/portal/HEXB-123456");
  });

  it("9. never includes a payment URL for open enquiries and omits UPI when unconfigured", () => {
    const quoteNoUpi = buildWhatsAppInboxTemplates(
      {
        guest_name: "Yash",
        check_in: "2026-12-16",
        check_out: "2026-12-18",
        adults: 2,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 8000,
      },
      null,
      { paymentLinkUrl: "https://guest.hotelexcella.in/portal/SHOULD-NOT-APPEAR", phone: "+91 9985908131" },
    )[0].text;
    expect(quoteNoUpi).not.toContain("/portal/");
    expect(quoteNoUpi).not.toContain("UPI for advance:");
    expect(quoteNoUpi).toContain("For assistance, call Reception: +91 9985908131");

    const quoteWithUpi = buildWhatsAppInboxTemplates(
      {
        guest_name: "Yash",
        check_in: "2026-12-16",
        check_out: "2026-12-18",
        adults: 2,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 8000,
      },
      null,
      { upiId: "excella@okicici" },
    )[0].text;
    expect(quoteWithUpi).not.toContain("/portal/");
    expect(quoteWithUpi).toContain("UPI for advance: excella@okicici");
  });

  it("10. uses live roomRates and rateOverrides instead of static mock-data tariffs", () => {
    const quote = buildWhatsAppInboxTemplates(
      {
        guest_name: "Priya",
        property_id: "hotel-the-sunrise-inn",
        check_in: "2026-12-22", // Tuesday (weekday)
        check_out: "2026-12-24", // 2 nights (Tue, Wed)
        adults: 2,
        rooms: 2,
        room_type_name: "Deluxe Double",
        estimated_total: 8800,
      },
      null,
      {
        roomRates: [
          {
            id: "r1",
            property_id: "hotel-the-sunrise-inn",
            room_type: "Deluxe Double",
            default_rate: 2000,
            weekday_rate: 2100,
            weekend_rate: 2500,
          } as any,
        ],
        rateOverrides: [
          {
            id: "ov1",
            property_id: "hotel-the-sunrise-inn",
            room_type: "Deluxe Double",
            date: "2026-12-23",
            rate: 2300,
          } as any,
        ],
      },
    )[0].text;

    // Average of 2100 (Dec 22) and 2300 (Dec 23) = 2200/night × 2 rooms × 2 nights = 8,800
    expect(quote).toContain("2 nights × 2 Deluxe Double × 2,200: ₹8,800");
    expect(quote).toContain("Total Price: ₹8,800 incl. taxes");
  });
});
