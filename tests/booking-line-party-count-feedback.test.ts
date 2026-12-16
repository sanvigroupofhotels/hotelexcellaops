import { describe, expect, it } from "vitest";
import {
  applyScheduleChange,
  emptyStayValue,
  lineItemToPrimary,
  primaryToLineItem,
} from "@/components/shared/stay-form-sections";
import type { LineItem } from "@/components/line-items-editor";
import { aggregateGuests, computePricing } from "@/lib/pricing";

function makeLine(overrides: Partial<LineItem> = {}): LineItem {
  return {
    room_type: "Oak Room",
    rooms: 1,
    adults: 2,
    adults_per_room: 2,
    extra_adults_per_room: 0,
    children: 2,
    check_in: "2026-12-24",
    check_out: "2026-12-25",
    breakfast_included: false,
    extra_bed: 0,
    rate: 2500,
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
    ...overrides,
  };
}

describe("Shared booking schedule party-count isolation (HEXB-DC2A20)", () => {
  it("1. keeps four one-room lines [2,2,2,2] unchanged across repeated callbacks with total children=8, guests=16", () => {
    let stay = { ...emptyStayValue(), ...lineItemToPrimary(makeLine({ children: 2 })) };
    let extras = [makeLine({ children: 2 }), makeLine({ children: 2 }), makeLine({ children: 2 })];

    for (let i = 0; i < 5; i++) {
      const line0 = primaryToLineItem(stay, 2500);
      const res = applyScheduleChange(stay, 2500, [line0, ...extras], "booking");
      stay = res.nextValue;
      extras = res.nextExtras;
      expect(primaryToLineItem(stay, 2500).children).toBe(2);
      expect(extras.map((e) => e.children)).toEqual([2, 2, 2]);
      expect(stay.adults).toBe(8);
      expect(stay.children).toBe(8);
      expect(stay.guests).toBe(16);
    }
  });

  it("2. starting [0,2,2,2], entering 2 in Line 1 keeps Line 1=2 (not 8) and total=8", () => {
    const initial = { ...emptyStayValue(), ...lineItemToPrimary(makeLine({ children: 0 })) };
    const extras = [makeLine({ children: 2 }), makeLine({ children: 2 }), makeLine({ children: 2 })];

    const updatedLine0 = { ...primaryToLineItem(initial, 2500), children: 2 };
    const res = applyScheduleChange(initial, 2500, [updatedLine0, ...extras], "booking");

    expect(res.nextValue.line1_children).toBe(2);
    expect(primaryToLineItem(res.nextValue, 2500).children).toBe(2);
    expect(res.nextValue.children).toBe(8);
    expect(res.nextValue.guests).toBe(16);
  });

  it("3. editing a non-first line leaves all other lines unchanged", () => {
    const stay = { ...emptyStayValue(), ...lineItemToPrimary(makeLine({ children: 2 })) };
    const extras = [makeLine({ children: 2 }), makeLine({ children: 1 }), makeLine({ children: 2 })];
    const line0 = primaryToLineItem(stay, 2500);

    const res = applyScheduleChange(stay, 2500, [line0, ...extras], "booking");
    expect(primaryToLineItem(res.nextValue, 2500).children).toBe(2);
    expect(res.nextExtras.map((e) => e.children)).toEqual([2, 1, 2]);
    expect(res.nextValue.children).toBe(7);
  });

  it("4. handles zero children, single-room, mixed-category, and multi-room lines cleanly", () => {
    const stay = {
      ...emptyStayValue(),
      ...lineItemToPrimary(makeLine({ room_type: "Oak Room", rooms: 2, adults: 4, adults_per_room: 2, children: 0 })),
    };
    const extras = [makeLine({ room_type: "Mapple Room", rooms: 1, adults: 3, adults_per_room: 3, extra_adults_per_room: 1, extra_adults: 1, children: 1 })];
    const line0 = primaryToLineItem(stay, 2500);

    const res = applyScheduleChange(stay, 2500, [line0, ...extras], "booking");
    expect(primaryToLineItem(res.nextValue, 2500).adults).toBe(4);
    expect(primaryToLineItem(res.nextValue, 2500).children).toBe(0);
    expect(res.nextValue.adults).toBe(7);
    expect(res.nextValue.children).toBe(1);
    expect(res.nextValue.guests).toBe(8);

    const pricing = computePricing([primaryToLineItem(res.nextValue, 2500), ...res.nextExtras], 0, 0.05);
    expect(pricing.additionalStayCharges).toBe(500);
  });

  it("5. save/reload round-trip preserves per-room counts and parent totals", () => {
    const persistedItems = [
      makeLine({ children: 2 }),
      makeLine({ children: 2 }),
      makeLine({ children: 2 }),
      makeLine({ children: 2 }),
    ];
    const reloadedStay = { ...emptyStayValue(), ...lineItemToPrimary(persistedItems[0]) };
    const reloadedExtras = persistedItems.slice(1);
    const all = [primaryToLineItem(reloadedStay, 2500), ...reloadedExtras];
    expect(all.map((i) => i.children)).toEqual([2, 2, 2, 2]);
    expect(aggregateGuests(all, reloadedStay)).toEqual({ adults: 8, children: 8, guests: 16 });
  });
});
