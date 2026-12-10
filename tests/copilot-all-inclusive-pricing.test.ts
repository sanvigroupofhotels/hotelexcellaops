import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/booking-duplicates-api", () => ({
  checkBookingDuplicates: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/rates-api", () => ({
  listRoomRates: async () => [
    { room_type: "Oak Room", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
    { room_type: "Mapple Room", default_rate: 3000, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
  ],
  listRateOverrides: async () => [],
}));
vi.mock("@/lib/room-inventory", () => ({
  getRoomTypeAvailability: async () => ({}),
  maxSelectableRooms: () => ({ available: 8 }),
}));
vi.mock("@/lib/booking-create", () => ({
  submitNewBooking: vi.fn(),
}));
vi.mock("@/lib/app-settings-api", () => ({
  getPaymentSettings: vi.fn(),
  DEFAULT_PAYMENT_SETTINGS: {},
  getPropertyTaxRate: async () => ({ percent: 5, rate: 0.05 }),
}));

import { buildCopilotSystemPrompt } from "@/lib/copilot.functions";
import { buildCopilotPreview, parseBookingText } from "@/lib/copilot-booking";

describe("Copilot All-Inclusive Package Pricing & Tax-Inclusive Default", () => {
  it("instructs system prompt on agreed_total vs agreed_rate and tax-inclusive default without asking staff", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-10",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Oak Room", "Mapple Room"],
    });

    expect(prompt).toContain("agreed_total");
    expect(prompt).toContain("ALREADY BUNDLED");
    expect(prompt).toContain("gst_included: true");
    expect(prompt).not.toContain('ask "What rate did you agree per night with the guest, and does it include GST?"');
  });

  it("extracts MohanRao free-text all-inclusive price ₹3,000 paid with extra adults/bed and prevents extra charge inflation", async () => {
    const input = [
      "Dec 13 th 1 PM To Dec 14 th 11 AM",
      "MohanRao",
      "9652577755",
      "Ac Deluxe Room for 4 people with extra bed",
      "After Discount price 3000/- paid",
    ].join("\n");

    const draft = parseBookingText(input, {
      today: "2026-12-10",
      roomCategories: ["Oak Room", "Mapple Room"],
    });

    expect(draft.guest_name).toBe("MohanRao");
    expect(draft.phone).toBe("9652577755");
    expect(draft.check_in).toBe("2026-12-13");
    expect(draft.check_out).toBe("2026-12-14");
    expect(draft.expected_arrival_time).toBe("13:00");
    expect(draft.expected_departure_time).toBe("11:00");
    expect(draft.adults).toBe(4);
    expect(draft.extra_adults).toBe(2);
    expect(draft.extra_bed).toBe(1);
    expect(draft.agreed_total).toBe(3000);
    expect(draft.advance_paid).toBe(3000);
    expect(draft.gst_included).toBe(true);

    const pv = await buildCopilotPreview(draft, {
      propertyId: "hotel-excella",
      roomCategories: ["Oak Room", "Mapple Room"],
    });

    expect(pv.totalOverride).toBe(3000);
    expect(pv.total).toBe(3000);
    expect(pv.taxesIncluded).toBe(true);
    expect(pv.taxes).toBe(143); // round(3000 - 3000/1.05) = 143
    expect(pv.subtotal).toBe(2857);
    expect(pv.advancePaid).toBe(3000);
    expect(pv.balanceDue).toBe(0);
  });

  it("distinguishes pure base tariff (adds extras on top) from all-inclusive package total (locks total)", async () => {
    const tariffDraft = parseBookingText(
      "Guest Name: Anita\nPhone: 9876501234\nCheck-In: 2026-12-15\nCheck-Out: 2026-12-16\nRoom Type: Oak Room\nAdults: 3\nRoom tariff 2000",
      { today: "2026-12-10", roomCategories: ["Oak Room", "Mapple Room"] },
    );
    expect(tariffDraft.agreed_rate).toBe(2000);
    expect(tariffDraft.agreed_total).toBeNull();
    const tariffPv = await buildCopilotPreview(tariffDraft, {
      propertyId: "hotel-excella",
      roomCategories: ["Oak Room", "Mapple Room"],
    });
    // Base tariff ₹2,000 + 1 extra adult ₹500 = ₹2,500
    expect(tariffPv.total).toBe(2500);

    const packageDraft = parseBookingText(
      "Guest Name: Anita\nPhone: 9876501234\nCheck-In: 2026-12-15\nCheck-Out: 2026-12-16\nRoom Type: Oak Room\nAdults: 3\nAfter discount price 2000",
      { today: "2026-12-10", roomCategories: ["Oak Room", "Mapple Room"] },
    );
    expect(packageDraft.agreed_total).toBe(2000);
    const packagePv = await buildCopilotPreview(packageDraft, {
      propertyId: "hotel-excella",
      roomCategories: ["Oak Room", "Mapple Room"],
    });
    // Package price locks total cleanly at ₹2,000 without adding extra adults on top
    expect(packagePv.total).toBe(2000);
    expect(packagePv.totalOverride).toBe(2000);
    expect(packagePv.taxesIncluded).toBe(true);
  });
});
