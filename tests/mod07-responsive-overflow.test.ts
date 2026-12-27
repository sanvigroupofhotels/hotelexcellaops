import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("MOD-07 responsive overflow guards", () => {
  it("stacks/wraps Rates toolbar below lg so md tablet viewports with sidebar do not overflow", () => {
    const src = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/rates.tsx"),
      "utf8",
    );
    expect(src).toContain("flex-col lg:flex-row lg:items-center lg:justify-between");
    expect(src).toContain("grid-cols-2 lg:flex lg:flex-wrap lg:items-center");
  });

  it("constrains Customer Profile grid column and wraps long guest names on mobile", () => {
    const src = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/customers_.$id.tsx"),
      "utf8",
    );
    expect(src).toContain('<div className="space-y-6 min-w-0">');
    expect(src).toContain("break-all sm:break-words min-w-0");
  });
});
