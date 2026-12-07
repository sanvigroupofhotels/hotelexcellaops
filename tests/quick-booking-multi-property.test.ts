import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({}) }) },
}));

import {
  buildQuickBookingCategoryItems,
  formatQuickBookingRoomDetails,
  initQuickCategorySelections,
} from "@/lib/quick-booking-categories";
import { computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";

const EXCELLA_CATEGORIES = [
  { name: "Oak Room", rate: 2500 },
  { name: "Mapple Room", rate: 3000 },
];

const SUNRISE_CATEGORIES = [
  { name: "Deluxe Double", rate: 2500 },
  { name: "Deluxe Single", rate: 2250 },
];

describe("Multi-property Quick Booking with dynamic room category steppers", () => {
  it("removes the Hotel Excella only gate so Sunrise Inn renders Quick Booking directly", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/bookings_.quick.tsx"),
      "utf8",
    );
    expect(src).not.toContain("QuickBookingGate");
    expect(src).not.toContain('propertyId !== "hotel-excella"');
    expect(src).toContain("usePropertyRoomTypes");
    expect(src).toContain("initQuickCategorySelections");
    expect(src).toContain("buildQuickBookingCategoryItems");
  });

  it("initializes dynamic selections per property defaulting the first category to 1 room", () => {
    expect(initQuickCategorySelections(EXCELLA_CATEGORIES)).toEqual({
      "Oak Room": { rooms: 1, extraPerRoom: 0 },
      "Mapple Room": { rooms: 0, extraPerRoom: 0 },
    });

    expect(initQuickCategorySelections(SUNRISE_CATEGORIES)).toEqual({
      "Deluxe Double": { rooms: 1, extraPerRoom: 0 },
      "Deluxe Single": { rooms: 0, extraPerRoom: 0 },
    });
  });

  it("builds Sunrise Inn line items, per-room extra adults, pricing, and room_details summary", () => {
    const { items, activeCategories } = buildQuickBookingCategoryItems({
      categories: SUNRISE_CATEGORIES,
      selections: {
        "Deluxe Double": { rooms: 2, extraPerRoom: 1 },
        "Deluxe Single": { rooms: 1, extraPerRoom: 0 },
      },
      resolvedRates: {
        "Deluxe Double": 2500,
        "Deluxe Single": 2250,
      },
      checkIn: "2026-12-10",
      checkOut: "2026-12-11",
      adults: 2,
      children: 1,
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      room_type: "Deluxe Double",
      rooms: 2,
      adults: 6,
      extra_adults: 2,
      children: 1,
      rate: 2500,
    });
    expect(items[1]).toMatchObject({
      room_type: "Deluxe Single",
      rooms: 1,
      adults: 2,
      extra_adults: 0,
      rate: 2250,
    });

    // Tariff: (2 * 2500) + (2 * 500 extra) + (1 * 2250) = 8250
    const pricing = computePricing(items, 0, DEFAULT_TAX_RATE);
    expect(pricing.itemsTotal).toBe(8250);

    const summary = formatQuickBookingRoomDetails(activeCategories, items);
    expect(summary).toBe("Deluxe Double × 2, Deluxe Single × 1");
  });

  it("formats Hotel Excella multi-category summary canonically", () => {
    const { items, activeCategories } = buildQuickBookingCategoryItems({
      categories: EXCELLA_CATEGORIES,
      selections: {
        "Oak Room": { rooms: 1, extraPerRoom: 0 },
        "Mapple Room": { rooms: 1, extraPerRoom: 0 },
      },
      checkIn: "2026-12-10",
      checkOut: "2026-12-11",
      adults: 4,
      children: 0,
    });

    expect(formatQuickBookingRoomDetails(activeCategories, items)).toBe("Oak Room × 1, Mapple Room × 1");
    expect(formatQuickBookingRoomDetails(activeCategories, [])).toBe("Oak × 1, Mapple × 1");
  });
});
