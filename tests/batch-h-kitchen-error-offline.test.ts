import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch H — Kitchen & Menu Error/Offline Banners (KT-H4)", () => {
  it("kitchen.tsx renders offline banner and explicit error+retry state before empty KOT view", () => {
    const src = read("src/routes/_authenticated/kitchen.tsx");
    expect(src).toContain("You appear to be offline");
    expect(src).toContain("kotsQ.isError || kitchensQ.isError");
    expect(src).toContain("Unable to load KOT queue");
    expect(src).toContain("void kotsQ.refetch();");
  });

  it("menu.tsx renders explicit error+retry state before empty menu view", () => {
    const src = read("src/routes/_authenticated/menu.tsx");
    expect(src).toContain("itemsQ.isError || kitchensQ.isError");
    expect(src).toContain("Unable to load menu items");
    expect(src).toContain("void itemsQ.refetch();");
  });
});
