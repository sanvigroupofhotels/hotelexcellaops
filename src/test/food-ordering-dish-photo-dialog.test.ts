import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { matchesDietFilter } from "@/lib/food-ordering-core";

const root = process.cwd();

describe("In-Room Dining Dish Photo Lightbox & Smoke Test Polish", () => {
  it("creates DishPhotoDialog with shadcn Dialog, FSSAI badge, price, description, and Add to Order CTA", () => {
    const dialogSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dish-photo-dialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("DialogContent");
    expect(dialogSrc).toContain("DialogTitle");
    expect(dialogSrc).toContain("DialogDescription");
    expect(dialogSrc).toContain("FssaiBadge");
    expect(dialogSrc).toContain("aspect-video");
    expect(dialogSrc).toContain("Add to Order");
  });

  it("uses overflow-x-clip on order-food page and excludes universal items from non_veg filter", () => {
    const pageSrc = readFileSync(path.resolve(root, "src/routes/order-food.tsx"), "utf8");
    expect(pageSrc).toContain("overflow-x-clip");
    expect(pageSrc).not.toContain("overflow-x-hidden");
    expect(matchesDietFilter("non_veg", "universal", "Tandoori Roti")).toBe(false);
    expect(matchesDietFilter("veg", "universal", "Tandoori Roti")).toBe(true);
    expect(matchesDietFilter("non_veg", "non_veg", "Chicken Biryani")).toBe(true);
  });

  it("uses Add to Order copy on DishCustomizationSheet when initialQty is 0", () => {
    const customSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dish-customization-sheet.tsx"),
      "utf8",
    );
    expect(customSrc).toContain('initialQty > 0 ? "Update Dish in Cart" : "Add to Order"');
  });

  it("guards against empty categories, dismisses toasts on checkout open, and renders spice badges", () => {
    const pageSrc = readFileSync(path.resolve(root, "src/routes/order-food.tsx"), "utf8");
    expect(pageSrc).toContain('cat && cat.trim() !== "" && (map.get(cat)?.length ?? 0) > 0');

    const checkoutSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dining-checkout-sheet.tsx"),
      "utf8",
    );
    expect(checkoutSrc).toContain("toast.dismiss()");

    const cardSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dining-dish-card.tsx"),
      "utf8",
    );
    expect(cardSrc).toContain("isSpicyDish");
    expect(cardSrc).toContain("🌶️ Spicy");
  });

  it("wires clickable dish image thumbnail in DiningDishCard independently of + ADD controls", () => {
    const cardSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dining-dish-card.tsx"),
      "utf8",
    );
    expect(cardSrc).toContain("DishPhotoDialog");
    expect(cardSrc).toContain("setPhotoOpen(true)");
    expect(cardSrc).toContain('role="button"');
    expect(cardSrc).toContain("group-hover:scale-105");
  });
});
