import fs from "node:fs";
import path from "node:path";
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
  maxSelectableRooms: () => ({ available: 10 }),
}));
vi.mock("@/lib/booking-create", () => ({
  submitNewBooking: vi.fn(),
}));
vi.mock("@/lib/app-settings-api", () => ({
  getPaymentSettings: vi.fn(),
  DEFAULT_PAYMENT_SETTINGS: {},
  getPropertyTaxRate: async () => ({ percent: 5, rate: 0.05 }),
}));

import { buildCopilotPreview, parseBookingText } from "@/lib/copilot-booking";
import { computePricing } from "@/lib/pricing";
import { lineItemToPrimary, primaryToLineItem } from "@/components/line-items-editor";

const repoRoot = path.resolve(__dirname, "..");

describe("Copilot package pricing, children safeguard & HEXB-93832B repair", () => {
  it("1. parses '2 adults and 2 children' separately without generating extra-adult charges", () => {
    const draft = parseBookingText(
      "Jhansi 9442579382 Dec 15 to Dec 18 Oak Room 2 adults and 2 children package total 12000 3000 advance Cash",
      { today: "2026-12-10", roomCategories: ["Oak Room", "Mapple Room"] },
    );
    expect(draft.adults).toBe(2);
    expect(draft.children).toBe(2);
    expect(draft.extra_adults).toBe(0);
    expect(draft.agreed_total).toBe(12000);
    expect(draft.advance_paid).toBe(3000);
    expect(draft.advance_mode).toBe("Cash");
  });

  it("2 & 3. distributes explicit ₹12,000 package across 1 Oak Room × 3 nights as ₹4,000/night with no conflicting override", async () => {
    const pv = await buildCopilotPreview(
      {
        guest_name: "Jhansi",
        phone: "9442579382",
        check_in: "2026-12-15",
        check_out: "2026-12-18",
        adults: 2,
        children: 2,
        extra_adults: 0,
        room_type: "Oak Room",
        rooms: 1,
        agreed_total: 12000,
        gst_included: true,
        advance_paid: 3000,
        advance_mode: "Cash",
      },
      { propertyId: "hotel-excella", roomCategories: ["Oak Room", "Mapple Room"] },
    );

    expect(pv.items[0]?.rate).toBe(4000);
    expect(pv.items[0]?.extra_adults).toBe(0);
    expect(pv.itemsTotal).toBe(12000);
    expect(pv.additionalStayCharges).toBe(0);
    expect(pv.totalOverride).toBeNull();
    expect(pv.taxesIncluded).toBe(true);
    expect(pv.total).toBe(12000);
    expect(pv.subtotal).toBe(11429);
    expect(pv.taxes).toBe(571);
    expect(pv.advancePaid).toBe(3000);
    expect(pv.balanceDue).toBe(9000);
  });

  it("4 & 5. Reset to Tariff clears override and prevents stale pro-rata calculations", () => {
    const editSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.$id_.edit.tsx"),
      "utf8",
    );
    expect(editSrc).toContain("Reset to Tariff");
    expect(editSrc).toContain("setTotalOverride(null);");
    expect(editSrc).toContain("setOriginalOverride(null);");
    expect(editSrc).toContain("setOriginalNights(null);");

    const baseLine = {
      room_type: "Oak Room",
      rooms: 1,
      adults: 2,
      children: 2,
      check_in: "2026-12-15",
      check_out: "2026-12-19",
      breakfast_included: false,
      extra_bed: 0,
      rate: 3000,
      early_check_in: false,
      early_check_in_slot: null,
      late_check_out: false,
      late_check_out_slot: null,
      pet_size: "none" as const,
      extra_adults: 0,
      drivers: 0,
    };
    const afterReset = computePricing([baseLine], 0, 0.05, { totalOverride: null, taxesIncluded: false });
    expect(afterReset.overrideApplied).toBe(false);
    expect(afterReset.itemsTotal).toBe(12000);
    expect(afterReset.total).toBe(12600);
    void lineItemToPrimary;
    void primaryToLineItem;
  });

  it("6. registers guarded, idempotent migration 0074 exclusively for HEXB-93832B", () => {
    const sqlPath = path.join(repoRoot, "drizzle/migrations/0074_repair_hexb_93832b_package_alignment.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("HEXB-93832B");
    expect(sql).toContain("SET rate = 4000");
    expect(sql).toContain("subtotal = 12000");
    expect(sql).toContain("total_override = NULL");
    expect(sql).toContain("IF v_nights <> 3 THEN");
    expect(sql).toContain("IF coalesce(v_booking.amount, 0) <> 12000 THEN");
    expect(sql).toContain("IF coalesce(v_booking.advance_paid, 0) <> 3000 THEN");

    const journal = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    expect(journal.entries.find((e: { idx: number }) => e.idx === 74)?.tag).toBe(
      "0074_repair_hexb_93832b_package_alignment",
    );
  });

  it("verifies Part 3 UX guardrails (Guest Portal, House View persistence, In-House Charges touch targets)", () => {
    const portalSrc = fs.readFileSync(path.join(repoRoot, "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain("Total Booking");
    expect(portalSrc).toContain("Paid");
    expect(portalSrc).toContain("Balance Due");
    expect(portalSrc).toContain("Paid in Full");
    expect(portalSrc).toContain("Guest Credit");
    expect(portalSrc).toContain("Total Booking Amount");

    const hvSrc = fs.readFileSync(path.join(repoRoot, "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(hvSrc).toContain("heos_houseview_range");

    const chargesSrc = fs.readFileSync(path.join(repoRoot, "src/components/in-house-charges-section.tsx"), "utf8");
    expect(chargesSrc).toContain("h-10 sm:h-9");
    expect(chargesSrc).toContain("min-h-[36px] min-w-[36px]");
  });
});
