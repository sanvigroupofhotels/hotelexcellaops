import { describe, it, expect } from "vitest";
import {
  resolveEarlyCheckInWindow,
  resolveLateCheckOutWindow,
  planExpectedTimeSync,
  EARLY_CHECK_IN_CATEGORY,
  LATE_CHECK_OUT_CATEGORY,
  chargeFinancials,
} from "@/lib/expected-times";

const item = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, rate: 4000, ...over }) as any;

describe("expected-time windows", () => {
  it("maps arrival times to the correct early check-in slot", () => {
    expect(resolveEarlyCheckInWindow("05:00")?.slot).toBe("before-6");
    expect(resolveEarlyCheckInWindow("07:15")?.slot).toBe("6-8");
    expect(resolveEarlyCheckInWindow("09:30")?.slot).toBe("8-10");
    expect(resolveEarlyCheckInWindow("11:00")?.slot).toBe("10-13");
    // at/after standard check-in → no early charge
    expect(resolveEarlyCheckInWindow("13:00")).toBeNull();
    expect(resolveEarlyCheckInWindow("15:00")).toBeNull();
    expect(resolveEarlyCheckInWindow("")).toBeNull();
  });

  it("maps departure times to the correct late check-out slot", () => {
    expect(resolveLateCheckOutWindow("11:00")).toBeNull();
    expect(resolveLateCheckOutWindow("13:30")?.slot).toBe("upto-2pm");
    expect(resolveLateCheckOutWindow("15:45")?.slot).toBe("2-4pm");
    expect(resolveLateCheckOutWindow("18:00")?.slot).toBe("after-4pm");
  });

  it("full-day windows fall back to the room rate on the room leg", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { rate: 5200 })],
      charges: [],
      expectedDeparture: "18:00",
      syncEarly: false,
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates).toHaveLength(1);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      late_check_out: true,
      late_check_out_slot: "after-4pm",
    });
  });
});

describe("planExpectedTimeSync", () => {
  it("applies early check-in slot onto every selected room leg without creating booking_charges", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1"), item("i2"), item("i3")],
      charges: [],
      expectedArrival: "09:00",
      applyItemIds: ["i1", "i3"],
      syncLate: false,
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates.map((u) => u.id)).toEqual(["i1", "i3"]);
    expect(plan.itemUpdates.every((u) => u.patch.early_check_in === true && u.patch.early_check_in_slot === "8-10")).toBe(true);
  });

  it("is idempotent — re-running with the same time updates nothing", () => {
    const first = planExpectedTimeSync({
      items: [item("i1")],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
    });
    expect(first.itemUpdates).toHaveLength(1);
    const updatedItem = item("i1", first.itemUpdates[0].patch);
    const second = planExpectedTimeSync({
      items: [updatedItem],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
    });
    expect(second.itemUpdates).toHaveLength(0);
    expect(second.chargeCreates).toHaveLength(0);
    expect(second.chargeUpdates).toHaveLength(0);
    expect(second.chargeDeletes).toHaveLength(0);
  });

  it("migrates legacy booking_charges onto the room leg and queues deletion to avoid double-charging", () => {
    const charges = [
      { id: "c1", item_id: "i1", category: EARLY_CHECK_IN_CATEGORY, quantity: 1, unit_price: 500 },
    ];
    const plan = planExpectedTimeSync({
      items: [item("i1", { early_check_in: false, early_check_in_slot: null })],
      charges,
      expectedArrival: "05:00",
      syncLate: false,
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.chargeUpdates).toHaveLength(0);
    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "before-6",
    });
  });

  it("removes the leg flag and any legacy charge when the time no longer qualifies", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { late_check_out: true, late_check_out_slot: "upto-2pm" })],
      charges: [
        { id: "c1", item_id: "i1", category: LATE_CHECK_OUT_CATEGORY, quantity: 1, unit_price: 1000 },
      ],
      expectedDeparture: "10:00",
      syncEarly: false,
    });
    expect(plan.itemUpdates[0].patch).toMatchObject({
      late_check_out: false,
      late_check_out_slot: null,
      late_check_out_override: null,
    });
    expect(plan.chargeDeletes).toEqual(["c1"]);
  });

  it("never double-charges when the quote already priced the extra", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { late_check_out: true, late_check_out_slot: "upto-2pm" })],
      charges: [],
      expectedDeparture: "15:00",
      syncEarly: false,
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates[0].patch).toMatchObject({ late_check_out_slot: "2-4pm" });
  });

  it("ignores removed rooms", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { item_status: "Removed" }), item("i2")],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates.map((u) => u.id)).toEqual(["i2"]);
  });
});

describe("negotiated Early/Late amount (override)", () => {
  it("chargeFinancials derives Standard → Discount → Final", () => {
    expect(chargeFinancials(1000, 750)).toEqual({
      standard: 1000, final: 750, discount: 250, overridden: true,
    });
    expect(chargeFinancials(1000, null)).toEqual({
      standard: 1000, final: 1000, discount: 0, overridden: false,
    });
    // ₹0 is a valid negotiated amount; negatives are clamped.
    expect(chargeFinancials(1000, 0).final).toBe(0);
    expect(chargeFinancials(1000, -50).final).toBe(0);
  });

  it("applies a supplied override onto early_check_in_override on the room leg", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1")],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
      overrides: [{ itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 400 }],
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates).toHaveLength(1);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "8-10",
      early_check_in_override: 400,
    });
  });

  it("preserves the override when the expected time changes later", () => {
    const first = planExpectedTimeSync({
      items: [item("i1")],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
      overrides: [{ itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 750 }],
    });
    const second = planExpectedTimeSync({
      items: [item("i1", first.itemUpdates[0].patch)],
      charges: [],
      expectedArrival: "11:30",
      syncLate: false,
    });
    expect(second.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "10-13",
    });
    expect(second.itemUpdates[0].patch.early_check_in_override).toBeUndefined();
    expect(second.chargeDeletes).toHaveLength(0);
  });

  it("warns when the new standard drops below the negotiated amount", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { early_check_in: true, early_check_in_slot: "before-6", early_check_in_override: 5000 })],
      charges: [],
      expectedArrival: "11:30",
      syncLate: false,
    });
    expect(plan.overrideWarnings.length).toBeGreaterThan(0);
    expect(plan.overrideWarnings[0].final).toBe(5000);
  });

  it("clearing the override restores automatic pricing", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1", { early_check_in: true, early_check_in_slot: "8-10", early_check_in_override: 750 })],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
      overrides: [{ itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: null }],
    });
    expect(plan.itemUpdates).toHaveLength(1);
    expect(plan.itemUpdates[0].patch).toMatchObject({ early_check_in_override: null });
  });

  it("keeps per-room override attribution for multi-room early/late requests", () => {
    const plan = planExpectedTimeSync({
      items: [item("i1"), item("i2")],
      charges: [],
      expectedArrival: "09:00",
      syncLate: false,
      overrides: [
        { itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 500 },
        { itemId: "i2", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 800 },
      ],
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates.map((u) => [u.id, u.patch.early_check_in_override])).toEqual([
      ["i1", 500], ["i2", 800],
    ]);
  });
});

import { planExpectedTimeSync as __plan } from "@/lib/expected-times";
import { extraAdultRateOf, withExtraAdultRate } from "@/lib/mock-data";
import { lineSubtotal } from "@/components/line-items-editor";
describe("edit-save duplicate guard", () => {
  it("promotes an orphaned early check-in charge onto the room leg and deletes the charge", () => {
    const plan = __plan({
      expectedArrival: "08:00", standardCheckIn: "12:00",
      expectedDeparture: null, standardCheckOut: "11:00",
      items: [{ id: "new", rate: 4000 } as any],
      charges: [{ id: "c1", item_id: null, category: "Early Check-In", quantity: 1, unit_price: 1 } as any],
    } as any);
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.chargeUpdates).toHaveLength(0);
    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({ early_check_in: true, early_check_in_slot: "8-10" });
  });
});
describe("extra adult rate", () => {
  it("defaults to 500 and accepts 650", () => {
    expect(extraAdultRateOf({ notes: null })).toBe(500);
    expect(extraAdultRateOf({ notes: withExtraAdultRate("vip", 650) })).toBe(650);
    expect(withExtraAdultRate("vip [extra_adult_rate:650]", 500)).toBe("vip");
  });
  it("prices 1 extra adult × 3 nights at 650 = 1950 over base", () => {
    const base: any = { room_type: "Oak", rooms: 1, adults: 2, children: 0, check_in: "2026-10-01", check_out: "2026-10-04", rate: 0, breakfast_included: false, extra_bed: false, pet_size: "none", extra_adults: 1, drivers: 0, notes: withExtraAdultRate(null, 650) };
    const without = lineSubtotal({ ...base, extra_adults: 0 });
    expect(lineSubtotal(base) - without).toBe(1950);
  });
});

import { syncExpectedTimesAdmin } from "@/lib/expected-time-charges.server";

describe("syncExpectedTimesAdmin edge cases (PR #229 follow-up)", () => {
  function makeMockDb(opts: {
    taxRate: number | null;
    item?: Record<string, any>;
    failBookingTotalUpdate?: boolean;
  }) {
    const bookingUpdates: any[] = [];
    const itemUpdates: any[] = [];
    const chargeCreates: any[] = [];
    const baseItem = {
      id: "item-1",
      booking_id: "bk-1",
      room_type: "Oak",
      rooms: 1,
      adults: 2,
      children: 0,
      check_in: "2026-12-26",
      check_out: "2026-12-27",
      rate: 2000,
      breakfast_included: false,
      extra_bed: 0,
      pet_size: "none",
      extra_adults: 0,
      drivers: 0,
      item_status: "Confirmed",
      early_check_in: false,
      early_check_in_slot: null,
      early_check_in_override: null,
      late_check_out: false,
      late_check_out_slot: null,
      late_check_out_override: null,
      ...opts.item,
    };
    const db: any = {
      from: (table: string) => {
        if (table === "bookings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "bk-1",
                    property_id: "hotel-excella",
                    user_id: "u-1",
                    expected_arrival_at: "2026-12-26T08:30:00+05:30",
                    expected_departure_at: null,
                    discount: 0,
                    total_override: null,
                    taxes_included: false,
                    tax_rate: opts.taxRate,
                  },
                  error: null,
                }),
              }),
            }),
            update: (patch: any) => ({
              eq: async () => {
                bookingUpdates.push(patch);
                if (opts.failBookingTotalUpdate && "amount" in patch) {
                  return { error: new Error("booking total update failed") };
                }
                return { error: null };
              },
            }),
          };
        }
        if (table === "booking_items") {
          return {
            select: () => ({
              eq: async () => ({ data: [baseItem], error: null }),
            }),
            update: (patch: any) => ({
              eq: async () => {
                itemUpdates.push(patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === "booking_charges") {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
            insert: async (row: any) => {
              chargeCreates.push(row);
              return { error: null };
            },
          };
        }
        if (table === "app_settings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          };
        }
        return {};
      },
    };
    return { db, bookingUpdates, itemUpdates, chargeCreates };
  }

  it("preserves 0% tax_rate when syncing early/late slots onto room legs", async () => {
    const { db, bookingUpdates } = makeMockDb({ taxRate: 0 });
    await syncExpectedTimesAdmin(db, "bk-1", {
      syncEarly: true,
      syncLate: false,
    });
    const totalPatch = bookingUpdates.find((p) => "amount" in p);
    expect(totalPatch).toBeDefined();
    expect(totalPatch.tax_rate).toBe(0);
    expect(totalPatch.taxes).toBe(0);
    expect(totalPatch.amount).toBe(totalPatch.subtotal);
  });

  it("preserves custom/negotiated early & late rate overrides without creating duplicate charge rows", async () => {
    const { db, bookingUpdates, itemUpdates, chargeCreates } = makeMockDb({
      taxRate: 0.05,
    });
    const plan = await syncExpectedTimesAdmin(db, "bk-1", {
      syncEarly: true,
      syncLate: false,
      overrides: [{ itemId: "item-1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 400 }],
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(chargeCreates).toHaveLength(0);
    expect(itemUpdates[0]).toMatchObject({
      early_check_in: true,
      early_check_in_override: 400,
      subtotal: 2400,
    });
    const totalPatch = bookingUpdates.find((p) => "amount" in p);
    expect(totalPatch.subtotal).toBe(2400);
  });

  it("throws when booking total update fails", async () => {
    const { db } = makeMockDb({ taxRate: 0.05, failBookingTotalUpdate: true });
    await expect(
      syncExpectedTimesAdmin(db, "bk-1", { syncEarly: true, syncLate: false }),
    ).rejects.toThrow("booking total update failed");
  });
});

describe("DEF-CDX-229: preserve property-configured charge rates on promotion", () => {
  it("preserves existing charge unit_price when supplied is omitted and price_overridden is false", () => {
    const plan = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      items: [{ id: "i1", rate: 4000 } as any],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 900,
          price_overridden: false,
        } as any,
      ],
    } as any);

    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "8-10",
      early_check_in_override: 900,
    });
  });

  it("preserves existing manual override (price_overridden=true) when supplied is omitted", () => {
    const plan = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      items: [{ id: "i1", rate: 4000 } as any],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 600,
          price_overridden: true,
        } as any,
      ],
    } as any);

    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_override: 600,
    });
  });

  it("preserves property-configured early rate (₹900 vs ₹750 default) as override so pricing.ts total stays identical", () => {
    const item: any = {
      id: "i1",
      room_type: "Oak",
      rooms: 1,
      adults: 2,
      children: 0,
      check_in: "2026-10-01",
      check_out: "2026-10-02",
      rate: 4000,
      breakfast_included: false,
      extra_bed: 0,
      pet_size: "none",
      extra_adults: 0,
      drivers: 0,
    };
    const beforeTotal = lineSubtotal(item) + 900; // room + existing ₹900 charge

    const plan = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      earlyRates: { "8-10": 900 },
      items: [item],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 900,
          price_overridden: false,
        } as any,
      ],
    } as any);

    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "8-10",
      early_check_in_override: 900,
    });
    const afterTotal = lineSubtotal({ ...item, ...plan.itemUpdates[0].patch });
    expect(afterTotal).toBe(beforeTotal);
  });

  it("preserves property-configured late check-out rate (₹650 vs ₹500 default) so pricing.ts total stays identical", () => {
    const item: any = {
      id: "i1",
      room_type: "Oak",
      rooms: 1,
      adults: 2,
      children: 0,
      check_in: "2026-10-01",
      check_out: "2026-10-02",
      rate: 4000,
      breakfast_included: false,
      extra_bed: 0,
      pet_size: "none",
      extra_adults: 0,
      drivers: 0,
    };
    const beforeTotal = lineSubtotal(item) + 650;

    const plan = __plan({
      expectedArrival: null,
      standardCheckIn: "13:00",
      expectedDeparture: "14:00",
      standardCheckOut: "11:00",
      lateRates: { "upto-2pm": 650 },
      items: [item],
      charges: [
        {
          id: "c2",
          item_id: "i1",
          category: LATE_CHECK_OUT_CATEGORY,
          quantity: 1,
          unit_price: 650,
          price_overridden: false,
        } as any,
      ],
    } as any);

    expect(plan.chargeDeletes).toEqual(["c2"]);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      late_check_out: true,
      late_check_out_slot: "upto-2pm",
      late_check_out_override: 650,
    });
    const afterTotal = lineSubtotal({ ...item, ...plan.itemUpdates[0].patch });
    expect(afterTotal).toBe(beforeTotal);
  });

  it("does not emit redundant override when existing unit_price matches hardcoded slot default (₹750)", () => {
    const plan = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      items: [{ id: "i1", rate: 4000 } as any],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 750,
          price_overridden: false,
        } as any,
      ],
    } as any);

    expect(plan.chargeDeletes).toEqual(["c1"]);
    expect(plan.itemUpdates[0].patch.early_check_in_override).toBeUndefined();
  });

  it("respects explicit supplied.unitPrice (including null to clear) over existing charge", () => {
    const withSupplied = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      items: [{ id: "i1", rate: 4000 } as any],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 900,
          price_overridden: false,
        } as any,
      ],
      overrides: [{ itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: 1100 }],
    } as any);

    expect(withSupplied.itemUpdates[0].patch.early_check_in_override).toBe(1100);

    const withCleared = __plan({
      expectedArrival: "08:00",
      standardCheckIn: "13:00",
      expectedDeparture: null,
      standardCheckOut: "11:00",
      items: [{ id: "i1", rate: 4000, early_check_in_override: 900 } as any],
      charges: [
        {
          id: "c1",
          item_id: "i1",
          category: EARLY_CHECK_IN_CATEGORY,
          quantity: 1,
          unit_price: 900,
          price_overridden: false,
        } as any,
      ],
      overrides: [{ itemId: "i1", category: EARLY_CHECK_IN_CATEGORY, unitPrice: null }],
    } as any);

    expect(withCleared.itemUpdates[0].patch.early_check_in_override).toBeNull();
  });
});
