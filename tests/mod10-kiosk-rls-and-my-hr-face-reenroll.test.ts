import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertMyHrFaceMutationAllowed } from "@/lib/my-hr-helpers";
import { assertIsolatedTestSupabaseEnv, PRODUCTION_PROJECT_REF } from "@/test/helpers/test-db-preflight";

describe("MOD-10 Follow-up — Kiosk Attendance Impersonation RLS, My HR Face Re-registration & Test Preflight", () => {
  it("drops direct PostgREST kiosk attendance INSERT/UPDATE policies in identical Drizzle 0095 & Supabase 20261226110000 migrations", () => {
    const drizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0095_harden_kiosk_attendance_and_self_face_rls.sql"),
      "utf8",
    );
    const supabaseSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261226110000_harden_kiosk_attendance_and_self_face_rls.sql"),
      "utf8",
    );
    expect(supabaseSql.replace(/\r\n/g, "\n")).toBe(drizzleSql.replace(/\r\n/g, "\n"));

    expect(drizzleSql).toContain('DROP POLICY IF EXISTS "attendance_insert_kiosk" ON public.staff_attendance;');
    expect(drizzleSql).toContain('DROP POLICY IF EXISTS "attendance_update_kiosk" ON public.staff_attendance;');
    expect(drizzleSql).not.toContain("CREATE POLICY");

    const journal = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
    ) as { entries: Array<{ idx: number; tag: string }> };
    const entry95 = journal.entries.find((e) => e.idx === 95);
    expect(entry95?.tag).toBe("0095_harden_kiosk_attendance_and_self_face_rls");

    const snap94 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0094_snapshot.json"), "utf8"),
    ) as { id: string };
    const snap95 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0095_snapshot.json"), "utf8"),
    ) as { prevId: string };
    expect(snap95.prevId).toBe(snap94.id);
  });

  it("aligns enrollMyFaceFn and clearMyFaceFn with 0094 re-registration restrictions (staff.master required)", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    expect(myHrSrc).toContain("assertMyHrFaceMutationAllowed({");

    const selfPermsOnly = new Set(["staff.self_service"]);
    const masterAndSelf = new Set(["staff.self_service", "staff.master"]);

    // First-time enrollment on active staff succeeds with staff.self_service
    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: false,
        permSet: selfPermsOnly,
        action: "enroll",
      }),
    ).not.toThrow();

    // Inactive staff cannot enroll
    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: false,
        hasExistingDescriptor: false,
        permSet: selfPermsOnly,
        action: "enroll",
      }),
    ).toThrow(/active staff/);

    // Re-registering or clearing existing face without staff.master is blocked
    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: true,
        permSet: selfPermsOnly,
        action: "enroll",
      }),
    ).toThrow(/Admin or Owner to re-register/);

    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: true,
        permSet: selfPermsOnly,
        action: "clear",
      }),
    ).toThrow(/Admin or Owner to clear/);

    // Admin/Owner with staff.master can re-register and clear
    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: true,
        permSet: masterAndSelf,
        action: "enroll",
      }),
    ).not.toThrow();
    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: true,
        permSet: masterAndSelf,
        action: "clear",
      }),
    ).not.toThrow();
  });

  it("allows explicit TEST_SUPABASE_URL to isolate DB tests from .env VITE_SUPABASE_URL while strictly blocking Production", () => {
    const devCfg = assertIsolatedTestSupabaseEnv({
      HEOS_ISOLATED_TEST_DB: "true",
      TEST_SUPABASE_PROJECT_REF: "ggfkhtmwiozknbfugdtj",
      TEST_SUPABASE_URL: "https://ggfkhtmwiozknbfugdtj.supabase.co",
      TEST_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
      VITE_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
    });
    expect(devCfg.projectRef).toBe("ggfkhtmwiozknbfugdtj");

    // Still strictly rejects Production in TEST_SUPABASE_URL or TEST_SUPABASE_PROJECT_REF
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        HEOS_ISOLATED_TEST_DB: "true",
        TEST_SUPABASE_PROJECT_REF: PRODUCTION_PROJECT_REF,
        TEST_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
        TEST_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_prod",
      }),
    ).toThrow(/forbidden/i);
  });
});
