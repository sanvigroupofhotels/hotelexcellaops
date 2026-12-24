import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("House View prior-day default anchor", () => {
  const src = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"), "utf8");

  it("does not persist or restore anchor date via sessionStorage", () => {
    expect(src).not.toContain("heos_houseview_anchor");
  });

  it("initializes fallback anchor to today - 1 day", () => {
    expect(src).toMatch(
      /const \[anchor, setAnchor\] = useState\(\(\) => \{\s*const t = new Date\(\);\s*t\.setHours\(0, 0, 0, 0\);\s*t\.setDate\(t\.getDate\(\) - 1\);\s*return t;\s*\}\);/,
    );
  });

  it("snaps anchor to businessDate - 1 day when businessDate loads or changes", () => {
    expect(src).toContain("if (businessDate && boundBusinessDate !== businessDate)");
    expect(src).toContain("setBoundBusinessDate(businessDate)");
    expect(src).toContain('const d = new Date(businessDate + "T00:00:00");');
    expect(src).toContain("d.setDate(d.getDate() - 1); setAnchor(d);");
  });

  it("sets anchor to (businessDate ?? today) - 1 day when clicking Today", () => {
    expect(src).toContain(
      'const goToday = () => { const d = businessDate ? new Date(businessDate + "T00:00:00") : new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - 1); setAnchor(d); };',
    );
  });

  it("binds the date picker to the grid start date with local midnight parsing", () => {
    expect(src).toContain("value={dateKey(anchor)}");
    expect(src).toContain('const d = new Date(e.target.value + "T00:00:00");');
  });
});
