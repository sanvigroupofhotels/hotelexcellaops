import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  assertCanManageRoleTarget,
  isSuperAdminCaller,
  SUPER_ADMIN_ONLY_ERROR,
} from "../src/lib/access-policy";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

describe("3-Role QA Security & Multi-Property Safeguards", () => {
  it("1. blocks Owner from managing Super Admin or escalating a user to admin, and hardens users.management.tsx UI", () => {
    expect(isSuperAdminCaller(["owner"], "dileep@hotelexcella.in")).toBe(false);
    expect(isSuperAdminCaller(["owner"], "shobhan.india@gmail.com")).toBe(true);
    expect(isSuperAdminCaller(["admin"], "someone@hotelexcella.in")).toBe(true);

    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["owner"],
        callerEmail: "dileep@hotelexcella.in",
        targetRoles: ["admin"],
      }),
    ).toThrow(SUPER_ADMIN_ONLY_ERROR);

    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["owner"],
        callerEmail: "dileep@hotelexcella.in",
        targetRoles: ["fo_staff"],
        nextRole: "admin",
      }),
    ).toThrow(SUPER_ADMIN_ONLY_ERROR);

    expect(() =>
      assertCanManageRoleTarget({
        callerRoles: ["admin"],
        callerEmail: "shobhan.india@gmail.com",
        targetRoles: ["admin"],
        nextRole: "admin",
      }),
    ).not.toThrow();

    const usersMgmtSrc = readRepoFile("src/routes/_authenticated/users.management.tsx");
    expect(usersMgmtSrc).toContain("Super Admin (Protected)");
    expect(usersMgmtSrc).toContain("canManageAdmins");
    expect(usersMgmtSrc).toContain('ACTIVE_ROLES.filter((r) => r !== "admin"');
    expect(usersMgmtSrc).toContain("disabled={isSelf || savingActive || protectedAdmin}");
    expect(usersMgmtSrc).toContain("disabled={isSelf || protectedAdmin}");
  });

  it("2. Owner Dashboard outstanding dues query only filters property_id when propertyId is truthy", () => {
    const src = readRepoFile("src/lib/owner-dashboard.functions.ts");
    const duesSectionIdx = src.indexOf("Outstanding dues (current snapshot");
    expect(duesSectionIdx).toBeGreaterThan(-1);
    const duesSlice = src.slice(duesSectionIdx, duesSectionIdx + 450);

    expect(duesSlice).toContain("let openBookingsQ = supabase");
    expect(duesSlice).toContain("if (propertyId)");
    expect(duesSlice).toContain('openBookingsQ = openBookingsQ.eq("property_id", propertyId)');
    expect(duesSlice).not.toMatch(/\.from\("bookings" as any\)\s*\.select\("amount,advance_paid,status"\)\s*\.eq\("property_id", propertyId\)/);
  });

  it("3. /operations/service-desk queries housekeeping_room_assignments instead of hk_room_assignments", () => {
    const src = readRepoFile("src/routes/_authenticated/operations.service-desk.tsx");
    expect(src).toContain('from("housekeeping_room_assignments"');
    expect(src).not.toContain("hk_room_assignments");
  });

  it("4. /bookings/new blocks zero-total / 100% discount for non-Super-Admin users", () => {
    const src = readRepoFile("src/routes/_authenticated/bookings_.new.tsx");
    expect(src).toContain("isZeroRestricted");
    expect(src).toContain("Only Super Admin is authorized to create a ₹0 booking or grant 100% discount.");
    expect(src).toContain("|| isZeroRestricted}");
  });

  it("5. Bulk Check-In disables check-in actions for future arrival dates while keeping Save Assignments Only enabled", () => {
    const src = readRepoFile("src/components/bulk-check-in-dialog.tsx");
    expect(src).toContain("toLocalYMD() < booking.check_in");
    expect(src).toContain('disabled={saving !== "idle" || selectedPendingCount === 0 || Boolean(booking?.check_in && toLocalYMD() < booking.check_in)}');
    expect(src).toContain("Check-In available from");
  });
});
