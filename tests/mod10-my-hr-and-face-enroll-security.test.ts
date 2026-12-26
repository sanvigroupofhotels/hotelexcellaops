import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("MOD-10 Independent Audit — My HR Authorization, Biometric Sanitization & Face Enrollment RPC", () => {
  it("sanitizes updateMyHrProfileFn and getMyHrBundle responses so face_descriptor is never returned", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");

    // updateMyHrProfileFn must NOT use .select("*") or return the full staff row
    const updateIdx = myHrSrc.indexOf("export const updateMyHrProfileFn");
    const enrollIdx = myHrSrc.indexOf("export const enrollMyFaceFn");
    expect(updateIdx).toBeGreaterThan(-1);
    expect(enrollIdx).toBeGreaterThan(updateIdx);
    const updateSlice = myHrSrc.slice(updateIdx, enrollIdx);
    expect(updateSlice).not.toContain('.select("*")');
    expect(updateSlice).toContain('.select("id, bank_account_number, ifsc_code, upi_id")');

    // getMyHrBundle must strip face_descriptor and expose has_face_enrolled
    expect(myHrSrc).toContain("const { face_descriptor: rawDescriptor, ...safeStaff } = s as Record<string, any>;");
    expect(myHrSrc).toContain("has_face_enrolled: Array.isArray(rawDescriptor) && rawDescriptor.length > 0");
  });

  it("enforces effective staff.self_service permission via my_permissions() in all 10 My HR server functions", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    expect(myHrSrc).toContain("async function requireMyHrSelfServicePermission(");
    expect(myHrSrc).toContain('context.supabase.rpc("my_permissions")');
    expect(myHrSrc).toContain('!permSet.has("staff.self_service")');

    // All 10 My HR functions must call requireMyHrSelfServicePermission(context)
    const calls = myHrSrc.match(/await requireMyHrSelfServicePermission\(context\);/g) ?? [];
    expect(calls).toHaveLength(10);
  });

  it("keeps Drizzle 0094 and Supabase 20261226100000 face-enrollment RPC migrations identical and gated by my_permissions()", () => {
    const drizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0094_enforce_face_enroll_rpc_permissions.sql"),
      "utf8",
    );
    const supabaseSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261226100000_enforce_face_enroll_rpc_permissions.sql"),
      "utf8",
    );
    expect(supabaseSql.replace(/\r\n/g, "\n")).toBe(drizzleSql.replace(/\r\n/g, "\n"));

    // Must evaluate public.my_permissions() for staff.master and staff.kiosk, preserving property isolation & 0069 Super Admin
    expect(drizzleSql).toContain("EXISTS (SELECT 1 FROM public.my_permissions() p WHERE p = 'staff.master')");
    expect(drizzleSql).toContain("EXISTS (SELECT 1 FROM public.my_permissions() p WHERE p = 'staff.kiosk')");
    expect(drizzleSql).toContain("public.has_property_access(_s.property_id)");
    expect(drizzleSql).toContain("AND 'staff.kiosk' IN (SELECT public.my_permissions())");

    const superAdminMigSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0069_safe_super_admin_profile_guard.sql"),
      "utf8",
    );
    expect(superAdminMigSql).toContain("4c7e698a-051d-44b0-958f-70c2176c4e3f");

    // Verify Drizzle journal & snapshot bookkeeping for 0094
    const journal = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
    ) as { entries: Array<{ idx: number; tag: string }> };
    const entry94 = journal.entries.find((e) => e.idx === 94);
    expect(entry94?.tag).toBe("0094_enforce_face_enroll_rpc_permissions");
    const snap93 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0093_snapshot.json"), "utf8"),
    ) as { id: string };
    const snap94 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0094_snapshot.json"), "utf8"),
    ) as { id: string; prevId: string };
    expect(snap94.prevId).toBe(snap93.id);
  });
});
