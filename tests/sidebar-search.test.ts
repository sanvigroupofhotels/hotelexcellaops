import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { filterSidebarSearchItems, type SearchableSidebarItem } from "@/lib/sidebar-search";

const SAMPLE_ITEMS: SearchableSidebarItem[] = [
  { to: "/", label: "Dashboard", icon: null },
  { to: "/house-view", label: "House View", icon: null },
  { to: "/bookings", label: "Bookings", icon: null },
  { to: "/utilities/counter-upi", label: "Counter UPI QR", group: "Utilities", icon: null },
  { to: "/reporting/activity", label: "Audit Log", group: "Logs History", icon: null },
  { to: "/operations/copilot-log", label: "Copilot Audit Log", group: "Logs History", icon: null },
  { to: "/my-hr", label: "My HR", icon: null },
];

describe("Sidebar Search", () => {
  it("matches menu labels, parent group labels, and feature keywords", () => {
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "house").map((i) => i.to)).toContain("/house-view");
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "qr").map((i) => i.to)).toContain("/utilities/counter-upi");
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "invoice").map((i) => i.to)).toContain("/bookings");
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "payslip").map((i) => i.to)).toContain("/my-hr");
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "logs history").map((i) => i.to)).toEqual([
      "/reporting/activity",
      "/operations/copilot-log",
    ]);
  });

  it("ranks exact prefix label matches ahead of keyword-only matches", () => {
    const res = filterSidebarSearchItems(SAMPLE_ITEMS, "audit");
    expect(res[0].to).toBe("/reporting/activity");
    expect(res[1].to).toBe("/operations/copilot-log");
  });

  it("returns empty array when query is blank or unmatched", () => {
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "   ")).toEqual([]);
    expect(filterSidebarSearchItems(SAMPLE_ITEMS, "nonexistent-xyz")).toEqual([]);
  });

  it("renders search input under PropertySwitcher and above NavItems in app-sidebar.tsx", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/app-sidebar.tsx"),
      "utf8",
    );
    const propIdx = src.indexOf("<PropertySwitcher />");
    const searchIdx = src.indexOf('aria-label="Search sidebar"');
    const navIdx = src.indexOf("<NavItems");
    expect(propIdx).toBeGreaterThan(-1);
    expect(searchIdx).toBeGreaterThan(propIdx);
    expect(navIdx).toBeGreaterThan(searchIdx);
  });
});
