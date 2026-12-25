import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const repoRoot = path.resolve(__dirname, "..");

describe("Tablet (768x1024) responsive toolbar safeguards", () => {
  it("house-view desktop/tablet control bar wraps cleanly and keeps a minimum search width", () => {
    const src = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    const idx = src.indexOf("data-house-desktop-controls");
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 900);
    expect(block).toContain("flex flex-wrap items-center gap-2");
    expect(block).toContain("min-w-[180px]");
  });

  it("dues filter bar prevents chip collapse and search overlap at 768px", () => {
    const src = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/dues.tsx"),
      "utf8",
    );
    const idx = src.indexOf("data-dues-filter-toolbar");
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 900);
    expect(block).toContain("w-full lg:w-auto lg:flex-1 min-w-[260px]");
    expect(block).toContain("shrink-0 whitespace-nowrap");
    expect(block).toContain("w-full lg:w-auto justify-end lg:ml-auto");
  });
});
