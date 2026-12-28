import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import { ACTIVE_ROLES, ROLE_LABEL } from "@/hooks/use-role";
import { notificationHref } from "@/lib/notifications-api";
import { startupRevealAllowed } from "@/lib/startup-reveal";
import {
  buildGuestFoodWhatsAppMessage,
  buildKitchenKotMessage,
  buildRoomFoodQrUrl,
  computeGuestFoodTotals,
  computeVendorLandedCost,
  DEFAULT_FOOD_GST_RATE,
  exportMenuCsv,
  FOOD_SAC_CODE,
  parseMenuCsv,
  resolveMenuImageUrl,
  splitOrderByKitchen,
  suggestGuestPrice,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";

const REPO_ROOT = path.resolve(__dirname, "..");

const IN_HOUSE_KITCHEN: KitchenRow = {
  id: "11111111-1111-1111-1111-111111111111",
  property_id: "hotel-excella",
  name: "Excella In-House Kitchen",
  kitchen_type: "in_house",
  whatsapp_phone: "919900112233",
  vendor_tax_percent: 0,
  vendor_tax_included: true,
  default_margin_percent: 0,
  active: true,
};

const THIRD_PARTY_KITCHEN: KitchenRow = {
  id: "22222222-2222-2222-2222-222222222222",
  property_id: "hotel-excella",
  name: "Royal Spice Partner Kitchen",
  kitchen_type: "third_party",
  whatsapp_phone: "919876543210",
  vendor_tax_percent: 5,
  vendor_tax_included: false,
  default_margin_percent: 25,
  active: true,
};

function makeDish(overrides: Partial<MenuItemRow>): MenuItemRow {
  return {
    id: "aaaa1111-1111-1111-1111-111111111111",
    property_id: "hotel-excella",
    kitchen_id: IN_HOUSE_KITCHEN.id,
    sort_order: 1,
    dietary_type: "Veg",
    category: "Main Course",
    name: "Paneer Butter Masala",
    description: "Creamy tomato gravy",
    image_url: "Paneer_Butter_Masala.jpg",
    in_stock: true,
    vendor_price: 200,
    guest_price: 200,
    pricing_status: "approved",
    ...overrides,
  };
}

describe("Multi-Kitchen Food Ordering & Vendor Margin Engine", () => {
  it("computes vendor landed cost for both tax-inclusive and tax-exclusive vendor pricing", () => {
    const excl = computeVendorLandedCost(200, 5, false);
    expect(excl.base).toBe(200);
    expect(excl.tax).toBe(10);
    expect(excl.fullCost).toBe(210);

    const incl = computeVendorLandedCost(210, 5, true);
    expect(incl.fullCost).toBe(210);
    expect(incl.base).toBe(200);
    expect(incl.tax).toBe(10);
  });

  it("suggests crisp guest prices with markup over full vendor landed cost", () => {
    // Vendor price ₹200 + 5% vendor GST = ₹210 full landed cost -> +25% = 262.5 -> rounded up to ₹5 => ₹265
    const s = suggestGuestPrice({
      vendorPrice: 200,
      vendorTaxPercent: 5,
      vendorTaxIncluded: false,
      marginPercent: 25,
      roundTo: 5,
    });
    expect(s.fullVendorCost).toBe(210);
    expect(s.suggestedGuestPrice).toBe(265);
    expect(s.netMarginAmount).toBe(55);
    expect(s.netMarginPercent).toBeGreaterThan(25);
  });

  it("computes tax-exclusive menu subtotal plus SAC 996331 Food GST at checkout", () => {
    const totals = computeGuestFoodTotals(
      [
        { guest_unit_price: 200, quantity: 2 },
        { guest_unit_price: 100, quantity: 1 },
      ],
      DEFAULT_FOOD_GST_RATE,
    );
    expect(totals.subtotal).toBe(500);
    expect(totals.taxRate).toBe(0.05);
    expect(totals.taxes).toBe(25);
    expect(totals.total).toBe(525);
  });

  it("splits one unified guest cart into separate KOTs per kitchen without mixing markups", () => {
    const kitchens = new Map<string, KitchenRow>([
      [IN_HOUSE_KITCHEN.id, IN_HOUSE_KITCHEN],
      [THIRD_PARTY_KITCHEN.id, THIRD_PARTY_KITCHEN],
    ]);
    const itemA = makeDish({
      id: "aaaa1111-1111-1111-1111-111111111111",
      kitchen_id: IN_HOUSE_KITCHEN.id,
      name: "Jeera Rice",
      vendor_price: 150,
      guest_price: 150,
    });
    const itemB = makeDish({
      id: "bbbb2222-2222-2222-2222-222222222222",
      kitchen_id: THIRD_PARTY_KITCHEN.id,
      name: "Hyderabadi Chicken Biryani",
      dietary_type: "Non-Veg",
      vendor_price: 200,
      guest_price: 270,
    });

    const split = splitOrderByKitchen(
      [
        { menuItem: itemA, quantity: 2 },
        { menuItem: itemB, quantity: 1 },
      ],
      kitchens,
      0.05,
    );

    expect(split.kots).toHaveLength(2);
    expect(split.subtotal).toBe(570); // (150*2) + 270
    expect(split.taxes).toBe(29); // round(570 * 0.05) = 29
    expect(split.total).toBe(599);

    const thirdPartyKot = split.kots.find((k) => k.kitchen.id === THIRD_PARTY_KITCHEN.id)!;
    expect(thirdPartyKot.vendor_subtotal).toBe(200);
    expect(thirdPartyKot.vendor_tax).toBe(10);
    expect(thirdPartyKot.vendor_total).toBe(210);
    expect(thirdPartyKot.guest_subtotal).toBe(270);
  });

  it("blocks unapproved pending_review or out-of-stock dishes from ordering", () => {
    const kitchens = new Map([[THIRD_PARTY_KITCHEN.id, THIRD_PARTY_KITCHEN]]);
    const pendingDish = makeDish({
      kitchen_id: THIRD_PARTY_KITCHEN.id,
      pricing_status: "pending_review",
      guest_price: null,
    });
    expect(() => splitOrderByKitchen([{ menuItem: pendingDish, quantity: 1 }], kitchens)).toThrow(/awaiting price approval/i);

    const outOfStockDish = makeDish({
      kitchen_id: THIRD_PARTY_KITCHEN.id,
      in_stock: false,
    });
    expect(() => splitOrderByKitchen([{ menuItem: outOfStockDish, quantity: 1 }], kitchens)).toThrow(/out of stock/i);
  });

  it("formats Third-Party Kitchen WhatsApp KOT stripping all monetary values (clean prep ticket only)", () => {
    const msg = buildKitchenKotMessage({
      hotelName: "Hotel Excella",
      kitchenName: "Royal Spice Partner Kitchen",
      kitchenType: "third_party",
      kotReference: "KOT-101-A",
      orderReference: "FO-HEX-101",
      roomNumber: "204",
      guestName: "Ramesh Kumar",
      notes: "Less spicy",
      items: [{ quantity: 2, item_name: "Chicken Biryani", vendor_line_total: 400 }],
      vendorTotal: 420,
    });
    expect(msg).toContain("Order# : FO-HEX-101");
    expect(msg).toContain("Guest : Ramesh Kumar");
    expect(msg).toContain("Room # : 204");
    expect(msg).toContain("Chicken Biryani x 2");
    expect(msg).toContain("Note: Less spicy");
    expect(msg).not.toContain("₹");
    expect(msg).not.toContain("400");
    expect(msg).not.toContain("420");
    expect(msg).not.toContain("Vendor Total");
    expect(msg).not.toContain("Guest Total");
  });

  it("formats guest WhatsApp order confirmation in simplified format", () => {
    const wa = buildGuestFoodWhatsAppMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-999",
      roomNumber: "105",
      guestName: "Sita",
      phone: "9876543210",
      items: [{ quantity: 1, item_name: "Butter Naan", guest_line_total: 60 }],
      subtotal: 60,
      taxRate: 0.05,
      taxes: 3,
      total: 63,
    });
    expect(wa).toContain("Order #: FO-HEX-999");
    expect(wa).toContain("Guest: Sita");
    expect(wa).toContain("Mobile: 9876543210");
    expect(wa).toContain("Room: 105");
    expect(wa).toContain("• Butter Naan x 1");
    expect(wa).toContain("Total: ₹63");
    expect(wa).not.toContain(`SAC ${FOOD_SAC_CODE}`);
  });

  it("parses and round-trips Excella default CSV menu cleanly", () => {
    const csvPath = path.join(REPO_ROOT, "src/data/excella-menu.csv");
    const raw = readFileSync(csvPath, "utf8");
    const parsed = parseMenuCsv(raw);
    expect(parsed.length).toBeGreaterThan(150);
    expect(parsed[0].name).toBeTruthy();
    expect(parsed[0].vendor_price).toBeGreaterThanOrEqual(0);
    const withImg = parsed.find((p) => Boolean(p.image_url));
    expect(withImg).toBeTruthy();
    expect(resolveMenuImageUrl(withImg!.image_url)).toContain("raw.githubusercontent.com");

    const exported = exportMenuCsv(
      parsed.slice(0, 5).map((r, i) => ({
        id: `00000000-0000-0000-0000-00000000000${i}`,
        property_id: "hotel-excella",
        kitchen_id: IN_HOUSE_KITCHEN.id,
        sort_order: r.sort_order,
        dietary_type: r.dietary_type,
        category: r.category,
        name: r.name,
        description: r.description,
        image_url: r.image_url,
        in_stock: r.in_stock,
        vendor_price: r.vendor_price,
        guest_price: r.guest_price,
        pricing_status: "approved",
      })),
    );
    const reparsed = parseMenuCsv(exported);
    expect(reparsed).toHaveLength(5);
    expect(reparsed[0].name).toBe(parsed[0].name);
  });

  it("builds multi-property Room QR URLs and routes notifications cleanly", () => {
    expect(buildRoomFoodQrUrl("hotel-excella", "204")).toBe("https://foodmenu.hotelexcella.in?room=204");
    expect(buildRoomFoodQrUrl("hotel-the-sunrise-inn", "101")).toContain("?property=hotel-the-sunrise-inn&room=101");

    expect(notificationHref({ entity_type: "food_order", entity_id: "1" } as any)).toBe("/operations/food-orders");
    expect(notificationHref({ entity_type: "food_kot", entity_id: "1" } as any)).toBe("/kitchen");
    expect(startupRevealAllowed("/order-food")).toBe(false);
  });
});

describe("Kitchen Role Security, Isolation & Migration 0044 Invariants", () => {
  it("excludes kitchen role from frontdesk data access while registering it in active roles", () => {
    expect(ACTIVE_ROLES).toContain("kitchen");
    expect(ROLE_LABEL.kitchen).toBe("Kitchen");
    expect(canAccessFrontdeskData(["kitchen"])).toBe(false);
    expect(canAccessFrontdeskData(["fo_staff"])).toBe(true);
  });

  it("wires kitchen UI isolation across root redirect, layout overlays, and sidebar", () => {
    const indexSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/index.tsx"), "utf8");
    const layoutSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated.tsx"), "utf8");
    const sidebarSrc = readFileSync(path.join(REPO_ROOT, "src/components/app-sidebar.tsx"), "utf8");

    expect(indexSrc).toContain('if (isKitchen) return <Navigate to="/kitchen" replace />');
    expect(indexSrc).toContain("function HomePageGate()");
    expect(layoutSrc).toContain('role !== "kitchen"');
    expect(sidebarSrc).toContain("if (isKitchen)");
    expect(sidebarSrc).toContain('to: "/kitchen"');
    expect(sidebarSrc).toContain('to: "/menu"');
  });

  it("satisfies Postgres migration safety, storeroom inventory guard, and RLS invariants in 0044", () => {
    const sql = readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0044_multi_kitchen_food_ordering.sql"),
      "utf8",
    );
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'kitchen'");
    expect(sql).not.toMatch(/'kitchen'::public\.app_role/i);
    expect(sql).toContain("role::text = 'kitchen'");
    expect(sql).toContain("enforce_menu_item_price_gate");
    expect(sql).toContain("inventory_item_id = NULL");
    expect(sql).toContain("can_access_frontdesk_data()");
    expect(sql).toContain("has_kitchen_access(");
  });
});
