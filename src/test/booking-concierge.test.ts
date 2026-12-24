import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildConciergeSystemPrompt,
  computeConciergeQuote,
  fallbackConciergeReply,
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

describe("Booking Engine AI Sales Concierge", () => {
  it("builds a safe property-scoped system prompt without leaking raw inventory counts", () => {
    const prompt = buildConciergeSystemPrompt({
      hotelName: "Hotel Excella",
      propertyId: "hotel-excella",
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "13:00",
      checkOutTime: "11:00",
      categories: SAMPLE_CATEGORIES,
      currentSelections: [],
    });

    expect(prompt).toContain("Hotel Excella");
    expect(prompt).toContain("Oak Room");
    expect(prompt).toContain("Available");
    expect(prompt).toContain("Sold Out");
    expect(prompt).toContain("NEVER reveal exact remaining room inventory counts");
    expect(prompt).not.toContain("3 remaining");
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
    expect(ok.quote).not.toBeNull();
    expect(ok.quote?.grand_total).toBe(5000);
    expect(ok.quote?.nights).toBe(2);
    expect(ok.quote?.summary).toBe("Oak × 1");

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

  it("returns a helpful deterministic fallback when AI gateway is unavailable", () => {
    const soldOutRes = fallbackConciergeReply({
      hotelName: "Hotel The Sunrise Inn",
      userMessage: "Any rooms today?",
      categories: SAMPLE_CATEGORIES.map((c) => ({ ...c, available: 0 })),
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "13:00",
      checkOutTime: "11:00",
    });
    expect(soldOutRes.sold_out).toBe(true);
    expect(soldOutRes.handoff_whatsapp).toBe(true);

    const availRes = fallbackConciergeReply({
      hotelName: "Hotel Excella",
      userMessage: "Check availability & prices",
      categories: SAMPLE_CATEGORIES,
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
      checkInTime: "13:00",
      checkOutTime: "11:00",
    });
    expect(availRes.sold_out).toBe(false);
    expect(availRes.quote?.grand_total).toBe(5000);
  });

  it("mounts BookingConciergeWidget on /booknow with quote apply and WhatsApp handoff", () => {
    const booknowSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/booknow.tsx"), "utf8");
    const widgetSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/whatsapp-booking/booking-concierge-widget.tsx"),
      "utf8",
    );

    expect(booknowSrc).toContain("<BookingConciergeWidget");
    expect(booknowSrc).toContain("onApplyQuote={(quote)");
    expect(widgetSrc).toContain("Ask AI Concierge");
    expect(widgetSrc).toContain("Select &amp; Proceed to Checkout");
    expect(widgetSrc).toContain("Chat with Reception on WhatsApp");
  });
});
