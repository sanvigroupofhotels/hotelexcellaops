import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("MOD-04 responsive overflow guards", () => {
  it("wraps Service Desk action toolbar on tablet/mobile viewports", () => {
    const src = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(src).toContain('<div className="flex flex-wrap items-center gap-2">');
  });

  it("wraps Complaints filter/action bar on md tablet viewports", () => {
    const src = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/complaints.tsx"),
      "utf8",
    );
    expect(src).toContain("flex-col md:flex-row md:flex-wrap gap-2");
    expect(src).toContain("min-w-[200px]");
  });
});
