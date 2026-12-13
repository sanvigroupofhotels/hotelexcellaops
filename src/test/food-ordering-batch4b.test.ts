import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { matchCopilotMenuItem } from "@/lib/copilot-stay-ops";
import type { MenuItemRow } from "@/lib/food-ordering-core";
import {
  adjustKotItemsServer,
  getVendorPayoutLedgerServer,
} from "@/lib/food-ordering-server";

const REPO_ROOT = path.resolve(__dirname, "../..");

function makeDish(overrides: Partial<MenuItemRow>): MenuItemRow {
  return {
    id: overrides.id ?? "dish-1",
    property_id: "hotel-excella",
    kitchen_id: overrides.kitchen_id ?? "k-1",
    sort_order: 1,
    dietary_type: "Veg",
    category: "Main",
    name: overrides.name ?? "Dish",
    description: "",
    image_url: "",
    in_stock: true,
    vendor_price: 100,
    guest_price: 150,
    pricing_status: "approved",
  };
}

function makeSimpleDb(tables: Record<string, any[]>) {
  const makeChain = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let mode: "select" | "update" | "delete" | "insert" = "select";
    let payload: any = null;
    let single = false;

    const exec = async () => {
      const rows = tables[table] ?? [];
      if (mode === "insert") {
        const arr = Array.isArray(payload) ? payload : [payload];
        rows.push(...arr);
        return { data: single ? arr[0] : arr, error: null };
      }
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        const out = matched.map((r) => Object.assign(r, payload));
        return { data: single ? (out[0] ?? null) : out, error: null };
      }
      if (mode === "delete") {
        tables[table] = rows.filter((r) => !filters.every((f) => f(r)));
        return { data: matched, error: null };
      }
      return { data: single ? (matched[0] ?? null) : matched, error: null };
    };

    const chain: any = {
      select: () => chain,
      insert: (v: any) => { mode = "insert"; payload = v; return chain; },
      update: (v: any) => { mode = "update"; payload = v; return chain; },
      delete: () => { mode = "delete"; return chain; },
      eq: (col: string, val: any) => { filters.push((r) => r[col] === val); return chain; },
      neq: (col: string, val: any) => { filters.push((r) => r[col] !== val); return chain; },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      single: () => { single = true; return exec(); },
      maybeSingle: () => { single = true; return exec(); },
      then: (res: any, rej: any) => exec().then(res, rej),
    };
    return chain;
  };
  return { from: (t: string) => makeChain(t) };
}

describe("Kitchen Batch 4B: Guest Tracking, Room Shift Sync, Vendor Payouts Tab & Copilot Word Matching", () => {
  it("1. matchCopilotMenuItem uses whole-word boundaries so 'tea' never matches 'Steamed Rice'", () => {
    const dishes = [
      makeDish({ id: "d-rice", name: "Steamed Rice" }),
      makeDish({ id: "d-paneer", name: "Paneer Butter Masala" }),
      makeDish({ id: "d-tea", name: "Masala Tea" }),
    ];

    expect(matchCopilotMenuItem("tea", dishes)?.id).toBe("d-tea");
    expect(matchCopilotMenuItem("steamed", dishes)?.id).toBe("d-rice");
    expect(matchCopilotMenuItem("butter", dishes)?.id).toBe("d-paneer");
    // When only Steamed Rice exists, searching "tea" must return null instead of Steamed Rice
    expect(matchCopilotMenuItem("tea", [dishes[0], dishes[1]])).toBeNull();
  });

  it("2. adjustKotItemsServer rejects quantity increases above original ordered quantity", async () => {
    const db = makeSimpleDb({
      kitchens: [
        {
          id: "k-1",
          property_id: "hotel-excella",
          name: "Food Magic",
          kitchen_type: "third_party",
          vendor_tax_percent: 5,
          vendor_tax_included: false,
          active: true,
        },
      ],
      food_orders: [
        { id: "ord-1", property_id: "hotel-excella", order_reference: "FO-1", status: "preparing", tax_rate: 0.05 },
      ],
      food_order_kots: [
        { id: "kot-1", order_id: "ord-1", property_id: "hotel-excella", kitchen_id: "k-1", status: "preparing", guest_subtotal: 300 },
      ],
      food_order_items: [
        { id: "it-1", order_id: "ord-1", kot_id: "kot-1", item_name: "Veg Biryani", quantity: 2, vendor_unit_price: 100, guest_unit_price: 150 },
      ],
    });

    await expect(
      adjustKotItemsServer(
        {
          kotId: "kot-1",
          updates: [{ item_id: "it-1", quantity: 3 }],
          callerRoles: ["kitchen"],
          assignedKitchenId: "k-1",
        },
        db,
      ),
    ).rejects.toThrow(/cannot exceed original ordered quantity/i);
  });

  it("3. getVendorPayoutLedgerServer hides hotel margins and gross guest sales from kitchen logins", async () => {
    const db = makeSimpleDb({
      kitchen_vendor_settlements: [
        {
          id: "set-1",
          property_id: "hotel-excella",
          kitchen_id: "k-vendor",
          period_from: "2026-12-01",
          period_to: "2026-12-07",
          kot_count: 10,
          gross_guest_sales: 12000,
          hotel_margin_earned: 3500,
          vendor_payable_amount: 8500,
          amount_paid: 8500,
          payment_reference: "UTR-BATCH-4B",
          notes: "Mode: UPI",
          created_at: "2026-12-08T10:00:00.000Z",
        },
      ],
      food_order_kots: [
        { id: "k-pend-1", property_id: "hotel-excella", kitchen_id: "k-vendor", status: "delivered", settlement_id: null, vendor_total: 420 },
        { id: "k-pend-2", property_id: "hotel-excella", kitchen_id: "k-vendor", status: "delivered", settlement_id: null, vendor_total: 210 },
      ],
    });

    const ledger = await getVendorPayoutLedgerServer(
      {
        propertyId: "hotel-excella",
        callerRoles: ["kitchen"],
        assignedKitchenId: "k-vendor",
        assignedPropertyId: "hotel-excella",
      },
      db,
    );

    expect(ledger.pendingPayoutKotCount).toBe(2);
    expect(ledger.pendingPayoutAmount).toBe(630);
    expect(ledger.settlements).toHaveLength(1);
    expect(ledger.settlements[0].amount_paid).toBe(8500);
    expect(ledger.settlements[0].payment_reference).toBe("UTR-BATCH-4B");
    expect("gross_guest_sales" in (ledger.settlements[0] as any)).toBe(false);
    expect("hotel_margin_earned" in (ledger.settlements[0] as any)).toBe(false);
  });

  it("4. Guest Portal, /order-food, Reception Blocker, Room Shift & Kitchen UI wiring verified", () => {
    const portalFnSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/food-ordering.functions.ts"), "utf8");
    expect(portalFnSrc).toContain("resolvePortalRef");
    expect(portalFnSrc).toContain("cancelledKotIds");

    const portalUiSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/portal.$token.tsx"), "utf8");
    expect(portalUiSrc).toContain("Sent to Kitchen");
    expect(portalUiSrc).toContain("SAC 996331");
    expect(portalUiSrc).toContain("CGST 2.5%");

    const orderFoodSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/order-food.tsx"), "utf8");
    expect(orderFoodSrc).toContain("excella_food_last_order_");
    expect(orderFoodSrc).toContain("reconcileCartWithLiveMenu");
    expect(orderFoodSrc).toContain("Estimated Prep Time");
    expect(orderFoodSrc).toContain("WhatsApp Reception");
    expect(orderFoodSrc).toContain("Call Reception");

    const blockerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/kitchen/food-order-checkout-blocker-dialog.tsx"),
      "utf8",
    );
    expect(blockerSrc).toContain("handleResolveAllAndProceed");
    expect(blockerSrc).toContain("Mark Delivered");

    const roomShiftSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/booking-room-assignments-api.ts"),
      "utf8",
    );
    expect(roomShiftSrc).toContain("food_order_kots");
    expect(roomShiftSrc).toContain('not("status", "in", "(delivered,cancelled)")');

    const kitchenSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    expect(kitchenSrc).toContain("My Payouts");
    expect(kitchenSrc).toContain("copyTextWithFallback");
    expect(kitchenSrc).toContain("Copy KOT Summary");
    expect(kitchenSrc).toContain("disabled={draftQty >= it.quantity}");
  });

  it("calls all React hooks unconditionally before any early return in PublicOrderFoodPage (prevents React #310)", () => {
    const orderFoodSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/order-food.tsx"), "utf8");
    const pageStart = orderFoodSrc.indexOf("function PublicOrderFoodPage()");
    const nextHelperStart = orderFoodSrc.indexOf("function DietaryBadge(");
    expect(pageStart).toBeGreaterThan(-1);
    expect(nextHelperStart).toBeGreaterThan(pageStart);

    const pageBody = orderFoodSrc.slice(pageStart, nextHelperStart);
    const firstEarlyReturnIdx = pageBody.indexOf("if (menuQ.isLoading)");
    expect(firstEarlyReturnIdx).toBeGreaterThan(-1);

    const afterFirstEarlyReturn = pageBody.slice(firstEarlyReturnIdx);
    const hookMatches = afterFirstEarlyReturn.match(/\b(?:Route\.)?use[A-Z]\w*\s*\(/g) ?? [];
    expect(hookMatches).toEqual([]);
  });
});
