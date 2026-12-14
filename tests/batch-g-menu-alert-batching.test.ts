import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch G — Menu Photo Import Alert Batching (KT-H5)", () => {
  it("supports suppressPriceAlert on upsertMenuItem", () => {
    const api = read("src/lib/food-ordering-api.ts");
    expect(api).toContain("suppressPriceAlert?: boolean");
    expect(api).toContain('if (saved.pricing_status === "pending_review" && !input.suppressPriceAlert)');
  });

  it("MenuPhotoReviewModal batches price-review alerts into one summary notification", () => {
    const menu = read("src/routes/_authenticated/menu.tsx");
    expect(menu).toContain("upsertMenuItem({ ...payload, suppressPriceAlert: true })");
    expect(menu).toContain("emitMenuPriceChangedAlert({");
    expect(menu).toContain("+${pendingSaved.length - 1} more");
  });
});
