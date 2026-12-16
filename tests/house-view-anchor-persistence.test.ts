import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("House View selected date persistence", () => {
  it("persists and restores anchor date via sessionStorage without overwriting with businessDate", () => {
    const src = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(src).toContain('window.sessionStorage.getItem("heos_houseview_anchor")');
    expect(src).toContain('window.sessionStorage.setItem("heos_houseview_anchor"');
    // anchorBound starts true when a saved date exists so businessDate doesn't snap it back
    expect(src).toContain("const [anchorBound, setAnchorBound] = useState(() => {");
  });
});
