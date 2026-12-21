import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  classifyMenuItemDiet,
  matchesDietFilter,
  parseMenuCsv,
} from "@/lib/food-ordering-core";

describe("menu dietary classification & Veg/Non-Veg/All filtering", () => {
  it("shows Breads, Beverages, Plain Curd, and Green Salad under All and Veg, without leaking into Non-Veg", () => {
    const universalDishes = [
      ["General", "Butter Naan"],
      ["General", "Garlic Naan"],
      ["General", "Pulka"],
      ["General", "Special Coffee"],
      ["General", "Special Tea"],
      ["General", "Water Bottle"],
      ["General", "Nimboo Pani"],
      ["General", "Plain Curd"],
      ["General", "Green Salad"],
    ] as const;

    for (const [diet, name] of universalDishes) {
      expect(classifyMenuItemDiet(diet, name)).toBe("universal");
      expect(matchesDietFilter("all", diet, name)).toBe(true);
      expect(matchesDietFilter("veg", diet, name)).toBe(true);
      expect(matchesDietFilter("non_veg", diet, name)).toBe(false);
    }
  });

  it("classifies eggs and omelette as non_veg even if stored as General in legacy DB rows", () => {
    expect(classifyMenuItemDiet("General", "Boiled Eggs (2 Pcs)")).toBe("non_veg");
    expect(classifyMenuItemDiet("General", "Omelette")).toBe("non_veg");

    expect(matchesDietFilter("all", "General", "Boiled Eggs (2 Pcs)")).toBe(true);
    expect(matchesDietFilter("non_veg", "General", "Boiled Eggs (2 Pcs)")).toBe(true);
    expect(matchesDietFilter("veg", "General", "Boiled Eggs (2 Pcs)")).toBe(false);

    expect(matchesDietFilter("all", "General", "Omelette")).toBe(true);
    expect(matchesDietFilter("non_veg", "General", "Omelette")).toBe(true);
    expect(matchesDietFilter("veg", "General", "Omelette")).toBe(false);
  });

  it("strictly separates explicit Veg and NonVeg dishes", () => {
    expect(matchesDietFilter("veg", "Veg", "Paneer Butter Masala")).toBe(true);
    expect(matchesDietFilter("non_veg", "Veg", "Paneer Butter Masala")).toBe(false);

    expect(matchesDietFilter("veg", "NonVeg", "Chi. Dum Biryani")).toBe(false);
    expect(matchesDietFilter("non_veg", "NonVeg", "Chi. Dum Biryani")).toBe(true);
  });

  it("ensures every item in excella-menu.csv is cleanly categorized", () => {
    const csvPath = path.resolve(process.cwd(), "src/data/excella-menu.csv");
    const raw = fs.readFileSync(csvPath, "utf-8");
    const parsed = parseMenuCsv(raw);
    expect(parsed.length).toBe(165);

    const breads = parsed.filter((r) => r.category === "Breads");
    expect(breads.length).toBe(10);
    for (const b of breads) {
      expect(matchesDietFilter("all", b.dietary_type, b.name)).toBe(true);
      expect(matchesDietFilter("veg", b.dietary_type, b.name)).toBe(true);
      expect(matchesDietFilter("non_veg", b.dietary_type, b.name)).toBe(false);
    }

    const eggs = parsed.filter((r) => /egg|omelette/i.test(r.name));
    expect(eggs.length).toBeGreaterThanOrEqual(4);
    for (const e of eggs) {
      expect(matchesDietFilter("veg", e.dietary_type, e.name)).toBe(false);
      expect(matchesDietFilter("non_veg", e.dietary_type, e.name)).toBe(true);
    }

    // No General row in the CSV should have an egg/meat keyword left over
    const misclassified = parsed.filter(
      (r) => r.dietary_type === "General" && classifyMenuItemDiet(r.dietary_type, r.name) === "non_veg",
    );
    expect(misclassified).toEqual([]);
  });
});
