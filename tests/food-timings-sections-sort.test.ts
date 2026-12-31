import { describe, expect, it, vi } from "vitest";
import {
  getKitchenAvailabilityStatus,
  resolveItemMealSection,
  sortMenuItemsByPriceAsc,
  validateKitchenServiceHours,
} from "../src/lib/food-ordering-core";
import { sortDiningCategories } from "../src/lib/food-ordering-dining";
import {
  assertOrderKitchensOpen,
  createCanonicalFoodOrderServer,
  fetchPublicFoodMenuServer,
} from "../src/lib/food-ordering-server";
import { upsertKitchen, upsertMenuItem } from "../src/lib/food-ordering-api";

function istDate(hhmm: string): Date {
  return new Date(`2026-12-31T${hhmm}:00+05:30`);
}

describe("sortMenuItemsByPriceAsc", () => {
  it("sorts items ascending by guest_price, ties by name, and puts null prices last", () => {
    const input = [
      { id: "1", name: "Zesty Pasta", guest_price: 240 },
      { id: "2", name: "Masala Dosa", guest_price: 120 },
      { id: "3", name: "Idli Plate", guest_price: 120 },
      { id: "4", name: "Filter Coffee", guest_price: 59.5 },
      { id: "5", name: "Unpriced Special", guest_price: null },
    ];
    const sorted = sortMenuItemsByPriceAsc(input);
    expect(sorted.map((x) => x.name)).toEqual([
      "Filter Coffee",
      "Idli Plate",
      "Masala Dosa",
      "Zesty Pasta",
      "Unpriced Special",
    ]);
  });
});

describe("validateKitchenServiceHours", () => {
  it("validates all_day and split slots, rejecting invalid ranges", () => {
    expect(validateKitchenServiceHours({ mode: "all_day" }).valid).toBe(true);
    expect(validateKitchenServiceHours({ mode: "slots", slots: [] }).valid).toBe(false);
    expect(
      validateKitchenServiceHours({
        mode: "slots",
        slots: [{ start: "11:30", end: "07:00" }],
      }).valid,
    ).toBe(false);

    expect(
      validateKitchenServiceHours({
        mode: "slots",
        slots: [
          { start: "07:00", end: "12:00" },
          { start: "11:30", end: "15:00" },
        ],
      }).valid,
    ).toBe(false);

    const ok = validateKitchenServiceHours({
      mode: "slots",
      slots: [
        { start: "16:00", end: "21:30", label: "Evening" },
        { start: "07:00", end: "11:30", label: "Morning" },
      ],
    });
    expect(ok.valid).toBe(true);
    expect(ok.normalized).toEqual({
      mode: "slots",
      slots: [
        { start: "07:00", end: "11:30", label: "Morning" },
        { start: "16:00", end: "21:30", label: "Evening" },
      ],
    });
  });
});

describe("getKitchenAvailabilityStatus (IST)", () => {
  const kafiDosa = {
    name: "Kafi Dosa",
    active: true,
    service_hours: {
      mode: "slots" as const,
      slots: [
        { start: "07:00", end: "11:30", label: "Morning Tiffins" },
        { start: "16:00", end: "21:30", label: "Evening Tiffins" },
      ],
    },
  };

  it("enforces global 10:25 PM - 7:00 AM IST window even for all_day kitchens", () => {
    const allDay = { name: "Food Magic", active: true, service_hours: null };
    expect(getKitchenAvailabilityStatus(allDay, istDate("07:00")).isOpen).toBe(true);
    expect(getKitchenAvailabilityStatus(allDay, istDate("22:24")).isOpen).toBe(true);

    const closedNight = getKitchenAvailabilityStatus(allDay, istDate("22:25"));
    expect(closedNight.isOpen).toBe(false);
    expect(closedNight.reason).toBe("global_closed");

    const closedMorning = getKitchenAvailabilityStatus(allDay, istDate("06:59"));
    expect(closedMorning.isOpen).toBe(false);
    expect(closedMorning.reason).toBe("global_closed");
  });

  it("handles multiple split slots and boundary minutes accurately", () => {
    const morningOpen = getKitchenAvailabilityStatus(kafiDosa, istDate("07:00"));
    expect(morningOpen.isOpen).toBe(true);
    expect(morningOpen.currentSlotLabel).toContain("Morning Tiffins");

    const middayClosed = getKitchenAvailabilityStatus(kafiDosa, istDate("11:30"));
    expect(middayClosed.isOpen).toBe(false);
    expect(middayClosed.reason).toBe("outside_slots");
    expect(middayClosed.nextOpenLabel).toBe("4:00 PM IST");

    expect(getKitchenAvailabilityStatus(kafiDosa, istDate("16:00")).isOpen).toBe(true);

    const nightClosed = getKitchenAvailabilityStatus(kafiDosa, istDate("21:30"));
    expect(nightClosed.isOpen).toBe(false);
    expect(nightClosed.reason).toBe("outside_slots");
  });

  it("caps slot availability at global 10:25 PM cutoff", () => {
    const lateSlotKitchen = {
      name: "Late Kitchen",
      active: true,
      service_hours: {
        mode: "slots" as const,
        slots: [{ start: "18:00", end: "23:30", label: "Dinner" }],
      },
    };
    expect(getKitchenAvailabilityStatus(lateSlotKitchen, istDate("22:24")).isOpen).toBe(true);
    const atCutoff = getKitchenAvailabilityStatus(lateSlotKitchen, istDate("22:25"));
    expect(atCutoff.isOpen).toBe(false);
    expect(atCutoff.reason).toBe("global_closed");

    // Next-day reopening during evening global shutdown (11:00 PM IST with 6:00 PM - 9:30 PM slot)
    const eveningShutdown = getKitchenAvailabilityStatus(
      {
        name: "Evening Kitchen",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [{ start: "18:00", end: "21:30" }],
        },
      },
      istDate("23:00"),
    );
    expect(eveningShutdown.isOpen).toBe(false);
    expect(eveningShutdown.nextOpenLabel).toBe("6:00 PM IST tomorrow");

    // Early-morning global shutdown (2:00 AM IST with 6:00 PM - 9:30 PM slot -> opens today)
    const morningShutdown = getKitchenAvailabilityStatus(
      {
        name: "Evening Kitchen",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [{ start: "18:00", end: "21:30" }],
        },
      },
      istDate("02:00"),
    );
    expect(morningShutdown.isOpen).toBe(false);
    expect(morningShutdown.nextOpenLabel).toBe("6:00 PM IST");

    // Schedule that never intersects global 7:00 AM - 10:25 PM window
    const nonIntersecting = getKitchenAvailabilityStatus(
      {
        name: "Night Only",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [{ start: "23:00", end: "23:30" }],
        },
      },
      istDate("23:00"),
    );
    expect(nonIntersecting.isOpen).toBe(false);
    expect(nonIntersecting.nextOpenLabel).toBeNull();
  });

  it("shows temporarily closed (with optional reason) and distinguishes inactive / invalid JSON", () => {
    const paused = {
      name: "Kafi Dosa",
      active: true,
      service_hours: {
        mode: "slots" as const,
        slots: [{ start: "07:00", end: "11:30" }],
        manual_closed: true,
        manual_closed_reason: "Equipment maintenance",
      },
    };
    const res = getKitchenAvailabilityStatus(paused, istDate("08:30"));
    expect(res.isOpen).toBe(false);
    expect(res.reason).toBe("manual_closed");
    expect(res.nextOpenLabel).toBeNull();
    expect(res.closedMessage.toLowerCase()).toContain("temporarily");
    expect(res.closedMessage).not.toContain("Kafi Dosa");
    expect(res.closedMessage).not.toContain("Equipment maintenance");

    const inactive = getKitchenAvailabilityStatus(
      { name: "Old Kitchen", active: false, service_hours: null },
      istDate("09:00"),
    );
    expect(inactive.isOpen).toBe(false);
    expect(inactive.reason).toBe("inactive");

    const invalidJson = getKitchenAvailabilityStatus(
      { name: "Broken Kitchen", active: true, service_hours: { mode: "bad" } as any },
      istDate("09:00"),
    );
    expect(invalidJson.isOpen).toBe(false);
    expect(invalidJson.reason).toBe("invalid_schedule");

    const emptySlots = getKitchenAvailabilityStatus(
      { name: "Empty Slots", active: true, service_hours: { mode: "slots", slots: [] } },
      istDate("09:00"),
    );
    expect(emptySlots.isOpen).toBe(false);
    expect(emptySlots.reason).toBe("invalid_schedule");

    const nullSlotEntry = getKitchenAvailabilityStatus(
      {
        name: "Null Slot Entry",
        active: true,
        service_hours: { mode: "slots", slots: [{ start: "07:00", end: "11:30" }, null as any] },
      },
      istDate("09:00"),
    );
    expect(nullSlotEntry.isOpen).toBe(false);
    expect(nullSlotEntry.reason).toBe("invalid_schedule");

    const nonArraySlots = getKitchenAvailabilityStatus(
      {
        name: "Non-Array Slots",
        active: true,
        service_hours: { mode: "slots", slots: "bad" as any },
      },
      istDate("09:00"),
    );
    expect(nonArraySlots.isOpen).toBe(false);
    expect(nonArraySlots.reason).toBe("invalid_schedule");

    const malformedTime = getKitchenAvailabilityStatus(
      {
        name: "Malformed Time",
        active: true,
        service_hours: { mode: "slots", slots: [{ start: "07:00", end: "11:30" }, { start: "bad", end: "21:00" }] },
      },
      istDate("09:00"),
    );
    expect(malformedTime.isOpen).toBe(false);
    expect(malformedTime.reason).toBe("invalid_schedule");

    const overlappingSlots = getKitchenAvailabilityStatus(
      {
        name: "Overlapping Slots",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [
            { start: "07:00", end: "12:00" },
            { start: "11:30", end: "15:00" },
          ],
        },
      },
      istDate("09:00"),
    );
    expect(overlappingSlots.isOpen).toBe(false);
    expect(overlappingSlots.reason).toBe("invalid_schedule");

    // Non-string manual-closure metadata must fail safely without throwing TypeError
    const badReasonSlots = getKitchenAvailabilityStatus(
      {
        name: "Bad Reason",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [{ start: "07:00", end: "11:30" }],
          manual_closed: true,
          manual_closed_reason: 123 as any,
        },
      },
      istDate("09:00"),
    );
    expect(badReasonSlots.isOpen).toBe(false);
    expect(badReasonSlots.reason).toBe("invalid_schedule");

    const badBySlots = getKitchenAvailabilityStatus(
      {
        name: "Bad By",
        active: true,
        service_hours: {
          mode: "slots",
          slots: [{ start: "07:00", end: "11:30" }],
          manual_closed: true,
          manual_closed_by: { id: 1 } as any,
        },
      },
      istDate("09:00"),
    );
    expect(badBySlots.isOpen).toBe(false);
    expect(badBySlots.reason).toBe("invalid_schedule");

    const badAtAllDay = getKitchenAvailabilityStatus(
      {
        name: "Bad At",
        active: true,
        service_hours: {
          mode: "all_day",
          manual_closed: true,
          manual_closed_at: 999999 as any,
        },
      },
      istDate("09:00"),
    );
    expect(badAtAllDay.isOpen).toBe(false);
    expect(badAtAllDay.reason).toBe("invalid_schedule");

    expect(
      validateKitchenServiceHours({
        mode: "slots",
        slots: [{ start: "07:00", end: "11:30" }],
        manual_closed: true,
        manual_closed_reason: 123 as any,
      }).valid,
    ).toBe(false);
    expect(
      validateKitchenServiceHours({
        mode: "all_day",
        manual_closed: true,
        manual_closed_by: true as any,
      }).valid,
    ).toBe(false);
    expect(
      validateKitchenServiceHours({
        mode: "all_day",
        manual_closed: true,
        manual_closed_at: ["2026-12-31"] as any,
      }).valid,
    ).toBe(false);
  });
});

describe("assertOrderKitchensOpen", () => {
  it("rejects orders containing items from closed kitchens and allows open ones", () => {
    const kitchensById = new Map([
      [
        "k-open",
        {
          id: "k-open",
          name: "Food Magic",
          active: true,
          service_hours: { mode: "all_day" as const },
        },
      ],
      [
        "k-closed",
        {
          id: "k-closed",
          name: "Kafi Dosa",
          active: true,
          service_hours: {
            mode: "slots" as const,
            slots: [{ start: "07:00", end: "11:30" }],
          },
        },
      ],
    ]);

    expect(() =>
      assertOrderKitchensOpen(
        [{ menuItem: { kitchen_id: "k-open", name: "Veg Biryani" } }],
        kitchensById,
        istDate("13:00"),
      ),
    ).not.toThrow();

    expect(() =>
      assertOrderKitchensOpen(
        [{ menuItem: { kitchen_id: "k-closed", name: "Masala Dosa" } }],
        kitchensById,
        istDate("13:00"),
      ),
    ).toThrow(/unavailable/i);

    expect(() =>
      assertOrderKitchensOpen(
        [{ menuItem: { kitchen_id: "k-other-property", name: "Foreign Dish" } }],
        kitchensById,
        istDate("13:00"),
      ),
    ).toThrow(/unavailable/i);
  });
});

describe("resolveItemMealSection and sortDiningCategories", () => {
  it("respects dish override -> kitchen default -> category heuristic", () => {
    const tiffinKitchen = { default_meal_section: "tiffins" as const };
    const neutralKitchen = { default_meal_section: null };

    expect(
      resolveItemMealSection(
        { category: "Biryani", meal_section: "beverages" },
        tiffinKitchen,
      ),
    ).toBe("beverages");

    expect(
      resolveItemMealSection(
        { category: "Specials", meal_section: null },
        tiffinKitchen,
      ),
    ).toBe("tiffins");

    expect(
      resolveItemMealSection(
        { category: "Dosa Classics", meal_section: null },
        neutralKitchen,
      ),
    ).toBe("tiffins");

    expect(
      resolveItemMealSection(
        { category: "Main Course", meal_section: null },
        neutralKitchen,
      ),
    ).toBe("lunch_dinner");
  });

  it("ranks Tiffin categories ahead of Soups and Starters", () => {
    const ordered = sortDiningCategories([
      "Soups",
      "Dosa Classics",
      "Idli, Vada & Bonda",
      "Starters",
    ]);
    expect(ordered).toEqual([
      "Idli, Vada & Bonda",
      "Dosa Classics",
      "Soups",
      "Starters",
    ]);
  });
});

describe("fetchPublicFoodMenuServer pre-migration fallback & property scoping", () => {
  it("falls back cleanly when new columns do not exist yet and scopes by property_id", async () => {
    const seenEqs: Array<{ table: string; col: string; val: unknown }> = [];

    vi.resetModules();
    vi.doMock("@/integrations/supabase/client.server", () => ({
      supabaseAdmin: {
        from: (table: string) => {
          const state: { selectCols?: string } = {};
          const builder: any = {
            select: (cols: string) => {
              state.selectCols = cols;
              return builder;
            },
            eq: (col: string, val: unknown) => {
              seenEqs.push({ table, col, val });
              return builder;
            },
            in: () => builder,
            not: () => builder,
            order: () => builder,
            maybeSingle: async () => ({
              data: { id: "hotel-the-sunrise-inn", name: "The Sunrise Inn" },
              error: null,
            }),
            then: (resolve: (val: any) => void) => {
              if (
                table === "kitchens" &&
                state.selectCols?.includes("service_hours")
              ) {
                return resolve({
                  data: null,
                  error: { code: "42703", message: 'column kitchens.service_hours does not exist' },
                });
              }
              if (
                table === "menu_items" &&
                state.selectCols?.includes("meal_section")
              ) {
                return resolve({
                  data: null,
                  error: { code: "42703", message: 'column menu_items.meal_section does not exist' },
                });
              }
              if (table === "kitchens") {
                return resolve({
                  data: [
                    {
                      id: "k1",
                      property_id: "hotel-the-sunrise-inn",
                      name: "Sunrise Kitchen",
                      kitchen_type: "in_house",
                      active: true,
                    },
                  ],
                  error: null,
                });
              }
              if (table === "menu_items") {
                return resolve({
                  data: [
                    {
                      id: "m1",
                      property_id: "hotel-the-sunrise-inn",
                      kitchen_id: "k1",
                      name: "Plain Dosa",
                      category: "Dosa Classics",
                      dietary_type: "Veg",
                      description: "",
                      image_url: "",
                      in_stock: true,
                      guest_price: 90,
                      pricing_status: "approved",
                    },
                    {
                      id: "m2",
                      property_id: "hotel-the-sunrise-inn",
                      kitchen_id: "k1",
                      name: "Tea",
                      category: "Beverages",
                      dietary_type: "Veg",
                      description: "",
                      image_url: "",
                      in_stock: true,
                      guest_price: 30,
                      pricing_status: "approved",
                    },
                  ],
                  error: null,
                });
              }
              return resolve({ data: [], error: null });
            },
          };
          return builder;
        },
      },
    }));

    const res = await fetchPublicFoodMenuServer("hotel-the-sunrise-inn");
    expect(res.property.id).toBe("hotel-the-sunrise-inn");
    expect(res.items.map((i: any) => i.name)).toEqual(["Tea", "Plain Dosa"]);
    expect(
      seenEqs.some((e) => e.table === "menu_items" && e.col === "property_id" && e.val === "hotel-the-sunrise-inn"),
    ).toBe(true);
    vi.doUnmock("@/integrations/supabase/client.server");
  });
});

describe("createCanonicalFoodOrderServer authoritative kitchen enforcement", () => {
  it("rejects closed-kitchen orders before inserting into food_orders", async () => {
    let foodOrderInserted = false;
    const mockDb: any = {
      from: (table: string) => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          ilike: () => b,
          order: () => b,
          limit: () => b,
          insert: () => {
            if (table === "food_orders") foodOrderInserted = true;
            return b;
          },
          single: async () => ({ data: null, error: null }),
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: (v: any) => void) => {
            if (table === "kitchens") {
              return resolve({
                data: [
                  {
                    id: "k-closed",
                    property_id: "hotel-excella",
                    name: "Kafi Dosa",
                    kitchen_type: "in_house",
                    whatsapp_phone: "",
                    vendor_tax_percent: 5,
                    vendor_tax_included: true,
                    default_margin_percent: 0,
                    active: true,
                    service_hours: {
                      mode: "slots",
                      slots: [{ start: "07:00", end: "11:30" }],
                    },
                  },
                ],
                error: null,
              });
            }
            if (table === "menu_items") {
              return resolve({
                data: [
                  {
                    id: "11111111-1111-4111-8111-111111111111",
                    property_id: "hotel-excella",
                    kitchen_id: "k-closed",
                    sort_order: 1,
                    dietary_type: "Veg",
                    category: "Dosa Classics",
                    name: "Masala Dosa",
                    description: "",
                    image_url: "",
                    in_stock: true,
                    vendor_price: 90,
                    guest_price: 120,
                    pricing_status: "approved",
                  },
                ],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
        return b;
      },
    };

    await expect(
      createCanonicalFoodOrderServer(
        {
          property_id: "hotel-excella",
          guest_name: "Test Guest",
          phone: "9876543210",
          walk_in: true,
          items: [{ menu_item_id: "11111111-1111-4111-8111-111111111111", quantity: 1 }],
        },
        {
          dbClient: mockDb,
          enforceOrderingHours: true,
          now: istDate("14:00"),
          todayYmd: "2026-12-31",
        },
      ),
    ).rejects.toThrow(/next available at 7:00 AM IST tomorrow|unavailable/i);
    expect(foodOrderInserted).toBe(false);
  });
});

describe("pre-migration write fallback in food-ordering-api", () => {
  it("throws migration-pending error instead of silently dropping custom kitchen timings", async () => {
    vi.resetModules();
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: {
        from: () => ({
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: null,
                error: { code: "42703", message: 'column "service_hours" of relation "kitchens" does not exist' },
              }),
            }),
          }),
        }),
      },
    }));

    const api = await import("../src/lib/food-ordering-api");
    await expect(
      api.upsertKitchen({
        property_id: "hotel-excella",
        name: "Kafi Dosa",
        kitchen_type: "in_house",
        whatsapp_phone: "",
        service_hours: { mode: "slots", slots: [{ start: "07:00", end: "11:30" }] },
        default_meal_section: "tiffins",
      }),
    ).rejects.toThrow(/Pending database migration/i);

    await expect(
      api.upsertMenuItem({
        property_id: "hotel-excella",
        kitchen_id: "k1",
        category: "Beverages",
        meal_section: "beverages",
        name: "Filter Coffee",
        vendor_price: 40,
        guest_price: 60,
      }),
    ).rejects.toThrow(/Pending database migration/i);

    expect(typeof upsertKitchen).toBe("function");
    expect(typeof upsertMenuItem).toBe("function");
    vi.doUnmock("@/integrations/supabase/client");
  });
});
