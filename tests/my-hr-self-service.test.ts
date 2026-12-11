import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canAccessHomepageFaceKiosk,
  formatWeekOffDays,
  NEW_STAFF_LEAVE_QUOTA_DEFAULTS,
  parseMyHrBankProfilePatch,
} from "@/lib/my-hr-helpers";

const repoRoot = path.resolve(__dirname, "..");

describe("Zero-Leave Defaults & My HR Leave Card Cleanup", () => {
  it("defaults annual CL, SL, and EL quotas to 0 for new staff", () => {
    expect(NEW_STAFF_LEAVE_QUOTA_DEFAULTS).toEqual({
      leave_quota_cl: 0,
      leave_quota_sl: 0,
      leave_quota_el: 0,
    });

    const masterSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff-management.master.tsx"),
      "utf8",
    );
    expect(masterSrc).toContain("NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_cl");
    expect(masterSrc).toContain("NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_sl");
    expect(masterSrc).toContain("NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_el");
    expect(masterSrc).not.toContain("leave_quota_cl ?? 6");
    expect(masterSrc).not.toContain("leave_quota_el ?? 12");
  });

  it("removes misleading leave balance cards from /my-hr while retaining tabs and leave requests", () => {
    const myHrSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/my-hr.tsx"),
      "utf8",
    );
    expect(myHrSrc).not.toContain("Casual Leave Left");
    expect(myHrSrc).not.toContain("Sick Leave Left");
    expect(myHrSrc).not.toContain("Earned Leave Left");
    expect(myHrSrc).toContain("My Profile & KYC");
    expect(myHrSrc).toContain("My Salary Slips");
    expect(myHrSrc).toContain("Attendance & Leaves");
    expect(myHrSrc).toContain("Apply for Leave");
    expect(myHrSrc).toContain("Save Bank Details");
  });
});

describe("My HR Bank Profile Update Security", () => {
  it("accepts and normalizes allowed bank & UPI fields", () => {
    expect(
      parseMyHrBankProfilePatch({
        bank_account_no: " 123456789012 ",
        bank_ifsc: " sbin0001234 ",
        upi_id: " emp@okicici ",
      }),
    ).toEqual({
      bank_account_number: "123456789012",
      ifsc_code: "SBIN0001234",
      upi_id: "emp@okicici",
    });

    expect(
      parseMyHrBankProfilePatch({
        bank_account_number: "9988776655",
        ifsc_code: "hdfc0000123",
        upi_id: "",
      }),
    ).toEqual({
      bank_account_number: "9988776655",
      ifsc_code: "HDFC0000123",
      upi_id: null,
    });
  });

  it("rejects unauthorized profile fields (salary, role, property, geofence, leave quota)", () => {
    for (const forbidden of [
      { monthly_salary: 50000 },
      { basic_salary: 30000 },
      { designation: "General Manager" },
      { property_id: "hotel-the-sunrise-inn" },
      { geofence_required: false },
      { auth_user_id: "00000000-0000-0000-0000-000000000000" },
      { leave_quota_cl: 20 },
    ]) {
      expect(() =>
        parseMyHrBankProfilePatch({ bank_account_no: "1234", ...forbidden }),
      ).toThrow(/Unauthorized profile field/);
    }
  });

  it("verifies updateMyHrProfileFn enforces auth_user_id matching in server functions", () => {
    const fnSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/my-hr.functions.ts"),
      "utf8",
    );
    expect(fnSrc).toContain("export const updateMyHrProfileFn");
    expect(fnSrc).toContain('.eq("auth_user_id", context.userId)');
    expect(fnSrc).toContain("parseMyHrBankProfilePatch");
  });

  it("formats week-off day indices cleanly", () => {
    expect(formatWeekOffDays([0])).toBe("Sun");
    expect(formatWeekOffDays([0, 3])).toBe("Sun, Wed");
    expect(formatWeekOffDays([])).toBe("None");
  });
});

describe("Universal Kiosk Access & Homepage Shortcut Visibility", () => {
  it("allows Owner, Admin, Front Desk, Housekeeping, and In-House Kitchen; blocks third-party kitchen", () => {
    expect(canAccessHomepageFaceKiosk({ role: "owner" })).toBe(true);
    expect(canAccessHomepageFaceKiosk({ role: "admin" })).toBe(true);
    expect(canAccessHomepageFaceKiosk({ role: "fo_staff" })).toBe(true);
    expect(canAccessHomepageFaceKiosk({ role: "housekeeping" })).toBe(true);
    expect(
      canAccessHomepageFaceKiosk({ role: "kitchen", isKitchen: true, activeKitchenType: "in_house" }),
    ).toBe(true);
    expect(
      canAccessHomepageFaceKiosk({ role: "kitchen", isKitchen: true, activeKitchenType: null }),
    ).toBe(true);
    expect(
      canAccessHomepageFaceKiosk({ role: "kitchen", isKitchen: true, activeKitchenType: "third_party" }),
    ).toBe(false);
    expect(canAccessHomepageFaceKiosk({ role: null })).toBe(false);
  });

  it("wires FloatingFaceKioskButton on dashboards and universal permissions on /staff-management/kiosk", () => {
    const homeSrc = fs.readFileSync(path.join(repoRoot, "src/routes/_authenticated/index.tsx"), "utf8");
    const hkSrc = fs.readFileSync(path.join(repoRoot, "src/routes/_authenticated/housekeeping.tsx"), "utf8");
    const kitchenSrc = fs.readFileSync(path.join(repoRoot, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    const kioskSrc = fs.readFileSync(path.join(repoRoot, "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    const btnSrc = fs.readFileSync(path.join(repoRoot, "src/components/floating-face-kiosk-button.tsx"), "utf8");

    expect(homeSrc).toContain("FloatingFaceKioskButton");
    expect(hkSrc).toContain("FloatingFaceKioskButton");
    expect(kitchenSrc).toContain("FloatingFaceKioskButton");
    expect(btnSrc).toContain('navigate({ to: "/staff-management/kiosk" })');
    expect(btnSrc).toContain("fixed bottom-6 right-6 z-40");
    expect(kioskSrc).toContain('anyOf={["staff.kiosk", "staff.self_service"]}');
    expect(kioskSrc).toContain("useCanAccessFaceKiosk");
  });

  it("registers migration 0064 at idx 64 in _journal.json", () => {
    const sqlPath = path.join(repoRoot, "drizzle/migrations/0064_my_hr_self_service_and_universal_kiosk.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("leave_quota_cl SET DEFAULT 0");
    expect(sql).toContain("('housekeeping', 'staff.kiosk')");
    expect(sql).toContain("('kitchen',      'staff.kiosk')");

    const journal = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    expect(journal.entries.find((e: { idx: number }) => e.idx === 64)?.tag).toBe(
      "0064_my_hr_self_service_and_universal_kiosk",
    );
  });
});
