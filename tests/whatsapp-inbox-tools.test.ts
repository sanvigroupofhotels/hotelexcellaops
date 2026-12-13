import { describe, expect, it } from "vitest";
import { getRoomRate } from "../src/lib/mock-data";
import {
  LEAD_STAGES,
  buildLeadReceptionWhatsappUrl,
  buildWhatsAppInboxTemplates,
  directOfferAmount,
  leadRoomLines,
} from "../src/lib/whatsapp-inbox-tools";

describe("inbox booking prefill", () => {
  it("preserves mixed room counts and whole-party guests without locking stale 2250/2750 rates", () => {
    const lines = leadRoomLines({ room_type_name: "Oak × 1, Mapple × 1", rooms: 2, adults: 4, children: 1, check_in: "2026-11-25", check_out: "2026-11-26" });
    expect(lines.map((l) => [l.room_type, l.rooms])).toEqual([["Oak Room", 1], ["Mapple Room", 1]]);
    expect(lines[0]?.rate).toBeNull();
    expect(lines[1]?.rate).toBeNull();
    expect(getRoomRate("Oak Room", false)).toBe(2500);
    expect(getRoomRate("Mapple Room", false)).toBe(3000);
    expect(lines.reduce((s, l) => s + l.adults, 0)).toBe(4);
    expect(lines.reduce((s, l) => s + l.children, 0)).toBe(1);
    expect(lines[0]?.check_in).toBe("2026-11-25");
  });
  it("retains explicit room count without a multiplier label", () => {
    expect(leadRoomLines({ room_type_name: "Oak", rooms: 2, adults: 4, children: 0, check_in: null, check_out: null })[0]?.rooms).toBe(2);
  });
  it("accepts direct price only and rejects invalid offers", () => {
    expect(directOfferAmount("2200")).toBe(2200);
    for (const value of ["", "-1", "0", "NaN", "Infinity"]) expect(directOfferAmount(value)).toBeNull();
  });
  it("limits stages to the approved four choices", () => {
    expect([...LEAD_STAGES]).toEqual(["Price Quoted", "Followed Up", "Negotiating", "Call Back Later"]);
  });
  it("includes early check-in, late check-out, extra adults, and extra bed in Reply with Template and Reception dispatch link", () => {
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
    expect(quoteText).toContain("3 adults, 1 child");
    expect(quoteText).toContain("Extra Adults: 1");
    expect(quoteText).toContain("Early Check-In: Before 6:00 AM");
    expect(quoteText).toContain("Late Check-Out: After 4:00 PM");
    expect(quoteText).toContain("Extra Bed: 1");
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
});