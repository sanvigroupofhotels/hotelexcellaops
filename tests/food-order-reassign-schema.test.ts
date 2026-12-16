import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("food_orders reassign/detach schema safety", () => {
  it("does not write nonexistent booking_item_id column to food_orders", () => {
    const src = readFileSync(resolve(process.cwd(), "src/lib/food-ordering-api.ts"), "utf8");
    const reassignBlock = src.slice(
      src.indexOf("export async function reassignFoodOrderFolio"),
      src.indexOf("export async function detachFoodOrderFolio"),
    );
    const detachBlock = src.slice(
      src.indexOf("export async function detachFoodOrderFolio"),
      src.indexOf("export async function detachFoodOrderFolio") + 1500,
    );
    expect(reassignBlock).not.toContain("booking_item_id");
    expect(detachBlock).not.toContain("booking_item_id");
  });
});
