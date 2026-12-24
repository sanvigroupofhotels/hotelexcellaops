import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildConciergeLeadSummary,
  buildConciergeSystemPrompt,
  checkConciergeRateLimit,
  computeConciergeQuote,
  fallbackConciergeReply,
  hasValidConciergePhone,
} from "@/lib/booking-concierge.functions";
import type { EngineCategory } from "@/lib/whatsapp-booking-selection";

const REPO_ROOT = path.resolve(__dirname, "../..");

const SAMPLE_CATEGORIES: EngineCategory[] = [
  {
    type: "Oak Room",
    room_type_key: "Oak",
    available: 3,
    nights: 2,
    subtotal: 5000,
    tax_rate: 0.05,
    nightly: [
      { date: "2026-12-26", rate: 2500 },
      { date: "2026-12-27", rate: 2500 },
    ],
  },
  {
    type: "Maple Room",
    room_type_key: "Maple",
    available: 0,
    nights: 2,
    subtotal: 6400,
    tax_rate: 0.05,
    nightly: [
      { date: "2026-12-26", rate: 3200 },
      { date: "2026-12-27", rate: 3200 },
    ],
  },
];

describe("Booking Engine AI Sales Concierge (Full Plan)", () => {
  it("enforces property isolation and multilingual EN/TE/HI/Hinglish instructions", () => {
    const sunrisePrompt = buildConciergeSystemPrompt({
      hotelName: "Hotel The Sunrise Inn",
      propertyId: "hotel-the-sunrise-inn",
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "12:00",
      checkOutTime: "11:00",
      categories: [
        {
          type: "Deluxe Room",
          room_type_key: "Deluxe",
          available: 2,
          nights: 2,
          subtotal: 3600,
          tax_rate: 0.05,
          nightly: [
            { date: "2026-12-26", rate: 1800 },
            { date: "2026-12-27", rate: 1800 },
          ],
        },
      ],
      currentSelections: [],
      hasVerifiedPhone: false,
    });

    expect(sunrisePrompt).toContain("Hotel The Sunrise Inn (hotel-the-sunrise-inn)");
    expect(sunrisePrompt).not.toContain("Hotel Excella");
    expect(sunrisePrompt).toContain("English, Telugu (తెలుగు or Telugu-English), or Hindi (हिन्दी or Hinglish)");
    expect(sunrisePrompt).toContain("NEVER reveal exact remaining room inventory counts");
    expect(sunrisePrompt).toContain("MUST ask for their 10-digit mobile number");
  });

  it("enforces phone gate before revealing exact GST-inclusive quote", () => {
    expect(hasValidConciergePhone("")).toBeNull();
    expect(hasValidConciergePhone("12345")).toBeNull();
    expect(hasValidConciergePhone("9876543210")).toBe("+919876543210");

    const gated = fallbackConciergeReply({
      hotelName: "Hotel Excella",
      userMessage: "Check availability & prices",
      categories: SAMPLE_CATEGORIES,
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "13:00",
      checkOutTime: "11:00",
      verifiedPhone: null,
    });
    expect(gated.requires_phone).toBe(true);
    expect(gated.quote).toBeNull();

    const unlocked = fallbackConciergeReply({
      hotelName: "Hotel Excella",
      userMessage: "Check availability & prices",
      categories: SAMPLE_CATEGORIES,
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "13:00",
      checkOutTime: "11:00",
      verifiedPhone: "+91 98765 43210",
    });
    expect(unlocked.requires_phone).toBe(false);
    expect(unlocked.quote?.grand_total).toBe(5000);
  });

  it("computes live GST-inclusive quotes and rejects sold-out categories", () => {
    const ok = computeConciergeQuote({
      categories: SAMPLE_CATEGORIES,
      check_in: "2026-12-26",
      check_out: "2026-12-28",
      adults: 2,
      children: 0,
      selections: [{ room_type: "Oak", rooms: 1, adults_per_room: 2 }],
    });

    expect(ok.soldOut).toBe(false);
    expect(ok.quote?.grand_total).toBe(5000);
    expect(ok.quote?.nights).toBe(2);

    const soldOut = computeConciergeQuote({
      categories: SAMPLE_CATEGORIES,
      check_in: "2026-12-26",
      check_out: "2026-12-28",
      adults: 2,
      children: 0,
      selections: [{ room_type: "Maple", rooms: 1, adults_per_room: 2 }],
    });

    expect(soldOut.soldOut).toBe(true);
    expect(soldOut.quote).toBeNull();
  });

  it("formats structured WhatsApp Inbox AI summary and enforces rate limiting", () => {
    const summary = buildConciergeLeadSummary({
      hotelName: "Hotel The Sunrise Inn",
      quote: {
        summary: "Deluxe × 1",
        check_in: "2026-12-26",
        check_out: "2026-12-28",
        nights: 2,
        adults: 2,
        children: 1,
        grand_total: 3600,
        tax_rate: 0.05,
        selections: [{ room_type: "Deluxe", rooms: 1, adults_per_room: 2 }],
        early_slot: "8-10",
        late_slot: null,
      },
      userQuestions: ["Early check-in available?", "Include 1 child"],
    });

    expect(summary).toContain("[Hotel The Sunrise Inn] AI Concierge Enquiry");
    expect(summary).toContain("Deluxe × 1");
    expect(summary).toContain("₹3,600");
    expect(summary).toContain("Early check-in available?");

    const key = `test-rate-${Date.now()}`;
    expect(checkConciergeRateLimit(key, 1000, 2).allowed).toBe(true);
    expect(checkConciergeRateLimit(key, 2000, 2).allowed).toBe(true);
    expect(checkConciergeRateLimit(key, 3000, 2).allowed).toBe(false);
  });

  it("wires Pay Online, Chat on WhatsApp, and phone-unlock form into widget & /booknow", () => {
    const booknowSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/booknow.tsx"), "utf8");
    const widgetSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/whatsapp-booking/booking-concierge-widget.tsx"),
      "utf8",
    );
    const fnSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/booking-concierge.functions.ts"),
      "utf8",
    );

    expect(booknowSrc).toContain("<BookingConciergeWidget");
    expect(booknowSrc).toContain("onPayOnlineQuote={(quote)");
    expect(widgetSrc).toContain("Unlock Exact GST-Inclusive Quote");
    expect(widgetSrc).toContain("Pay Online");
    expect(widgetSrc).toContain("Chat on WhatsApp");
    expect(widgetSrc).toContain("buildWhatsAppQuoteMessage");
    expect(fnSrc).toContain("upsertLeadFromBookingEngine");
    expect(fnSrc).toContain("scopedSettingKey(\"ops\", propertyId)");
  });
});
