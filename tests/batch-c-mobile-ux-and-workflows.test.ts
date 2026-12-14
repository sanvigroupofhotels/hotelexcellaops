import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch C — Mobile UX, Housekeeping/Kitchen & Face Kiosk Fixes", () => {
  it("HK-C4 & HK-H4: gates Housekeeping History link on reporting.housekeeping.view and scopes business date by property", () => {
    const src = read("src/routes/_authenticated/housekeeping.tsx");
    expect(src).toContain('has("reporting.housekeeping.view")');
    expect(src).toContain('queryKey: ["business-date", activePropertyId]');
    expect(src).toContain("getBusinessDate(undefined, activePropertyId)");
  });

  it("HK-H8 & RC-M2: exposes /laundry in Housekeeping sidebar and removes duplicate mobile drawer UserMenu", () => {
    const src = read("src/components/app-sidebar.tsx");
    expect(src).toContain('to="/laundry"');
    expect(src).toContain('has("laundry.view") || has("laundry.manage")');
    expect(src).toContain("px-4 py-6 pr-12 flex items-center justify-between gap-2");
    // Should no longer render a duplicate mobile UserMenu inside SidebarContent right under the X close button
    expect(src).not.toContain('<div className="md:hidden">\n          <UserMenu />\n        </div>');
    expect(src).not.toContain('<div className="md:hidden">\r\n          <UserMenu />\r\n        </div>');
  });

  it("HK-H2: hides front-desk CopilotDrawer & WhatsAppPitchDialog from housekeeping role", () => {
    const src = read("src/routes/_authenticated.tsx");
    expect(src).toContain('role !== "kitchen" && role !== "housekeeping"');
  });

  it("RC-H5 / SA-H5 / HK-H6: uses IST date instead of UTC toISOString().slice(0, 10) on Face Kiosk", () => {
    const src = read("src/routes/_authenticated/staff-management.kiosk.tsx");
    expect(src).toContain('timeZone: "Asia/Kolkata"');
    expect(src).toContain("const today = todayIstYmd();");
    expect(src).not.toContain("const today = new Date().toISOString().slice(0, 10);");
  });

  it("KT-H3: unlocks Web Audio chime on touchend for iOS Safari reliability", () => {
    const src = read("src/lib/kds-audio.ts");
    expect(src).toContain('"touchend"');
  });
});
