import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_HOUSEKEEPING_PATHS,
  SUPER_ADMIN_ONLY_ERROR,
  assertCanManageRoleTarget,
  isHousekeepingAllowedPath,
  isSuperAdminCaller,
} from "@/lib/access-policy";
import { isAuditSuperAdminEmail } from "@/lib/audit-admin-policy";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { DEFAULT_COLLECTION_MODES_BY_ROLE } from "@/lib/payment-mode-policy";

describe("Role Hierarchy & Route Security", () => {
  it("blocks Owner from creating, modifying, or deleting Super Admin (admin) accounts", () => {
    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["owner"],
        callerEmail: "owner@hotelexcella.in",
        targetRoles: ["admin"],
      }),
    ).toThrow(SUPER_ADMIN_ONLY_ERROR);

    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["owner"],
        callerEmail: "owner@hotelexcella.in",
        nextRole: "admin",
      }),
    ).toThrow(SUPER_ADMIN_ONLY_ERROR);

    // Owner CAN manage operational roles (fo_staff, housekeeping, kitchen, owner)
    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["owner"],
        callerEmail: "owner@hotelexcella.in",
        targetRoles: ["fo_staff"],
        nextRole: "housekeeping",
      }),
    ).not.toThrow();

    // Super Admin (admin) CAN manage admin accounts
    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["admin"],
        callerEmail: "super@hotelexcella.in",
        targetRoles: ["admin"],
        nextRole: "admin",
      }),
    ).not.toThrow();
  });

  it("enforces role hierarchy in users-admin.functions.ts and users.roles/access UI", () => {
    const fnSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/users-admin.functions.ts"),
      "utf8",
    );
    expect(fnSrc).toContain("assertCallerCanManageTarget");
    expect(fnSrc).toContain("assertCanManageRoleTarget");

    const rolesSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/users.roles.tsx"),
      "utf8",
    );
    expect(rolesSrc).toContain('!isSuperAdmin && r.key === "admin"');

    const accessSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/users.access.tsx"),
      "utf8",
    );
    expect(accessSrc).toContain('selectedUser?.role === "admin" && !isSuperAdmin');
  });

  it("permits Bookings List access when bookings.view is granted to non-manager roles", () => {
    const bookingsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings.tsx"),
      "utf8",
    );
    expect(bookingsSrc).toContain('has("bookings.view")');
    expect(bookingsSrc).toContain("canAccessBookingsList");
  });

  it("includes Cash and UPI in DEFAULT_COLLECTION_MODES_BY_ROLE for Owner and Admin", () => {
    expect(DEFAULT_COLLECTION_MODES_BY_ROLE.owner).toEqual(["Cash", "UPI"]);
    expect(DEFAULT_COLLECTION_MODES_BY_ROLE.admin).toEqual(["Cash", "UPI"]);
  });

  it("restricts Housekeeping navigation to ALLOWED_HOUSEKEEPING_PATHS", () => {
    expect(ALLOWED_HOUSEKEEPING_PATHS).toEqual(["/housekeeping", "/laundry", "/my-hr"]);
    expect(isHousekeepingAllowedPath("/housekeeping")).toBe(true);
    expect(isHousekeepingAllowedPath("/housekeeping/assignments")).toBe(true);
    expect(isHousekeepingAllowedPath("/laundry")).toBe(true);
    expect(isHousekeepingAllowedPath("/my-hr")).toBe(true);
    expect(isHousekeepingAllowedPath("/finance/pnl")).toBe(false);
    expect(isHousekeepingAllowedPath("/bookings")).toBe(false);
    expect(isHousekeepingAllowedPath("/house-view")).toBe(false);
  });

  it("guards sensitive financial, calendar, and activity routes", () => {
    const guarded = [
      ["src/routes/_authenticated/finance.pnl.tsx", "<AdminOnly>"],
      ["src/routes/_authenticated/reporting.activity.tsx", "<AdminOnly>"],
      ["src/routes/_authenticated/calendar.tsx", "<AdminOnly>"],
      ["src/routes/_authenticated/reporting.analytics.tsx", 'permission="reporting.analytics.view"'],
      ["src/routes/_authenticated/reporting.night-audit.tsx", 'permission="reporting.night_audit.view"'],
    ] as const;
    for (const [relPath, expected] of guarded) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).toContain(expected);
    }

    const authSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated.tsx"),
      "utf8",
    );
    expect(authSrc).toContain("HousekeepingRouteGuard");
  });

  it("fixes sidebar Inventory prefix collision, adds Copilot Audit Log, and removes duplicate Audit Log", () => {
    const sidebarSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/app-sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSrc).toContain('prefix="/operations/inventory"');
    expect(sidebarSrc).toContain('label="Logs History"');
    expect(sidebarSrc).toContain('to: "/reporting/activity"');
    expect(sidebarSrc).toContain('label: "Audit Log"');
    expect(sidebarSrc).toContain('to: "/operations/copilot-log"');
    expect(sidebarSrc).toContain('label: "Copilot Audit Log"');
    expect(sidebarSrc).not.toContain(">Audit Log<");
    expect(sidebarSrc).toContain('label: "Audit Log",           icon: ShieldCheck, adminOnly: true');
    expect(sidebarSrc).toContain('permission: "operations.inventory"');
    expect(sidebarSrc).toContain('permission: "operations.vendors", adminOnly: true');
    expect(sidebarSrc).toContain('permission: "housekeeping.view"');
    expect(sidebarSrc).toContain('permission: "operations.linen_types"');
    expect(sidebarSrc).toContain('permission: "operations.hk_issue_types"');
  });

  it("guards P2 dues, inbox, customer detail, utilities, and legacy quote routes", () => {
    const p2Routes = [
      ["src/routes/_authenticated/dues.tsx", 'permission="dues.view"'],
      ["src/routes/_authenticated/whatsapp-inbox.tsx", 'permission="customers.view"'],
      ["src/routes/_authenticated/customers_.$id.tsx", 'permission="customers.view"'],
      ["src/routes/_authenticated/utilities.payment-links.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/utilities.counter-upi.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/utilities.gst-calculator.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/utilities.quote-estimator.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/generate.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/quote.$id.tsx", 'redirectTo="/house-view"'],
      ["src/routes/_authenticated/quote.$id_.edit.tsx", 'redirectTo="/house-view"'],
    ] as const;

    for (const [relPath, marker] of p2Routes) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(src).toContain("<PermissionGate");
      expect(src).toContain(marker);
    }
  });

  it("recognizes verified admin role as well as super-admin fallback email", () => {
    expect(isSuperAdminCaller({ role: "admin", email: "other@hotelexcella.in" })).toBe(true);
    expect(isSuperAdminCaller({ roles: ["owner", "admin"], email: "other@hotelexcella.in" })).toBe(true);
    expect(isSuperAdminCaller({ role: "owner", email: "other@hotelexcella.in" })).toBe(false);
    expect(isSuperAdminCaller({ role: "owner", email: "shobhan.india@gmail.com" })).toBe(true);

    expect(isAuditSuperAdminEmail("other@hotelexcella.in", "admin")).toBe(true);
    expect(isAuditSuperAdminEmail("other@hotelexcella.in", "owner")).toBe(false);
    expect(isSuperAdminPaymentEmail("other@hotelexcella.in", "admin")).toBe(true);
    expect(isSuperAdminPaymentEmail("other@hotelexcella.in", "owner")).toBe(false);
  });

  it("includes staff reassignment dropdown in Service Desk", () => {
    const sdSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(sdSrc).toContain("reassignMut");
    expect(sdSrc).toContain("staffOptions");
    expect(sdSrc).toContain("Reassigned ticket to");
  });
});
