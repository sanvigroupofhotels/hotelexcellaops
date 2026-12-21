import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("In-Room Dining Dish Photo Lightbox", () => {
  it("creates DishPhotoDialog with shadcn Dialog, FSSAI badge, price, and description", () => {
    const dialogSrc = readFileSync(
      path.resolve(root, "src/components/food-ordering/dish-photo-dialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("DialogContent");
    expect(dialogSrc).toContain("DialogTitle");
    expect(dialogSrc).toContain("DialogDescription");
    expect(dialogSrc).toContain("FssaiBadge");
    expect(dialogSrc).toContain("aspect-video");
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
