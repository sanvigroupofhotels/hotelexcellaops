import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/booking-duplicates-api", () => ({
  checkBookingDuplicates: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/rates-api", () => ({
  listRoomRates: async () => [
    { room_type: "Deluxe Double", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
    { room_type: "Oak Room", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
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

describe("Universal Copilot Extras, Pets & Financial Reconciliation (TSIB-BC05D9)", () => {
  it("instructs the Copilot LLM prompt on large/medium pet fees, pure room tariff, security deposit, and arrival times", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-08",
      draft: null,
      active: null,
      property_id: "hotel-the-sunrise-inn",
      property_name: "Hotel The Sunrise Inn",
      booking_prefix: "TSIB-",
      room_categories: ["Deluxe Double", "Deluxe Single"],
    });

    expect(prompt).toContain('pet_size = "large"');
    expect(prompt).toContain('pet_size = "medium"');
    expect(prompt).toContain("Extra Pet Charge");
    expect(prompt).toContain("security_deposit");
    expect(prompt).toContain("expected_arrival_time");
    expect(prompt).toContain("extra_bed");
    expect(prompt).toContain("early_check_in");
    expect(prompt).toContain("late_check_out");
  });

  it("extracts TSIB-BC05D9 booking summary with large pet (₹1,000), room tariff (₹2,500), deposit (₹1,000), advance (₹2,500) & balance due (₹2,000)", async () => {
    const tsibSummary = [
      "Guest Name: Karthik Sharma",
      "Phone: +91 9848012345",
      "Check-In: 2026-12-10",
      "Check-Out: 2026-12-11",
      "Expected arrival time: 1 pm or later",
      "Room Type: Deluxe Double",
      "# of Adults: 2",
      "# of Pets: 1",
      "Extra Pet Charge: 1000/-",
      "Room Tarriff : 2500/-",
      "Security deposit: 1000/- (refundable after check-out)",
      "Adv paid : 2500/- UPI",
    ].join("\n");

    const draft = parseBookingText(tsibSummary, {
      today: "2026-12-08",
      roomCategories: ["Deluxe Double", "Deluxe Single"],
    });

    expect(draft.guest_name).toBe("Karthik Sharma");
    expect(draft.phone).toBe("9848012345");
    expect(draft.room_type).toBe("Deluxe Double");
    expect(draft.pet_size).toBe("large");
    expect(draft.agreed_rate).toBe(2500);
    expect(draft.security_deposit).toBe(1000);
    expect(draft.advance_paid).toBe(2500);
    expect(draft.advance_mode).toBe("UPI");
    expect(draft.expected_arrival_time).toBe("13:00");

    const preview = await buildCopilotPreview(draft, {
      propertyId: "hotel-the-sunrise-inn",
      roomCategories: ["Deluxe Double", "Deluxe Single"],
    });

    expect(preview.items[0]?.pet_size).toBe("large");
    expect(preview.itemsTotal).toBe(3500);
    expect(preview.total).toBe(3500);
    expect(preview.securityDeposit).toBe(1000);
    expect(preview.grandTotal).toBe(4500);
    expect(preview.advancePaid).toBe(2500);
    expect(preview.balanceDue).toBe(2000);
  });

  it("handles medium pets (₹750), extra beds, early check-in, and late check-out universally across properties", async () => {
    const excellaSummary = [
      "Guest Name: Priya Nair",
      "Phone: 9123456789",
      "Check-In: 2026-12-12",
      "Check-Out: 2026-12-13",
      "Room Type: Oak Room",
      "# of Pets: 1",
      "Extra Pet Charge: 750/-",
      "Extra bed: 1",
      "Early check-in requested",
      "Late check-out requested",
      "Room Tariff: 2500/-",
      "Advance paid: 1000 Cash",
    ].join("\n");

    const draft = parseBookingText(excellaSummary, {
      today: "2026-12-08",
      roomCategories: ["Oak Room", "Mapple Room"],
    });

    expect(draft.pet_size).toBe("medium");
    expect(draft.extra_bed).toBe(1);
    expect(draft.early_check_in).toBe(true);
    expect(draft.late_check_out).toBe(true);
    expect(draft.advance_mode).toBe("Cash");

    const preview = await buildCopilotPreview(draft, {
      propertyId: "hotel-excella",
      roomCategories: ["Oak Room", "Mapple Room"],
    });

    expect(preview.items[0]?.pet_size).toBe("medium");
    expect(preview.items[0]?.extra_bed).toBe(1);
    expect(preview.items[0]?.early_check_in).toBe(true);
    expect(preview.items[0]?.late_check_out).toBe(true);
    expect(preview.itemsTotal).toBeGreaterThan(2500);
    expect(preview.balanceDue).toBe(preview.grandTotal - 1000);
  });
});
