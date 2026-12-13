import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeHouseViewDesktopCellW } from "@/routes/_authenticated/house-view";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("House View 7-day desktop fit & Bookings reactive URL search", () => {
  it("fits 7-day House View inside a 974px desktop area at 1280px viewport", () => {
    const roomColW = 54;
    const cellW = computeHouseViewDesktopCellW(7, 974);
    expect(cellW).toBe(131);
    expect(roomColW + 7 * cellW).toBeLessThanOrEqual(974);

    // Pre-measurement fallback also fits inside 974px
    const fallbackW = computeHouseViewDesktopCellW(7, 0);
    expect(roomColW + 7 * fallbackW).toBeLessThanOrEqual(974);

    // Wider desktops expand smoothly without dead space
    expect(computeHouseViewDesktopCellW(7, 1134)).toBe(154);

    // Multi-week ranges keep scrollable cell widths
    expect(computeHouseViewDesktopCellW(10, 974)).toBe(128);
    expect(computeHouseViewDesktopCellW(14, 974)).toBe(112);
    expect(computeHouseViewDesktopCellW(30, 974)).toBe(96);
  });

  it("wires ResizeObserver for 7-day desktop grid and keeps mobile touch cell width", () => {
    const hvSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(hvSrc).toContain("ResizeObserver");
    expect(hvSrc).toContain("ref={setGridEl}");
    expect(hvSrc).toContain('!isMobile && dayCount === 7 ? "w-full min-w-0 table-fixed" : "min-w-fit"');
    expect(hvSrc).toContain("const CELL_W_MOB = 128;");
  });

  it("reacts to subsequent URL ?q= search changes and syncs debounced input back to URL on Bookings page", () => {
    const bookingsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/bookings.tsx"), "utf8");
    expect(bookingsSrc).toContain("validateSearch:");
    expect(bookingsSrc).toContain("const { q: urlQ } = Route.useSearch();");
    expect(bookingsSrc).toContain("setQ(urlQ ?? \"\");");
    expect(bookingsSrc).toContain("[urlQ]");
    expect(bookingsSrc).toContain("replace: true");
    expect(bookingsSrc).toContain("300");
    expect(bookingsSrc).toContain("onSubmit=");
  });
});
