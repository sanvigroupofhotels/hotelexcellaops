import { describe, expect, it } from "vitest";
import { buildOtaImport, resolveOtaRooms, otaPaymentAmount, DEFAULT_OTA_CATEGORY_MAP, defaultRoomCategoryMapForProperty } from "@/lib/ota-import-rules";
import { computePricing, formatGuestParty } from "@/lib/pricing";
import { buildLeadReceptionWhatsappUrl } from "@/lib/whatsapp-inbox-tools";
import { canCaptureWhatsAppLead } from "@/lib/whatsapp-lead-capture";
import { parseGeneric, HOTELZIFY_DEFAULTS, PARSERS } from "@/lib/ota-email-parser";
import { resolveNotificationRoute } from "@/lib/notification-routing";

const booking = { room_details: "3 Deluxe Room", guests: 5, check_in: "2026-11-28", check_out: "2026-12-01", total_amount: 14601, payment_mode: "Pay @ Hotel" };
describe("OTA import rules", () => {
  it("parses future providers using configured aliases", () => {
    const email = "Reservation code: ABC123\nTraveller: Guest Test\nArrive: 2026-11-28\nDepart: 2026-12-01\nUnits: 3\nCategory: Deluxe Room\nHeads: 5\nGross: 14601\nSettlement: Prepaid";
    const parsed = parseGeneric(email, "Confirmed reservation", HOTELZIFY_DEFAULTS, {
      booking_id: ["Reservation code"], guest_name: ["Traveller"], check_in: ["Arrive"], check_out: ["Depart"],
      rooms: ["Units"], room_details: ["Category"], guests: ["Heads"], total_amount: ["Gross"], payment_mode: ["Settlement"],
    }, { statusFromSubject: true });
    expect(parsed.booking).toMatchObject({ rooms: "3", payment_mode: "Prepaid", total_amount: 14601, guests: 5 });
  });
  it("parses FabHotels room prefix and GST-inclusive money, not tax percentages", () => {
    const parsed = PARSERS.fabhotels("Booking ID: TU7C6I\nNAME OF GUEST: AVIJIT MAITY\nCHECKIN DATE: 28 NOV 26\nCHECKOUT DATE: 01 DEC 26\nTOTAL GUESTS: 5\nTYPE OF ROOM: 3 Deluxe Room\nTOTAL BOOKING AMOUNT: ₹14,601\nPAYMENT MODE: Prepaid\nTax (5%): 695", "Reservation Confirmed", {});
    expect(parsed.booking).toMatchObject({ total_amount: 14601, room_details: "3 Deluxe Room", payment_mode: "Prepaid", check_in: "2026-11-28" });
  });
  it("expands three Deluxe rooms for five guests using canonical allocation", () => {
    const plan = buildOtaImport(booking, 0.05);
    expect(plan.items.map((i) => i.adults)).toEqual([2, 2, 1]);
    expect(plan.items.map((i) => i.rooms)).toEqual([1, 1, 1]);
    expect(plan.items.map((i) => i.room_type)).toEqual(["Oak Room", "Oak Room", "Oak Room"]);
  });
  it("mapped room count takes precedence over the name prefix", () => {
    expect(resolveOtaRooms("3 Deluxe Room", "2", { "Deluxe Room": "Custom Category" })).toEqual({ rooms: 2, room_type: "Custom Category" });
  });
  it("keeps the email total inclusive of GST without a second levy", () => {
    const plan = buildOtaImport({ ...booking, total_amount: 2500 }, 0.05);
    expect(plan.pricing).toMatchObject({ subtotal: 2381, taxes: 119, total: 2500 });
    expect(computePricing(plan.items, { taxRate: 0.05, totalOverride: 2500, taxesIncluded: true }).total).toBe(2500);
  });
  it("records the full email amount only for prepaid", () => { expect(otaPaymentAmount("Prepaid", 14601)).toBe(14601); });
  it("does not guess a Part Pay advance", () => { expect(otaPaymentAmount("Part Pay", 14601)).toBe(0); });
  it("leaves Pay @ Hotel fully due", () => { expect(otaPaymentAmount("Pay @ Hotel", 14601)).toBe(0); });
  it("recognizes online and prepaid modes and respects explicit amountPaid", () => {
    expect(otaPaymentAmount("Not Prepaid", 14601)).toBe(0);
    expect(otaPaymentAmount("online", 25311.57, 25311.57)).toBe(25311.57);
    expect(otaPaymentAmount("online", 14601)).toBe(14601);
  });
  it("derives room count from guest count when explicit count is absent", () => {
    expect(resolveOtaRooms("", null, DEFAULT_OTA_CATEGORY_MAP, 6)).toEqual({
      rooms: 3,
      room_type: "Oak Room",
    });
  });
  it("rejects malformed room count instead of importing one room", () => { expect(() => resolveOtaRooms("Deluxe Room", "0")).toThrow(); });
  it("normalizes trailing Room/Double/Single/King/Bed descriptors across OTAs", () => {
    expect(resolveOtaRooms("1 Premium Room", null)).toEqual({ rooms: 1, room_type: "Maple Room" });
    expect(resolveOtaRooms("2 Premium Double", null)).toEqual({ rooms: 2, room_type: "Maple Room" });
    expect(resolveOtaRooms("Executive King Bed", null)).toEqual({ rooms: 1, room_type: "Maple Room" });
    expect(resolveOtaRooms("Deluxe Double", null)).toEqual({ rooms: 1, room_type: "Oak Room" });
    expect(resolveOtaRooms("Classic Single Room", null)).toEqual({ rooms: 1, room_type: "Oak Room" });
    // Even if DB integration mappings only store {"Premium": "Mapple Room"}, "Premium Room" still resolves
    expect(resolveOtaRooms("1 Premium Room", null, { Premium: "Mapple Room" })).toEqual({
      rooms: 1,
      room_type: "Mapple Room",
    });
  });
});
describe("WhatsApp unfinished request capture", () => {
  it("opens abandoned WhatsApp alerts in the WhatsApp inbox", () => {
    expect(resolveNotificationRoute({ entity_type: "customer", entity_id: "customer", metadata: { source_channel: "WhatsApp", lead_id: "lead" } })).toBe("/whatsapp-inbox?leadId=lead");
  });
  it("captures a contactable request as soon as one room is selected", () => {
    expect(canCaptureWhatsAppLead("Guest Test", "9985908131", 1, "2026-11-28", "2026-11-29")).toBe(true);
  });
  it("does not create an enquiry before a room is selected", () => {
    expect(canCaptureWhatsAppLead("Guest Test", "9985908131", 0, "2026-11-28", "2026-11-29")).toBe(false);
  });
  it("does not fabricate contact details for anonymous selections", () => {
    expect(canCaptureWhatsAppLead("", "", 1, "2026-11-28", "2026-11-29")).toBe(false);
  });
  it("maps Deluxe Room and Executive Room to Sunrise categories when property is the-sunrise-inn", () => {
    const sunriseDeluxe = buildOtaImport(booking, 0.05, defaultRoomCategoryMapForProperty("the-sunrise-inn"), "the-sunrise-inn");
    expect(sunriseDeluxe.room.room_type).toBe("Deluxe Room");
    const sunriseExec = buildOtaImport({ ...booking, room_details: "1 Executive Room" }, 0.05, undefined, "the-sunrise-inn");
    expect(sunriseExec.room.room_type).toBe("Executive Room");
  });

  it("enforces Pay @ Hotel / Part Pay / Partially paid online = 0 and credits full total for Prepaid / Fully Paid Online / online", () => {
    expect(otaPaymentAmount("Pay @ Hotel", 14601, 500)).toBe(0);
    expect(otaPaymentAmount("Part Pay", 14601, 2000)).toBe(0);
    expect(otaPaymentAmount("Partially paid online", 3640, 1820, 1820)).toBe(0);
    expect(otaPaymentAmount("Not Prepaid", 14601, 5000)).toBe(0);
    expect(otaPaymentAmount("", 14601, 5000)).toBe(0);
    expect(otaPaymentAmount("Fully Paid Online", 2618, 2618, 0)).toBe(2618);
    expect(otaPaymentAmount("Prepaid", 2100, 66, 0)).toBe(2100);
    expect(otaPaymentAmount("online", 2601.01, 2601.01, 0)).toBe(2601.01);
  });

  it("formats guest party labels with dot separator and omits zero children", () => {
    expect(formatGuestParty({ adults: 4, children: 1 })).toBe("4 Adults · 1 Child");
    expect(formatGuestParty({ adults: 2, children: 0 })).toBe("2 Adults");
    const waUrl = buildLeadReceptionWhatsappUrl({
      guest_name: "Ravi",
      phone: "9985908131",
      room_type_name: "Oak Room",
      adults: 4,
      children: 1,
      property_id: "hotel-excella",
    });
    expect(decodeURIComponent(waUrl)).toContain("Guests: 4 Adults · 1 Child");
  });
});