import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertMyHrFaceMutationAllowed, assertSelfKioskStaffOwnership } from "@/lib/my-hr-helpers";
import { signKioskFaceAttestation, verifyKioskFaceAttestationToken } from "@/lib/kiosk-attestation";
import { assertIsolatedTestSupabaseEnv, PRODUCTION_PROJECT_REF } from "@/test/helpers/test-db-preflight";

describe("MOD-10 Follow-up — Kiosk Attendance Impersonation RLS, My HR Face Re-registration, Server Attestation & Test Preflight", () => {
  it("drops direct PostgREST kiosk attendance INSERT/UPDATE policies and creates kiosk_face_attestations in identical 0095 & 20261226110000 migrations", () => {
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
    expect(drizzleSql).toContain("CREATE TABLE IF NOT EXISTS public.kiosk_face_attestations");
    expect(drizzleSql).toContain("ALTER TABLE public.kiosk_face_attestations ENABLE ROW LEVEL SECURITY;");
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

  it("aligns enrollMyFaceFn and clearMyFaceFn with 0094 re-registration restrictions without blocking bank-profile or document uploads", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");

    // Must ONLY be called in enrollMyFaceFn and clearMyFaceFn (2 times total), NOT in updateMyHrProfileFn or uploadMyDocumentFn
    const faceGuardCalls = myHrSrc.match(/assertMyHrFaceMutationAllowed\(\{/g) ?? [];
    expect(faceGuardCalls).toHaveLength(2);

    const updateSlice = myHrSrc.slice(
      myHrSrc.indexOf("export const updateMyHrProfileFn"),
      myHrSrc.indexOf("export const enrollMyFaceFn"),
    );
    expect(updateSlice).not.toContain("assertMyHrFaceMutationAllowed");

    const uploadSlice = myHrSrc.slice(
      myHrSrc.indexOf("export const uploadMyDocumentFn"),
      myHrSrc.indexOf("export const getMyDocumentUrlFn"),
    );
    expect(uploadSlice).not.toContain("assertMyHrFaceMutationAllowed");

    const selfPermsOnly = new Set(["staff.self_service"]);
    const masterAndSelf = new Set(["staff.self_service", "staff.master"]);

    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: true,
        hasExistingDescriptor: false,
        permSet: selfPermsOnly,
        action: "enroll",
      }),
    ).not.toThrow();

    expect(() =>
      assertMyHrFaceMutationAllowed({
        isActive: false,
        hasExistingDescriptor: false,
        permSet: selfPermsOnly,
        action: "enroll",
      }),
    ).toThrow(/active staff/);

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

    expect(() =>
      assertIsolatedTestSupabaseEnv({
        HEOS_ISOLATED_TEST_DB: "true",
        TEST_SUPABASE_PROJECT_REF: PRODUCTION_PROJECT_REF,
        TEST_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
        TEST_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_prod",
      }),
    ).toThrow(/forbidden/i);
  });

  it("enforces single-use, caller/staff/property-bound server attestation for kiosk_face punches and blocks offline face spoofing", () => {
    const secret = "test-attestation-secret-key";
    const now = 1_800_000_000_000;
    const tokenForEmpA = signKioskFaceAttestation(
      {
        id: "att-1",
        callerUserId: "fo-user-1",
        staffId: "emp-A",
        propertyId: "prop-1",
        expiresAtMs: now + 90_000,
      },
      secret,
    );

    const verified = verifyKioskFaceAttestationToken(
      tokenForEmpA,
      { callerUserId: "fo-user-1", staffId: "emp-A", propertyId: "prop-1", nowMs: now + 1_000 },
      secret,
    );
    expect(verified.id).toBe("att-1");

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-1", staffId: "emp-B", propertyId: "prop-1", nowMs: now + 1_000 },
        secret,
      ),
    ).toThrow(/does not match target employee/);

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-2", staffId: "emp-A", propertyId: "prop-1", nowMs: now + 1_000 },
        secret,
      ),
    ).toThrow(/belongs to another caller/);

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-1", staffId: "emp-A", propertyId: "prop-1", nowMs: now + 91_000 },
        secret,
      ),
    ).toThrow(/expired/);

    expect(() =>
      assertSelfKioskStaffOwnership({ method: "self_kiosk", callerUserId: "emp-u1", targetAuthUserId: "emp-u2" }),
    ).toThrow(/own staff profile/);

    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    expect(myHrSrc).toContain("if (!data.faceAttestationToken)");
    expect(myHrSrc).toContain('.from("kiosk_face_attestations")');
    expect(myHrSrc).toContain('.is("consumed_at", null)');
    expect(myHrSrc).toContain("face_distance: authoritativeFaceDistance");
    expect(myHrSrc).not.toContain("data.faceDistance ?? existingToday?.face_distance");

    const kioskSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    expect(kioskSrc).toContain('if (opts.method === "kiosk_face")');
    expect(kioskSrc).toContain('opts.method !== "kiosk_face" && isNetworkErrorForOfflineQueue(err)');
  });
});
