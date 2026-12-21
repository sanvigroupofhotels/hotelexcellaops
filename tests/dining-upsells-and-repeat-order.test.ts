import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  resolveRepeatOrderItems,
  suggestCartPairings,
  type UpsellMenuItemLike,
} from "@/lib/food-ordering-dining";

const menu: UpsellMenuItemLike[] = [
  { id: "biryani-1", name: "Veg Dum Biryani", category: "Biryanis", dietary_type: "Veg", in_stock: true, guest_price: 260 },
  { id: "curry-1", name: "Paneer Butter Masala", category: "Curries", dietary_type: "Veg", in_stock: true, guest_price: 240 },
  { id: "bread-1", name: "Butter Naan", category: "Breads", dietary_type: "General", in_stock: true, guest_price: 55 },
  { id: "side-1", name: "Plain Curd", category: "Sides", dietary_type: "General", in_stock: true, guest_price: 60 },
  { id: "drink-1", name: "Fresh Lime Soda", category: "Cold Beverages", dietary_type: "General", in_stock: true, guest_price: 80 },
  { id: "starter-nv", name: "Chicken 65", category: "Starters", dietary_type: "NonVeg", in_stock: true, guest_price: 280 },
  { id: "side-oos", name: "Out Of Stock Raita", category: "Sides", dietary_type: "Veg", in_stock: false, guest_price: 70 },
];

describe("Dining Upsells & Repeat Last Order", () => {
  it("suggests Sides/Cold Beverages for Biryani and excludes out-of-stock & non-veg for Veg carts", () => {
    const pairings = suggestCartPairings([menu[0]], menu, 3);
    const ids = pairings.map((p) => p.id);
    expect(ids).toContain("side-1");
    expect(ids).toContain("drink-1");
    expect(ids).not.toContain("biryani-1");
    expect(ids).not.toContain("side-oos");
    expect(ids).not.toContain("starter-nv");
  });

  it("suggests Breads first when a Curry is in the cart", () => {
    const pairings = suggestCartPairings([menu[1]], menu, 3);
    expect(pairings[0]?.id).toBe("bread-1");
  });

  it("allows NonVeg pairings when cart already contains a NonVeg dish", () => {
    const pairings = suggestCartPairings([menu[5]], menu, 4);
    expect(pairings.length).toBeGreaterThan(0);
    expect(pairings.some((p) => p.id === "drink-1")).toBe(true);
  });

  it("resolveRepeatOrderItems restores in-stock items with notes and skips out-of-stock items", () => {
    const res = resolveRepeatOrderItems(
      {
        orderReference: "FO-1001",
        savedAt: "2026-12-21T18:00:00Z",
        items: [
          { id: "biryani-1", name: "Veg Dum Biryani", qty: 2, notes: "Spice: Medium" },
          { id: "side-oos", name: "Out Of Stock Raita", qty: 1 },
        ],
      },
      menu,
    );
    expect(res.matched).toHaveLength(1);
    expect(res.matched[0]).toEqual({ item: menu[0], qty: 2, notes: "Spice: Medium" });
    expect(res.skippedCount).toBe(1);
  });

  it("wires Frequently Paired With in DiningCheckoutSheet and Repeat Last Order in order-food.tsx", () => {
    const sheetSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/food-ordering/dining-checkout-sheet.tsx"),
      "utf8",
    );
    expect(sheetSrc).toContain("Frequently Paired With");
    expect(sheetSrc).toContain("onAddUpsell");

    const pageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/order-food.tsx"),
      "utf8",
    );
    expect(pageSrc).toContain("Repeat Last Order");
    expect(pageSrc).toContain("handleRepeatLastOrder");
  });
});
