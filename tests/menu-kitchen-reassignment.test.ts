import { describe, expect, it, vi } from "vitest";
import {
  buildMenuReassignmentPlan,
  isAuthorizedMenuReassignRole,
  saveDishWithOptionalReassignment,
} from "@/lib/menu-reassignment";
import { executeMenuReassignmentServer } from "@/lib/menu-reassignment.functions";

describe("Menu Kitchen Reassignment", () => {
  const kFoodMagic = {
    id: "k-fm",
    property_id: "hotel-excella",
    name: "Food Magic",
    kitchen_type: "third_party",
  };
  const kStore = {
    id: "k-store",
    property_id: "hotel-excella",
    name: "Hotel Excella Store & Pantry",
    kitchen_type: "in_house",
  };
  const kSunrise = {
    id: "k-sun",
    property_id: "hotel-the-sunrise-inn",
    name: "Sunrise Pantry",
    kitchen_type: "in_house",
  };
  const kitchensById = new Map([
    [kFoodMagic.id, kFoodMagic],
    [kStore.id, kStore],
  ]);

  const waterItem = {
    id: "it-water",
    property_id: "hotel-excella",
    kitchen_id: "k-fm",
    name: "Water Bottle",
    category: "Cold Beverages",
    guest_price: 25,
    pricing_status: "approved",
  };
  const teaItem = {
    id: "it-tea",
    property_id: "hotel-excella",
    kitchen_id: "k-fm",
    name: "Special Tea",
    category: "Hot Beverages",
    guest_price: 50,
    pricing_status: "approved",
  };

  it("enforces role permissions and blocks kitchen/kitchen_vendor and non-admin callers", () => {
    expect(isAuthorizedMenuReassignRole("admin")).toBe(true);
    expect(isAuthorizedMenuReassignRole("owner")).toBe(true);
    expect(isAuthorizedMenuReassignRole("kitchen")).toBe(false);
    expect(isAuthorizedMenuReassignRole("kitchen_vendor")).toBe(false);
    expect(isAuthorizedMenuReassignRole("fo_staff")).toBe(false);

    expect(() =>
      buildMenuReassignmentPlan({
        propertyId: "hotel-excella",
        actorId: "u-kit",
        actorLabel: "vendor@foodmagic.in",
        actorRole: "kitchen",
        hasPropertyAccess: true,
        destinationKitchen: kStore,
        kitchensById,
        items: [waterItem],
      }),
    ).toThrow(/Forbidden/);
  });

  it("enforces strict property isolation on destination kitchen and items", () => {
    expect(() =>
      buildMenuReassignmentPlan({
        propertyId: "hotel-excella",
        actorId: "u-adm",
        actorLabel: "admin@hotelexcella.in",
        actorRole: "admin",
        hasPropertyAccess: true,
        destinationKitchen: kSunrise,
        kitchensById,
        items: [waterItem],
      }),
    ).toThrow(/different property/);

    expect(() =>
      buildMenuReassignmentPlan({
        propertyId: "hotel-excella",
        actorId: "u-adm",
        actorLabel: "admin@hotelexcella.in",
        actorRole: "admin",
        hasPropertyAccess: true,
        destinationKitchen: kStore,
        kitchensById,
        items: [{ ...waterItem, property_id: "hotel-the-sunrise-inn" }],
      }),
    ).toThrow(/different property/);
  });

  it("preserves guest_price/pricing_status (updates only kitchen_id + updated_at) and builds audit metadata", () => {
    const plan = buildMenuReassignmentPlan({
      propertyId: "hotel-excella",
      actorId: "u-adm",
      actorLabel: "owner@hotelexcella.in",
      actorRole: "owner",
      hasPropertyAccess: true,
      destinationKitchen: kStore,
      kitchensById,
      items: [waterItem, teaItem],
      nowIso: "2026-12-31T09:00:00.000Z",
    });

    expect(Object.keys(plan.updatePayload)).toEqual(["kitchen_id", "updated_at"]);
    expect(plan.updatePayload.kitchen_id).toBe("k-store");
    expect(plan.movableItems).toHaveLength(2);
    expect(plan.auditEntry.action).toBe("menu_items_reassigned");
    expect(plan.auditEntry.metadata.source_kitchen_names).toEqual(["Food Magic"]);
    expect(plan.auditEntry.metadata.destination_kitchen_name).toBe("Hotel Excella Store & Pantry");
    expect(plan.auditEntry.metadata.moved_items).toHaveLength(2);
  });

  it("handles partial update failures safely and logs only moved items without touching historical KOTs", async () => {
    const auditInserts: any[] = [];
    const touchedTables: string[] = [];

    const supabaseAdmin = {
      from: (table: string) => {
        touchedTables.push(table);
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "admin" }], error: null }),
            }),
          };
        }
        if (table === "kitchens") {
          return {
            select: () => ({
              eq: async () => ({ data: [kFoodMagic, kStore], error: null }),
            }),
          };
        }
        if (table === "menu_items") {
          return {
            select: () => ({
              in: async () => ({ data: [waterItem, teaItem], error: null }),
            }),
            update: (_patch: any) => ({
              eq: (_col: string, id: string) => ({
                eq: () => ({
                  eq: () => {
                    const p = Promise.resolve(
                      id === "it-tea"
                        ? { data: null, error: { message: "simulated row lock" } }
                        : { data: { id }, error: null },
                    );
                    return Object.assign(p, {
                      select: () => ({
                        maybeSingle: () => p,
                      }),
                    });
                  },
                }),
              }),
            }),
          };
        }
        if (table === "activity_log") {
          return {
            insert: async (payload: any) => {
              auditInserts.push(payload);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const callerSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    };

    const res = await executeMenuReassignmentServer({
      callerSupabase,
      supabaseAdmin,
      userId: "u-adm",
      actorLabel: "admin@hotelexcella.in",
      propertyId: "hotel-excella",
      destinationKitchenId: "k-store",
      itemIds: ["it-water", "it-tea"],
    });

    expect(callerSupabase.rpc).toHaveBeenCalledWith("has_property_access", {
      p_property_id: "hotel-excella",
    });
    expect(res.movedCount).toBe(1);
    expect(res.failedIds).toEqual(["it-tea"]);
    expect(res.failedReasons[0]).toContain("simulated row lock");
    expect(auditInserts).toHaveLength(1);
    expect(auditInserts[0].page).toBe("/menu");
    expect(auditInserts[0].source).toBe("manual");
    expect(auditInserts[0].actor_id).toBe("u-adm");
    expect(auditInserts[0].property_id).toBeUndefined();
    expect(auditInserts[0].property_key).toBe("hotel-excella");
    expect(auditInserts[0].summary).toContain("Hotel Excella Store & Pantry");
    expect(auditInserts[0].metadata.moved_count).toBe(1);
    expect(auditInserts[0].metadata.moved_items).toEqual([
      { id: "it-water", name: "Water Bottle", from_kitchen_id: "k-fm" },
    ]);
    expect(touchedTables).not.toContain("food_order_kots");
    expect(touchedTables).not.toContain("food_orders");
  });

  it("rejects items whose source kitchen is missing from the property lookup", () => {
    expect(() =>
      buildMenuReassignmentPlan({
        propertyId: "hotel-excella",
        actorId: "u-adm",
        actorLabel: "admin@hotelexcella.in",
        actorRole: "admin",
        hasPropertyAccess: true,
        destinationKitchen: kStore,
        kitchensById,
        items: [{ ...waterItem, kitchen_id: "k-missing-unknown" }],
      }),
    ).toThrow(/missing or belongs to a different property/);
  });

  it("rolls back moved items and throws if activity_logs insert fails", async () => {
    const itemKitchens: Record<string, string> = {
      "it-water": "k-fm",
      "it-tea": "k-fm",
    };

    const supabaseAdmin = {
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "admin" }], error: null }),
            }),
          };
        }
        if (table === "kitchens") {
          return {
            select: () => ({
              eq: async () => ({ data: [kFoodMagic, kStore], error: null }),
            }),
          };
        }
        if (table === "menu_items") {
          return {
            select: () => ({
              in: async () => ({ data: [waterItem, teaItem], error: null }),
            }),
            update: (patch: any) => ({
              eq: (_col1: string, id: string) => ({
                eq: () => ({
                  eq: (_col3: string, expectedKitchenId: string) => {
                    const matched = itemKitchens[id] === expectedKitchenId;
                    if (matched) {
                      itemKitchens[id] = patch.kitchen_id;
                    }
                    const p = Promise.resolve({
                      data: matched ? { id } : null,
                      error: null,
                    });
                    return Object.assign(p, {
                      select: () => ({
                        maybeSingle: () => p,
                      }),
                    });
                  },
                }),
              }),
            }),
          };
        }
        if (table === "activity_log") {
          return {
            insert: async () => ({ error: { message: "audit table unavailable" } }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const callerSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    };

    await expect(
      executeMenuReassignmentServer({
        callerSupabase,
        supabaseAdmin,
        userId: "u-adm",
        actorLabel: "admin@hotelexcella.in",
        propertyId: "hotel-excella",
        destinationKitchenId: "k-store",
        itemIds: ["it-water", "it-tea"],
      }),
    ).rejects.toThrow(/Audit log failed.*rolled back 2\/2/);

    expect(itemKitchens["it-water"]).toBe("k-fm");
    expect(itemKitchens["it-tea"]).toBe("k-fm");
  });

  it("treats zero affected rows from concurrent kitchen_id changes as a failure", async () => {
    const auditInserts: any[] = [];
    const supabaseAdmin = {
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "admin" }], error: null }),
            }),
          };
        }
        if (table === "kitchens") {
          return {
            select: () => ({
              eq: async () => ({ data: [kFoodMagic, kStore], error: null }),
            }),
          };
        }
        if (table === "menu_items") {
          return {
            select: () => ({
              in: async () => ({ data: [waterItem, teaItem], error: null }),
            }),
            update: () => ({
              eq: (_col1: string, id: string) => ({
                eq: () => ({
                  eq: () => {
                    const p = Promise.resolve(
                      id === "it-tea"
                        ? { data: null, error: null }
                        : { data: { id }, error: null },
                    );
                    return Object.assign(p, {
                      select: () => ({
                        maybeSingle: () => p,
                      }),
                    });
                  },
                }),
              }),
            }),
          };
        }
        if (table === "activity_log") {
          return {
            insert: async (payload: any) => {
              auditInserts.push(payload);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const callerSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    };

    const res = await executeMenuReassignmentServer({
      callerSupabase,
      supabaseAdmin,
      userId: "u-adm",
      actorLabel: "admin@hotelexcella.in",
      propertyId: "hotel-excella",
      destinationKitchenId: "k-store",
      itemIds: ["it-water", "it-tea"],
    });

    expect(res.movedCount).toBe(1);
    expect(res.failedIds).toEqual(["it-tea"]);
    expect(res.failedReasons[0]).toContain("Modified concurrently");
    expect(auditInserts).toHaveLength(1);
    expect(auditInserts[0].metadata.moved_items).toEqual([
      { id: "it-water", name: "Water Bottle", from_kitchen_id: "k-fm" },
    ]);
  });

  it("counts zero affected rows during rollback as a rollback failure rather than success", async () => {
    const itemKitchens: Record<string, string> = {
      "it-water": "k-fm",
      "it-tea": "k-fm",
    };

    const supabaseAdmin = {
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "admin" }], error: null }),
            }),
          };
        }
        if (table === "kitchens") {
          return {
            select: () => ({
              eq: async () => ({ data: [kFoodMagic, kStore], error: null }),
            }),
          };
        }
        if (table === "menu_items") {
          return {
            select: () => ({
              in: async () => ({ data: [waterItem, teaItem], error: null }),
            }),
            update: (patch: any) => ({
              eq: (_col1: string, id: string) => ({
                eq: () => ({
                  eq: (_col3: string, expectedKitchenId: string) => {
                    // Simulate another process moving it-tea away before rollback runs
                    const isRollbackForTea =
                      patch.kitchen_id === "k-fm" && id === "it-tea";
                    const matched = !isRollbackForTea && itemKitchens[id] === expectedKitchenId;
                    if (matched) {
                      itemKitchens[id] = patch.kitchen_id;
                    }
                    const p = Promise.resolve({
                      data: matched ? { id } : null,
                      error: null,
                    });
                    return Object.assign(p, {
                      select: () => ({
                        maybeSingle: () => p,
                      }),
                    });
                  },
                }),
              }),
            }),
          };
        }
        if (table === "activity_log") {
          return {
            insert: async () => ({ error: { message: "audit insert failed" } }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    const callerSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    };

    await expect(
      executeMenuReassignmentServer({
        callerSupabase,
        supabaseAdmin,
        userId: "u-adm",
        actorLabel: "admin@hotelexcella.in",
        propertyId: "hotel-excella",
        destinationKitchenId: "k-store",
        itemIds: ["it-water", "it-tea"],
      }),
    ).rejects.toThrow(/rolled back 1\/2 moved item\(s\)\. Rollback failed for it-tea\./);

    expect(itemKitchens["it-water"]).toBe("k-fm");
  });

  it("reports explicit partial-success outcome when kitchen move succeeds but dish update fails", async () => {
    const onReassign = vi.fn().mockResolvedValue({
      destinationKitchenName: "Hotel Excella Store & Pantry",
    });
    const upsertDish = vi.fn().mockRejectedValue(new Error("duplicate dish name"));

    const res = await saveDishWithOptionalReassignment({
      itemId: "it-water",
      currentKitchenId: "k-fm",
      currentKitchenName: "Food Magic",
      targetKitchenId: "k-store",
      canReassignKitchen: true,
      fieldsChanged: true,
      onReassign,
      upsertDish,
    });

    expect(onReassign).toHaveBeenCalledWith("it-water", "k-store");
    expect(upsertDish).toHaveBeenCalledWith("k-store", "Hotel Excella Store & Pantry");
    expect(res).toEqual({
      outcome: "partial_moved_save_failed",
      destinationKitchenId: "k-store",
      destinationKitchenName: "Hotel Excella Store & Pantry",
      saveErrorMessage: "duplicate dish name",
    });
  });
});
