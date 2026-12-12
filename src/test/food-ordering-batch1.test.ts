import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseCopilotOpFromModel } from "@/lib/copilot.functions";
import { buildFoodOrderPreview, executeStayOp } from "@/lib/copilot-stay-ops";
import { assertCheckoutAllowed, evaluateActiveFoodOrderBlockers, runCheckoutWithOverride, validateCheckout } from "@/lib/checkout-validation";
import {
  deriveParentOrderStatusFromKots,
  exportMenuCsv,
  validateFoodOrderCancellation,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";

const REPO_ROOT = path.resolve(__dirname, "../..");

const { KITCHENS, DISHES } = vi.hoisted(() => {
  const kitchens: KitchenRow[] = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      property_id: "hotel-excella",
      name: "Food Magic",
      kitchen_type: "third_party",
      whatsapp_phone: "9888777666",
      vendor_tax_percent: 5,
      vendor_tax_included: false,
      default_margin_percent: 25,
      active: true,
    },
  ];
  const dishes: MenuItemRow[] = [
    {
      id: "aaaa1111-1111-4111-8111-111111111111",
      property_id: "hotel-excella",
      kitchen_id: kitchens[0].id,
      sort_order: 1,
      dietary_type: "Non-Veg",
      category: "Biryani",
      name: "Chicken Biryani",
      description: "Dum biryani",
      image_url: "",
      in_stock: true,
      vendor_price: 180,
      guest_price: 260,
      pricing_status: "approved",
    },
  ];
  return { KITCHENS: kitchens, DISHES: dishes };
});

vi.mock("@/lib/bookings-api", () => ({
  getBooking: vi.fn().mockResolvedValue({
    id: "bk-204",
    property_id: "hotel-excella",
    booking_reference: "HEXB-204",
    guest_name: "Ravi Teja",
    phone: "9123456789",
    status: "Checked-In",
  }),
  updateBooking: vi.fn(),
  setBookingStatus: vi.fn(),
}));

vi.mock("@/lib/booking-items-api", () => ({
  listBookingItems: vi.fn().mockResolvedValue([{ id: "it-204", assigned_room_id: "rm-204" }]),
}));

vi.mock("@/lib/rooms-api", () => ({
  listRooms: vi.fn().mockResolvedValue([{ id: "rm-204", room_number: "204" }]),
}));

vi.mock("@/lib/food-ordering-api", async (orig) => {
  const actual = await (orig as any)();
  return {
    ...actual,
    listKitchens: vi.fn().mockResolvedValue(KITCHENS),
    listMenuItems: vi.fn().mockResolvedValue(DISHES),
  };
});

describe("Batch 1: Copilot Food Order, KOT Status Rollup, Strict Checkout Gate & Vendor CSV", () => {
  it("1. registers food_order in opKinds allowlist and passes per-dish notes + guest phone without 9985908131 fallback", async () => {
    const fnSource = fs.readFileSync(path.join(REPO_ROOT, "src/lib/copilot.functions.ts"), "utf8");
    const opKindsBlock = fnSource.match(/const opKinds = \[([\s\S]*?)\] as const;/)?.[1] ?? "";
    expect(opKindsBlock).toContain('"food_order"');

    const parsed = parseCopilotOpFromModel("food_order", {
      room_number: "204",
      items: [{ name: "chicken biryani", quantity: 2, notes: "Less spicy, extra raita" }],
      notes: "Send spoons",
    });
    expect(parsed).toMatchObject({
      kind: "food_order",
      room_number: "204",
      items: [{ name: "chicken biryani", quantity: 2, notes: "Less spicy, extra raita" }],
      notes: "Send spoons",
    });

    const preview = await buildFoodOrderPreview(
      "bk-204",
      { roomNumber: "204", items: (parsed as any).items, notes: "Send spoons", propertyId: "hotel-excella" },
      { kitchens: KITCHENS, menuItems: DISHES },
    );
    expect(preview.kind).toBe("food_order");
    if (preview.kind !== "food_order") throw new Error("expected food_order");
    expect(preview.phone).toBe("9123456789");

    const createFoodOrderFn = vi.fn().mockResolvedValue({
      order: { id: "ord-1", order_reference: "FO-HEX-1001", total: 546, folio_charge_id: "chg-1" },
      kots: [{ id: "kot-1", kitchen_id: KITCHENS[0].id, kot_reference: "FO-HEX-1001", order_reference: "FO-HEX-1001" }],
    });
    const res = await executeStayOp(preview, { collectedBy: "Reception", createFoodOrderFn }, { invalidateQueries: vi.fn() } as any);

    expect(createFoodOrderFn).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "9123456789",
        source: "copilot",
        items: [
          {
            menu_item_id: DISHES[0].id,
            quantity: 2,
            notes: "Less spicy, extra raita",
          },
        ],
      }),
    );
    expect(res?.foodOrderResult?.order?.order_reference).toBe("FO-HEX-1001");
    expect(res?.foodOrderResult?.kots).toHaveLength(1);

    // Missing phone fails cleanly instead of silently using hotel reception number "9985908131"
    await expect(
      executeStayOp({ ...preview, phone: "" }, { collectedBy: "Reception", createFoodOrderFn }, { invalidateQueries: vi.fn() } as any),
    ).rejects.toThrow(/Guest mobile number is required/i);
  });

  it("2. derives parent food_orders.status accurately from sibling KOT statuses", () => {
    expect(deriveParentOrderStatusFromKots(["new", "sent_to_kitchen"])).toBe("sent_to_kitchen");
    expect(deriveParentOrderStatusFromKots(["preparing", "sent_to_kitchen"])).toBe("preparing");
    expect(deriveParentOrderStatusFromKots(["ready", "preparing"])).toBe("ready");
    expect(deriveParentOrderStatusFromKots(["delivered", "preparing"])).toBe("ready");
    expect(deriveParentOrderStatusFromKots(["delivered", "delivered"])).toBe("delivered");
    expect(deriveParentOrderStatusFromKots(["delivered", "cancelled"])).toBe("delivered");
    expect(deriveParentOrderStatusFromKots(["cancelled"])).toBe("cancelled");
  });

  it("3. blocks guest 120s self-cancellation once kitchen marks preparing or ready", () => {
    const createdIso = "2026-12-12T06:00:00.000Z";
    const withinWindowMs = new Date(createdIso).getTime() + 30_000;

    expect(
      validateFoodOrderCancellation({
        orderStatus: "new",
        kotStatuses: ["sent_to_kitchen"],
        createdAtIso: createdIso,
        isStaffOrAdmin: false,
        nowMs: withinWindowMs,
      }),
    ).toEqual({ allowed: true });

    const preparingRes = validateFoodOrderCancellation({
      orderStatus: "preparing",
      kotStatuses: ["preparing"],
      createdAtIso: createdIso,
      isStaffOrAdmin: false,
      nowMs: withinWindowMs,
    });
    expect(preparingRes.allowed).toBe(false);
    if (!preparingRes.allowed) {
      expect(preparingRes.code).toBe("ALREADY_PREPARING");
      expect(preparingRes.message).toContain("kitchen has already started preparing");
    }

    const readyRes = validateFoodOrderCancellation({
      orderStatus: "ready",
      kotStatuses: ["ready"],
      createdAtIso: createdIso,
      isStaffOrAdmin: false,
      nowMs: withinWindowMs,
    });
    expect(readyRes.allowed).toBe(false);
    if (!readyRes.allowed) {
      expect(readyRes.code).toBe("ALREADY_PREPARING");
    }

    // Staff/Admin with reason can still cancel before delivery
    expect(
      validateFoodOrderCancellation({
        orderStatus: "preparing",
        kotStatuses: ["preparing"],
        createdAtIso: createdIso,
        isStaffOrAdmin: true,
        reason: "Guest left early",
        nowMs: withinWindowMs,
      }),
    ).toEqual({ allowed: true });
  });

  it("4. blocks checkout via ACTIVE_FOOD_ORDER_BLOCKER for unposted or preparing orders and clears once posted+delivered or cancelled", async () => {
    const makeDb = (foodOrders: any[]) => ({
      from: (tbl: string) => {
        const makeResult = () => {
          if (tbl === "bookings") {
            return {
              data: { id: "bk-1", amount: 2500, advance_paid: 2500, status: "Checked-In", security_deposit_amount: 0, security_deposit_status: null },
              error: null,
            };
          }
          if (tbl === "booking_charges") return { data: [], error: null };
          if (tbl === "food_orders") return { data: foodOrders, error: null };
          return { data: [], error: null };
        };
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => makeResult(),
          then: (res: (v: any) => void) => res(makeResult()),
        };
        return chain;
      },
    });

    // Blocked when order is unposted
    const unpostedCheck = await validateCheckout(
      "bk-1",
      makeDb([
        { id: "ord-1", order_reference: "FO-HEX-101", room_number: "204", total: 546, status: "delivered", folio_charge_id: null },
      ]) as any,
    );
    expect(unpostedCheck.ok).toBe(false);
    expect(unpostedCheck.blockers[0].code).toBe("ACTIVE_FOOD_ORDER_BLOCKER");
    expect(unpostedCheck.blockers[0].message).toContain("FO-HEX-101");

    // Blocked when order is posted yet kitchen is still preparing
    const preparingCheck = await validateCheckout(
      "bk-1",
      makeDb([
        { id: "ord-2", order_reference: "FO-HEX-102", room_number: "204", total: 546, status: "preparing", folio_charge_id: "chg-1" },
      ]) as any,
    );
    expect(preparingCheck.ok).toBe(false);
    expect(preparingCheck.blockers[0].code).toBe("ACTIVE_FOOD_ORDER_BLOCKER");

    // Admin balance override CANNOT bypass ACTIVE_FOOD_ORDER_BLOCKER
    await expect(
      runCheckoutWithOverride("bk-1", true, async () => {
        const blockers = evaluateActiveFoodOrderBlockers([
          { id: "ord-2", order_reference: "FO-HEX-102", room_number: "204", total: 546, status: "preparing", folio_charge_id: "chg-1" },
        ]);
        const err: any = new Error(blockers[0].message);
        err.code = blockers[0].code;
        err.blockers = blockers;
        throw err;
      }),
    ).rejects.toThrow(/FO-HEX-102/);

    // Passes cleanly once posted AND delivered, OR cancelled, OR paid_direct
    const okDelivered = await validateCheckout(
      "bk-1",
      makeDb([
        { id: "ord-3", order_reference: "FO-HEX-103", room_number: "204", total: 546, status: "delivered", folio_charge_id: "chg-1" },
        { id: "ord-4", order_reference: "FO-HEX-104", room_number: "204", total: 200, status: "cancelled", folio_charge_id: null },
        { id: "ord-5", order_reference: "FO-HEX-105", room_number: "204", total: 100, status: "paid_direct", folio_charge_id: null },
      ]) as any,
    );
    expect(okDelivered.ok).toBe(true);
    expect(okDelivered.blockers).toHaveLength(0);
    expect(assertCheckoutAllowed).toBeDefined();
  });

  it("5. exportMenuCsv outputs vendor_price for kitchen vendors without leaking guest selling price", () => {
    const csvVendor = exportMenuCsv(DISHES, false);
    const lines = csvVendor.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).not.toContain("Guest_Price");
    expect(lines[1]).toContain(",180,");
    expect(lines[1]).not.toContain("260");

    const csvAdmin = exportMenuCsv(DISHES, true);
    expect(csvAdmin).toContain("Vendor_Price,Guest_Price");
    expect(csvAdmin).toContain(",260,");
  });

  it("6. verifies UI cleanups: no duplicate Topbar, neutral badge for General items, booking propertyId forwarding & Portal prop alignment", () => {
    const opsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    expect(opsSrc).not.toContain("<Topbar");
    expect(opsSrc).toContain("Collect Cash / UPI");
    expect(opsSrc).toContain('paid_direct');

    const orderFoodSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/order-food.tsx"), "utf8");
    expect(orderFoodSrc).toContain("DietaryBadge dietaryType=");
    expect(orderFoodSrc).toContain('title={dietaryType || "General"}');

    const chargesSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/in-house-charges-section.tsx"), "utf8");
    expect(chargesSrc).toContain("propertyId={propertyId}");

    const portalSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain("b.property?.name");
    expect(portalSrc).toContain("b.property?.phone");
  });
});
