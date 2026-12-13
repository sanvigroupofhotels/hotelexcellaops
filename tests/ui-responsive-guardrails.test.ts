import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "..");

function read(rel: string) {
  return fs.readFileSync(path.join(repoRoot, rel), "utf8");
}

describe("UI Polish & Responsive Layout Guardrails", () => {
  it("keeps base DialogContent vertically bounded and inset on small viewports", () => {
    const src = read("src/components/ui/dialog.tsx");
    expect(src).toContain("w-[calc(100vw-1.5rem)]");
    expect(src).toContain("max-h-[90dvh]");
    expect(src).toContain("overflow-y-auto");
  });

  it("renders non-sticky in-flow mobile heading in Topbar with hideOnMobile opt-out", () => {
    const topbar = read("src/components/topbar.tsx");
    expect(topbar).toContain("hideOnMobile");
    expect(topbar).toContain("md:hidden px-4 pt-3 pb-2");
    expect(topbar).not.toMatch(/md:hidden[^"]*sticky/);

    expect(read("src/routes/_authenticated/house-view.tsx")).toContain("<Topbar title=\"House View\" hideOnMobile");
    expect(read("src/routes/_authenticated/bookings_.$id.tsx")).toContain("<Topbar title=\"Booking\" hideOnMobile");
    expect(read("src/routes/_authenticated/utilities.payment-links.tsx")).toContain("title=\"Payment Links\" hideOnMobile");
  });

  it("provides pb-28 bottom clearance for floating bottom-right triggers", () => {
    for (const file of [
      "src/routes/_authenticated/index.tsx",
      "src/routes/_authenticated/housekeeping.tsx",
      "src/routes/_authenticated/kitchen.tsx",
      "src/routes/_authenticated/house-view.tsx",
    ]) {
      expect(read(file)).toContain("pb-28");
    }
  });

  it("enforces responsive mobile grids and horizontal scroll table wrappers", () => {
    expect(read("src/routes/_authenticated/bookings.tsx")).toContain("grid-cols-1 sm:grid-cols-3");
    expect(read("src/routes/_authenticated/laundry.tsx")).toContain("w-16 sm:w-20");
    expect(read("src/components/line-items-editor.tsx")).toContain("grid-cols-2 sm:grid-cols-4");
    expect(read("src/components/in-house-charges-section.tsx")).toContain("grid-cols-1 sm:grid-cols-3");
    expect(read("src/routes/_authenticated/reporting.housekeeping.tsx")).toContain("luxe-card rounded-xl overflow-x-auto");
    expect(read("src/routes/_authenticated/users.access.tsx")).toContain("overflow-auto");
    expect(read("src/routes/_authenticated/dues.tsx")).toContain("overflow-x-auto");
    expect(read("src/components/night-audit-stepper.tsx")).toContain("overflow-x-auto");
    expect(read("src/routes/portal.$token.tsx")).toContain("flex-wrap sm:flex-nowrap");
  });

  it("enforces minimum 32-36px mobile touch targets on Legend, Bookings actions, and Copilot controls", () => {
    expect(read("src/routes/_authenticated/house-view.tsx")).toContain("md:hidden h-8 px-2 gap-1 text-xs");
    const bookingsSrc = read("src/routes/_authenticated/bookings.tsx");
    expect(bookingsSrc).toContain("h-9 w-9 inline-flex items-center justify-center rounded-md p-2");
    const copilotSrc = read("src/components/copilot/copilot-drawer.tsx");
    expect(copilotSrc).toContain("h-9 w-9 p-2");
    expect(copilotSrc).toContain("h-9 text-xs px-2.5");
  });

  it("keeps Finance routes responsive across phone, tablet, and desktop viewports", () => {
    const shell = read("src/routes/_authenticated/finance.tsx");
    expect(shell).toContain("shortLabel");
    expect(shell).toContain("flex-1 sm:flex-initial");
    expect(shell).toContain("min-h-9");

    for (const file of [
      "src/routes/_authenticated/finance.tax-summary.tsx",
      "src/routes/_authenticated/finance.expenses.tsx",
      "src/routes/_authenticated/finance.pnl.tsx",
    ]) {
      const src = read(file);
      expect(src).toContain("pb-28");
      expect(src).toContain("md:hidden");
      expect(src).toContain("hidden md:block overflow-x-auto");
    }

    expect(read("src/routes/_authenticated/finance.expenses.tsx")).toContain("h-9 w-9 inline-flex items-center justify-center rounded-md border border-border");
    expect(read("src/routes/_authenticated/finance.tax-summary.tsx")).toContain("grid grid-cols-2 sm:inline-flex w-full sm:w-auto");
    expect(read("src/routes/_authenticated/finance.pnl.tsx")).toContain("grid grid-cols-2 sm:inline-flex rounded-md border border-border");
  });
});
