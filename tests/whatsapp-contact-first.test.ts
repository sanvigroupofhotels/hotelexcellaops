import { describe, expect, it } from "vitest";
import { canCaptureWhatsAppLead, canShowWhatsAppPrice } from "@/lib/whatsapp-lead-capture";
import { planWhatsAppRooms } from "@/lib/whatsapp-booking-selection";

describe("WhatsApp contact before prices", () => {
  it("hides prices for selected rooms without a mobile", () => {
    expect(canShowWhatsAppPrice("", 1)).toBe(false);
  });
  it("hides prices for incomplete or invalid mobiles", () => {
    expect(canShowWhatsAppPrice("998590813", 2)).toBe(false);
    expect(canShowWhatsAppPrice("not-a-number", 2)).toBe(false);
  });
  it("requires at least one room even with valid contact", () => {
    expect(canShowWhatsAppPrice("9985908131", 0)).toBe(false);
  });
  it("accepts a valid mobile and one selected room", () => {
    expect(canShowWhatsAppPrice("9985908131", 1)).toBe(true);
  });
  it("captures contact even when the name is not entered", () => {
    expect(canCaptureWhatsAppLead("", "9985908131", 1, "2026-11-28", "2026-11-29")).toBe(true);
  });
});

describe("WhatsApp Engine — per-room extra adult & deposit planning", () => {
  it("computes per-room extra adult totals across multiple rooms and keeps security deposit GST-exempt", () => {
    const plan = planWhatsAppRooms({
      selections: [{ room_type: "Oak Room", rooms: 8, adults_per_room: 3 }],
      categories: [
        {
          type: "Oak",
          room_type_key: "Oak Room",
          available: 10,
          nights: 1,
          subtotal: 2500,
          tax_rate: 0.05,
          nightly: [{ date: "2026-12-13", rate: 2500 }],
        },
      ],
      adults: 24,
      children: 0,
      check_in: "2026-12-13",
      check_out: "2026-12-14",
      security_deposit: 10000,
    });

    expect(plan.items).toHaveLength(8);
    expect(plan.items.every((item) => item.adults === 3 && item.extra_adults === 1)).toBe(true);
    expect(plan.pricing.itemsTotal).toBe(24000);
    expect(plan.pricing.securityDeposit).toBe(10000);
    expect(plan.pricing.grandTotal).toBe(34000);
    expect(plan.pricing.taxes).toBe(24000 - Math.round(24000 / 1.05));
  });
});