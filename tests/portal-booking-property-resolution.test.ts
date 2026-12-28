import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Guest Portal booking property resolution", () => {
  it("loads property_id for both legacy-token and booking-reference resolver paths", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    const start = source.indexOf("export async function resolvePortalRef");
    const end = source.indexOf("// Legacy alias", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const resolver = source.slice(start, end);
    const bookingProjections = resolver.match(/\.from\("bookings"\)[\s\S]*?\.select\("([^"]+)"\)/g) ?? [];
    expect(bookingProjections).toHaveLength(2);
    for (const projection of bookingProjections) {
      expect(projection).toContain("property_id");
    }
  });
});
