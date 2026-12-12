import { describe, expect, it } from "vitest";
import { emptyLine } from "@/components/line-items-editor";
import { applyPerRoomGuests, expandLineToRooms } from "@/lib/guest-allocation";
import { computeBookingDatesFromItems, computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";

describe("Benchmark Verification — Rama's Booking (Multi-Date + Group + Security Deposit)", () => {
  it("computes exact Leg 1 + Leg 2 tariffs, per-room extra adults, 5% GST split, ₹10k non-taxable deposit, and master dates", () => {
    // Leg 1 (Dec 13 → Dec 14): 8 AC Deluxe (Oak Room) for 3 people @ ₹2,500 base + ₹500 extra adult = ₹24,000
    const leg1 = applyPerRoomGuests(
      {
        ...emptyLine(),
        room_type: "Oak Room",
        rooms: 8,
        check_in: "2026-12-13",
        check_out: "2026-12-14",
        rate: 2500,
      },
      { rooms: 8, adultsPerRoom: 3 },
    );

    // Leg 2 (Dec 14 → Dec 15): 6 Oak for 3 people (₹18,000) + 4 Executive (Mapple Room) for 3 people @ ₹3,000 (₹14,000)
    const leg2Oak = applyPerRoomGuests(
      {
        ...emptyLine(),
        room_type: "Oak Room",
        rooms: 6,
        check_in: "2026-12-14",
        check_out: "2026-12-15",
        rate: 2500,
      },
      { rooms: 6, adultsPerRoom: 3 },
    );
    const leg2Mapple = applyPerRoomGuests(
      {
        ...emptyLine(),
        room_type: "Mapple Room",
        rooms: 4,
        check_in: "2026-12-14",
        check_out: "2026-12-15",
        rate: 3000,
      },
      { rooms: 4, adultsPerRoom: 3 },
    );

    const schedule = [leg1, leg2Oak, leg2Mapple];

    // Per-room extra adult multiplication invariant
    expect(leg1.adults).toBe(24);
    expect(leg1.extra_adults).toBe(8);
    expect(leg2Oak.adults).toBe(18);
    expect(leg2Oak.extra_adults).toBe(6);
    expect(leg2Mapple.adults).toBe(12);
    expect(leg2Mapple.extra_adults).toBe(4);

    // Master booking dates auto-derive from legs
    const masterDates = computeBookingDatesFromItems(schedule);
    expect(masterDates).toEqual({
      check_in: "2026-12-13",
      check_out: "2026-12-15",
      nights: 2,
    });

    // Expanding lines preserves 1 extra adult on each of all 18 physical items
    const expanded = schedule.flatMap(expandLineToRooms);
    expect(expanded).toHaveLength(18);
    expect(expanded.every((item) => item.adults === 3 && item.extra_adults === 1)).toBe(true);

    // Stay tariff total ₹56,000 (inclusive of 5% GST); Security Deposit ₹10,000 (0% GST)
    const grossTariff = computePricing(schedule, 0, DEFAULT_TAX_RATE).itemsTotal;
    expect(grossTariff).toBe(56000);

    const pricing = computePricing(schedule, 0, DEFAULT_TAX_RATE, {
      totalOverride: grossTariff,
      taxesIncluded: true,
      securityDeposit: 10000,
    });

    expect(pricing.mainStayCharges).toBe(47000); // (8*2500) + (6*2500) + (4*3000)
    expect(pricing.additionalStayCharges).toBe(9000); // (8 + 6 + 4) * ₹500
    expect(pricing.itemsTotal).toBe(56000);
    // Taxable subtotal + 5% GST sums back to ₹56,000 without including the ₹10,000 deposit
    expect(pricing.subtotal).toBe(Math.round(56000 / 1.05)); // 53333
    expect(pricing.taxes).toBe(56000 - Math.round(56000 / 1.05)); // 2667
    expect(pricing.subtotal + pricing.taxes).toBe(56000);
    expect(pricing.total).toBe(56000);
    expect(pricing.securityDeposit).toBe(10000);
    expect(pricing.grandTotal).toBe(66000);

    const advancePaid = 33000;
    const balanceDue = pricing.grandTotal - advancePaid;
    expect(balanceDue).toBe(33000);
  });

  it("merges legacy 10-1 and canonical 10-13 early check-in slots across multi-room cohorts without duplicate lines", () => {
    const cohort: Parameters<typeof computePricing>[0] = [
      {
        ...emptyLine(),
        room_type: "Oak Room",
        rooms: 1,
        rate: 2500,
        early_check_in: true,
        early_check_in_slot: "10-1" as unknown as Parameters<typeof computePricing>[0][number]["early_check_in_slot"],
      },
      {
        ...emptyLine(),
        room_type: "Mapple Room",
        rooms: 1,
        rate: 3000,
        early_check_in: true,
        early_check_in_slot: "10-13",
      },
    ];
    const pricing = computePricing(cohort, 0, DEFAULT_TAX_RATE);
    const earlyLines = pricing.additionalLineItems.filter((l) => l.label.startsWith("Early Check-In"));
    expect(earlyLines).toHaveLength(1);
    expect(earlyLines[0].quantity).toBe(2);
    expect(earlyLines[0].label).toContain("× 2 rooms");
  });
});
