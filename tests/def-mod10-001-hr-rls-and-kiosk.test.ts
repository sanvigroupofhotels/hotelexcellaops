import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { assertIsolatedTestSupabaseEnv, PROD_SUPABASE_PROJECT_REF } from "@/test/helpers/test-db-preflight";
import { getRollcallVisualStatus } from "@/lib/hrms-analytics-and-statutory";
import {
  assertKioskAccessPermission,
  assertKioskPunchMethodPermission,
  assertSelfKioskStaffOwnership,
} from "@/lib/my-hr-helpers";

describe("DEF-MOD10-001 — Least-Privilege HR RLS, Kiosk Server Verification & Safe Operational Attendance", () => {
  it("keeps Drizzle 0093 and Supabase 20261226090000 migrations in exact parity with least-privilege HR RLS", () => {
    const drizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0093_enforce_least_privilege_hr_rls.sql"),
      "utf8",
    );
    const supabaseSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261226090000_enforce_least_privilege_hr_rls.sql"),
      "utf8",
    );

    expect(supabaseSql.replace(/\r\n/g, "\n")).toBe(drizzleSql.replace(/\r\n/g, "\n"));

    // Permissive USING (true) and broad frontdesk_data_restriction on salary_payments must be dropped
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS staff_select_all ON public.staff;");
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS attendance_select_all ON public.staff_attendance;");
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS advances_select_all ON public.salary_advances;");
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS salary_select_all ON public.salary_payments;");
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS frontdesk_data_restriction ON public.salary_payments;");

    // Admin/Owner SELECT bypass and direct self-row PostgREST reads must NOT be present
    expect(drizzleSql).not.toMatch(/FOR SELECT[^;]*public\.is_admin\(\)/);
    expect(drizzleSql).not.toContain("auth_user_id = auth.uid()");
    expect(drizzleSql).not.toMatch(/\buser_id = auth\.uid\(\)/);
    expect(drizzleSql).toContain("USING ('staff.master' IN (SELECT public.my_permissions()));");
    expect(drizzleSql).toContain("USING ('staff.salary' IN (SELECT public.my_permissions()));");

    // Payroll write policies (advances_insert_admin & salary_insert_admin) must require BOTH
    // public.is_admin(), auth.uid() = user_id, AND effective staff.salary via my_permissions()
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS advances_insert_admin ON public.salary_advances;");
    expect(drizzleSql).toContain("CREATE POLICY advances_insert_admin ON public.salary_advances");
    expect(drizzleSql).toContain("DROP POLICY IF EXISTS salary_insert_admin ON public.salary_payments;");
    expect(drizzleSql).toContain("CREATE POLICY salary_insert_admin ON public.salary_payments");
    const insertPolicyCheckMatches =
      drizzleSql.match(
        /public\.is_admin\(\)\s+AND auth\.uid\(\) = user_id\s+AND 'staff\.salary' IN \(SELECT public\.my_permissions\(\)\)/g,
      ) ?? [];
    expect(insertPolicyCheckMatches).toHaveLength(2);
    // Staff & attendance write policies must also enforce effective permissions
    expect(drizzleSql).toContain("CREATE POLICY staff_insert_admin ON public.staff");
    expect(drizzleSql).toContain("CREATE POLICY staff_update_admin ON public.staff");
    expect(drizzleSql).toContain("CREATE POLICY staff_delete_admin ON public.staff");
    expect(drizzleSql).toContain("CREATE POLICY attendance_insert_admin ON public.staff_attendance");
    expect(drizzleSql).toContain("CREATE POLICY attendance_update_admin ON public.staff_attendance");
    expect(drizzleSql).toContain("CREATE POLICY attendance_delete_admin ON public.staff_attendance");
    expect(drizzleSql).toContain('CREATE POLICY "attendance_insert_kiosk"');
    expect(drizzleSql).toContain('CREATE POLICY "attendance_update_kiosk"');
    expect(drizzleSql).toContain("AND 'staff.kiosk' IN (SELECT public.my_permissions())");
    expect(drizzleSql).toContain("AND 'staff.self_service' IN (SELECT public.my_permissions())");
    expect(drizzleSql).toContain("CREATE POLICY advances_update_admin ON public.salary_advances");
    expect(drizzleSql).toContain("CREATE POLICY advances_delete_admin ON public.salary_advances");
    expect(drizzleSql).toContain("CREATE POLICY salary_update_admin ON public.salary_payments");
    expect(drizzleSql).toContain("CREATE POLICY salary_delete_admin ON public.salary_payments");
    // Ensure SELECT/UPDATE/DELETE policies were not unintentionally weakened or broadened
    expect(drizzleSql).not.toMatch(/FOR\s+(SELECT|UPDATE|DELETE).*USING\s*\(\s*true\s*\)/i);
    expect(drizzleSql).not.toMatch(/FOR\s+UPDATE.*WITH CHECK\s*\(\s*true\s*\)/i);

    // Permissions & role reconciliation
    expect(drizzleSql).toContain("('fo_staff', 'staff.attendance')");
    expect(drizzleSql).toContain("('housekeeping', 'staff.kiosk')");
    expect(drizzleSql).toContain("('kitchen', 'staff.self_service')");
    expect(drizzleSql).toContain("AND permission_key IN ('staff.master', 'staff.salary')");
  });

  it("strips face_descriptor, GPS, selfie_path, salary, and bank fields from kiosk & operational attendance server responses", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    const kioskSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    const attendanceSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/attendance.tsx"), "utf8");

    // Kiosk data response must project has_face_enrolled instead of returning raw face_descriptor or staff_attendance.*
    expect(myHrSrc).toContain("has_face_enrolled: Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0");
    expect(myHrSrc).not.toContain('.from("staff_attendance")\n          .select("*, staff!inner(property_id)")');

    // Server-side biometric verification function exists, runs findBestFaceMatch server-side,
    // and never accepts a caller-supplied threshold
    expect(myHrSrc).toContain("export const verifyKioskFaceDescriptorFn");
    expect(myHrSrc).toContain("findBestFaceMatch(data.descriptor, candidates, threshold)");
    expect(myHrSrc).toContain("const threshold = hrSettings.face_match_threshold ?? 0.45;");
    expect(myHrSrc).not.toContain("data.threshold");
    expect(kioskSrc).toContain("verifyKioskFaceDescriptorFn");

    // getMyHrBundle must also strip raw face_descriptor before returning to the browser
    expect(myHrSrc).toContain("const { face_descriptor: rawDescriptor, ...safeStaff } = s as Record<string, any>;");

    // FO Staff operational attendance & roster functions must evaluate canonical effective my_permissions()
    // without an isAdminOrOwner cross-property bypass
    expect(myHrSrc).toContain("export const getOperationalAttendanceViewFn");
    expect(myHrSrc).toContain("export const listOperationalStaffRosterFn");
    expect(myHrSrc).toContain('context.supabase.rpc("my_permissions")');
    expect(myHrSrc).not.toContain('.from("role_permissions")');
    expect(myHrSrc).not.toContain('caller.isAdminOrOwner || permSet.has("staff.master")');
    expect(myHrSrc).toContain('const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");');
    expect(myHrSrc).toContain('!permSet.has("staff.attendance")');
    expect(myHrSrc).toContain('.select("id, property_id, name, designation, department, default_shift_id, active, weekly_off_days, alternate_week_off")');
    expect(myHrSrc).toContain(
      '.select("id, staff_id, date, status, check_in_time, check_out_time, punch_method, late_minutes, early_out_minutes, overtime_minutes, geo_verified, notes, staff!inner(property_id)")',
    );
    expect(attendanceSrc).toContain("getOperationalAttendanceViewFn");

    for (const rel of [
      "src/routes/_authenticated/cash.tsx",
      "src/routes/_authenticated/operations.food-orders.tsx",
      "src/components/kitchen/settle-vendor-dialog.tsx",
      "src/routes/_authenticated/complaints.tsx",
      "src/routes/_authenticated/complaints_.$id.tsx",
    ]) {
      const s = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(s, rel).toContain("listOperationalStaffRosterFn");
    }
  });

  const runDbTests = process.env.RUN_MOD10_DB_TESTS === "1";

  it.skipIf(!runDbTests)(
    "enforces direct PostgREST least-privilege RLS for housekeeping, kitchen, fo_staff, and admin across same & cross properties",
    async () => {
      const envCheck = assertIsolatedTestSupabaseEnv();
      const url = process.env.SUPABASE_URL!;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
      const anonKey = process.env.SUPABASE_PUBLISHABLE_KEY!;
      if (url.includes(PROD_SUPABASE_PROJECT_REF) || envCheck.projectRef === PROD_SUPABASE_PROJECT_REF) {
        throw new Error("Refusing to run MOD-10 DB test against Production.");
      }

      const sb = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
      const signInAs = async (email: string, password: string) => {
        const c = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
        const { error } = await c.auth.signInWithPassword({ email, password });
        if (error) throw error;
        return c;
      };

      const runId = `${Date.now()}`;
      const prop1 = `qa-mod10-rls1-${runId}`;
      const prop2 = `qa-mod10-rls2-${runId}`;
      const cleanupIds: Record<string, string[]> = {
        authUsers: [], properties: [prop1, prop2], profiles: [], userRoles: [],
        staff: [], staffAttendance: [], salaryAdvances: [], salaryPayments: [],
      };

      try {
        await sb.from("properties").insert([
          { id: prop1, code: `R1${runId.slice(-3)}`, name: `QA_RLS1_${runId}`, active: true },
          { id: prop2, code: `R2${runId.slice(-3)}`, name: `QA_RLS2_${runId}`, active: true },
        ]);

        const mkUser = async (tag: string, propId: string, role: string) => {
          const email = `qa_rls_${tag}_${runId}@example.invalid`;
          const password = `Qa!${runId}_${tag}`;
          const { data: u, error: uErr } = await sb.auth.admin.createUser({ email, password, email_confirm: true });
          if (uErr || !u.user) throw uErr ?? new Error("createUser failed");
          cleanupIds.authUsers.push(u.user.id);
          await sb.from("profiles").upsert({ id: u.user.id, email, display_name: tag, assigned_property_id: propId }, { onConflict: "id" });
          cleanupIds.profiles.push(u.user.id);
          await sb.from("user_roles").delete().eq("user_id", u.user.id);
          const { data: rr } = await sb.from("user_roles").insert({ user_id: u.user.id, role }).select("id").single();
          if (rr) cleanupIds.userRoles.push(rr.id);
          return { uid: u.user.id, email, password };
        };

        const hk = await mkUser("hk", prop1, "housekeeping");
        const kit = await mkUser("kit", prop1, "kitchen");
        const fo = await mkUser("fo", prop1, "fo_staff");
        const adm = await mkUser("adm", prop1, "admin");

        const { data: empA } = await sb.from("staff").insert({
          property_id: prop1, name: "EmpA", auth_user_id: hk.uid, user_id: adm.uid,
          basic_salary: 12000, bank_account_number: "1111", ifsc_code: "IFSC1", upi_id: "a@upi", face_descriptor: [0.1], active: true,
        }).select("id").single();
        const { data: empB } = await sb.from("staff").insert({
          property_id: prop1, name: "EmpB", auth_user_id: kit.uid, user_id: adm.uid,
          basic_salary: 18000, bank_account_number: "2222", ifsc_code: "IFSC2", upi_id: "b@upi", face_descriptor: [0.2], active: true,
        }).select("id").single();
        const { data: empC } = await sb.from("staff").insert({
          property_id: prop2, name: "EmpC", auth_user_id: fo.uid, user_id: adm.uid,
          basic_salary: 22000, bank_account_number: "3333", ifsc_code: "IFSC3", upi_id: "c@upi", face_descriptor: [0.3], active: true,
        }).select("id").single();
        cleanupIds.staff.push(empA!.id, empB!.id, empC!.id);

        const ids = [empA!.id, empB!.id, empC!.id];
        const { data: att } = await sb.from("staff_attendance").insert(
          ids.map((staff_id) => ({ staff_id, date: "2026-12-26", status: "Present", punch_lat: 17.4, punch_lng: 78.3, selfie_path: "qa.jpg", user_id: adm.uid })),
        ).select("id");
        cleanupIds.staffAttendance.push(...(att ?? []).map((x) => x.id));
        const { data: adv } = await sb.from("salary_advances").insert(
          ids.map((staff_id) => ({ staff_id, amount: 1000, user_id: adm.uid })),
        ).select("id");
        cleanupIds.salaryAdvances.push(...(adv ?? []).map((x) => x.id));
        const { data: pay } = await sb.from("salary_payments").insert(
          ids.map((staff_id) => ({ staff_id, month: "2026-12", gross: 12000, net: 11000, user_id: adm.uid })),
        ).select("id");
        cleanupIds.salaryPayments.push(...(pay ?? []).map((x) => x.id));

        const hkClient = await signInAs(hk.email, hk.password);
        const kitClient = await signInAs(kit.email, kit.password);
        const foClient = await signInAs(fo.email, fo.password);
        const admClient = await signInAs(adm.email, adm.password);

        // Housekeeping (EmpA), Kitchen (EmpB), and FO Staff: 0 rows via direct PostgREST (own-row & peer-row blocked; My HR uses server functions)
        for (const client of [hkClient, kitClient, foClient]) {
          for (const [tbl, col] of [["staff", "id"], ["staff_attendance", "staff_id"], ["salary_advances", "staff_id"], ["salary_payments", "staff_id"]] as const) {
            const { data } = await client.from(tbl).select(col).in(col, ids);
            expect(data ?? []).toEqual([]);
          }
        }
        // Admin: sees all 3 across all 4 tables by default
        for (const [tbl, col] of [["staff", "id"], ["staff_attendance", "staff_id"], ["salary_advances", "staff_id"], ["salary_payments", "staff_id"]] as const) {
          const { data } = await admClient.from(tbl).select(col).in(col, ids);
          expect(data ?? []).toHaveLength(3);
        }
        // Explicit permission denials on Admin override role grants (staff.master & staff.salary -> 0 rows)
        const { error: denyErr } = await sb.from("user_permission_overrides").insert([
          { user_id: adm.uid, permission_key: "staff.master", granted: false, notes: "QA deny master" },
          { user_id: adm.uid, permission_key: "staff.salary", granted: false, notes: "QA deny salary" },
        ]);
        expect(denyErr).toBeNull();
        try {
          for (const [tbl, col] of [["staff", "id"], ["staff_attendance", "staff_id"], ["salary_advances", "staff_id"], ["salary_payments", "staff_id"]] as const) {
            const { data } = await admClient.from(tbl).select(col).in(col, ids);
            expect(data ?? []).toEqual([]);
          }
          // Direct PostgREST inserts on salary_advances & salary_payments must be denied when Admin has staff.salary denied,
          // and denied for non-admins (fo_staff)
          const { error: deniedAdvErr } = await admClient.from("salary_advances").insert({
            user_id: adm.uid,
            staff_id: empA.id,
            amount: 500,
            month: "2026-12",
            notes: "QA denied admin insert",
          });
          expect(deniedAdvErr).not.toBeNull();
          const { error: deniedSalErr } = await admClient.from("salary_payments").insert({
            user_id: adm.uid,
            staff_id: empA.id,
            month: "2026-12",
            base_salary: 10000,
            net_salary: 10000,
            status: "draft",
          });
          expect(deniedSalErr).not.toBeNull();
          const { error: foAdvErr } = await foClient.from("salary_advances").insert({
            user_id: fo.uid,
            staff_id: empA.id,
            amount: 500,
            month: "2026-12",
            notes: "QA non-admin insert",
          });
          expect(foAdvErr).not.toBeNull();
          // Active vs expired grant overrides in my_permissions()
          const { error: grantErr } = await sb.from("user_permission_overrides").insert([
            { user_id: hk.uid, permission_key: "staff.attendance", granted: true, expires_at: new Date(Date.now() + 3600_000).toISOString(), notes: "QA active grant" },
            { user_id: kit.uid, permission_key: "staff.attendance", granted: true, expires_at: new Date(Date.now() - 3600_000).toISOString(), notes: "QA expired grant" },
          ]);
          expect(grantErr).toBeNull();
          const { data: hkPerms } = await hkClient.rpc("my_permissions");
          const { data: kitPerms } = await kitClient.rpc("my_permissions");
          expect(hkPerms ?? []).toContain("staff.attendance");
          expect(kitPerms ?? []).not.toContain("staff.attendance");
        } finally {
          await sb.from("user_permission_overrides").delete().in("user_id", [adm.uid, hk.uid, kit.uid]);
        }
      } finally {
        if (cleanupIds.salaryPayments.length) await sb.from("salary_payments").delete().in("id", cleanupIds.salaryPayments);
        if (cleanupIds.salaryAdvances.length) await sb.from("salary_advances").delete().in("id", cleanupIds.salaryAdvances);
        if (cleanupIds.staffAttendance.length) await sb.from("staff_attendance").delete().in("id", cleanupIds.staffAttendance);
        if (cleanupIds.staff.length) await sb.from("staff").delete().in("id", cleanupIds.staff);
        if (cleanupIds.userRoles.length) await sb.from("user_roles").delete().in("id", cleanupIds.userRoles);
        if (cleanupIds.profiles.length) await sb.from("profiles").delete().in("id", cleanupIds.profiles);
        await sb.from("activity_log").delete().in("property_key", cleanupIds.properties);
        await sb.from("properties").delete().in("id", cleanupIds.properties);
        for (const uid of cleanupIds.authUsers) await sb.auth.admin.deleteUser(uid);
      }
    },
    30_000,
  );

  it("enforces has_face_enrolled in FaceEnrollmentPanel, admin+master cross-property guard, and order.property_id in food-orders", () => {
    const facePanelSrc = readFileSync(resolve(process.cwd(), "src/components/face-enrollment-panel.tsx"), "utf8");
    expect(facePanelSrc).toContain("has_face_enrolled");

    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    const matches = myHrSrc.match(/const canSelectProperty = caller\.isAdminOrOwner && permSet\.has\("staff\.master"\);/g) ?? [];
    expect(matches).toHaveLength(5);

    const foodOrdersSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    expect(foodOrdersSrc).toContain("const targetPropertyId = order.property_id ?? activePropertyId;");
    expect(foodOrdersSrc).toContain('queryKey: ["cashbook-staff", targetPropertyId]');
    expect(foodOrdersSrc).toContain("propertyId: targetPropertyId");
  });

  it("includes weekly_off_days and alternate_week_off in operational rosters for custom /attendance schedules and preserves offline kiosk fallback", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    expect(myHrSrc).toContain(
      '.select("id, name, designation, department, property_id, active, weekly_off_days, alternate_week_off, available_in_cashbook, available_in_dues, available_in_complaints")',
    );
    expect(myHrSrc).toContain(
      '.select("id, property_id, name, designation, department, default_shift_id, active, weekly_off_days, alternate_week_off")',
    );

    // Custom Wednesday (3) weekly-off schedule on 2026-12-23 (Wednesday) renders WeekOff via /attendance rollcall helper
    const wednesdayStatus = getRollcallVisualStatus(
      undefined,
      { weekly_off_days: [3], alternate_week_off: false },
      "2026-12-23",
    );
    expect(wednesdayStatus).toBe("WeekOff");
    // Sunday (0) should NOT be treated as WeekOff when custom schedule is Wednesday only
    const sundayStatus = getRollcallVisualStatus(
      undefined,
      { weekly_off_days: [3], alternate_week_off: false },
      "2026-12-20",
    );
    expect(sundayStatus).toBeNull();
    // Alternate-Saturday off (4th Saturday 2026-12-26) renders WeekOff when alternate_week_off is true
    const fourthSatStatus = getRollcallVisualStatus(
      undefined,
      { weekly_off_days: [0], alternate_week_off: true },
      "2026-12-26",
    );
    expect(fourthSatStatus).toBe("WeekOff");

    // Kiosk keeps server-side face verification and gracefully falls back to manual/offline queue on network errors
    const kioskSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    expect(kioskSrc).toContain("faceVerificationUnavailable");
    expect(kioskSrc).toContain("Face verification is temporarily unavailable");
    expect(kioskSrc).toContain("isNetworkErrorForOfflineQueue(verifyErr)");
    expect(kioskSrc).not.toContain("findBestFaceMatch(");
  });

  it("enforces effective my_permissions() across all 3 kiosk server functions and preserves 0069 Super Admin exception", () => {
    const myHrSrc = readFileSync(resolve(process.cwd(), "src/lib/my-hr.functions.ts"), "utf8");
    const kioskSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    const superAdminMigSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0069_safe_super_admin_profile_guard.sql"),
      "utf8",
    );

    // All three kiosk server functions evaluate effective my_permissions() on the server (not just UI PermissionGate)
    expect(myHrSrc).toContain("async function resolveEffectiveKioskCaller(");
    const callerMatches = myHrSrc.match(/await resolveEffectiveKioskCaller\(context/g) ?? [];
    expect(callerMatches).toHaveLength(3);
    const accessMatches = myHrSrc.match(/assertKioskAccessPermission\(permSet\)/g) ?? [];
    expect(accessMatches).toHaveLength(2);
    expect(myHrSrc).toContain("assertKioskPunchMethodPermission({");
    expect(myHrSrc).toContain("assertSelfKioskStaffOwnership({");
    expect(kioskSrc).toContain('<PermissionGate anyOf={["staff.kiosk"]}>');

    // 1. fo_staff with staff.kiosk denied (even if staff.self_service is present) is blocked from kiosk & kiosk_face
    const foDeniedKiosk = new Set(["staff.attendance", "staff.self_service"]);
    expect(() => assertKioskAccessPermission(foDeniedKiosk)).toThrow(/staff\.kiosk/);
    expect(() =>
      assertKioskPunchMethodPermission({ method: "kiosk_face", permSet: foDeniedKiosk, isAdminOrOwner: false }),
    ).toThrow(/staff\.kiosk/);

    // 2. housekeeping with staff.self_service denied (even if staff.kiosk is present) is blocked from self_kiosk
    const hkDeniedSelf = new Set(["staff.kiosk"]);
    expect(() =>
      assertKioskPunchMethodPermission({ method: "self_kiosk", permSet: hkDeniedSelf, isAdminOrOwner: false }),
    ).toThrow(/staff\.self_service/);
    expect(() => assertKioskAccessPermission(hkDeniedSelf)).not.toThrow();

    // 3. Explicitly granted permissions succeed for their respective operations
    const grantedAllKiosk = new Set(["staff.kiosk", "staff.self_service"]);
    expect(() => assertKioskAccessPermission(grantedAllKiosk)).not.toThrow();
    expect(() =>
      assertKioskPunchMethodPermission({ method: "kiosk_face", permSet: grantedAllKiosk, isAdminOrOwner: false }),
    ).not.toThrow();
    expect(() =>
      assertKioskPunchMethodPermission({ method: "self_kiosk", permSet: grantedAllKiosk, isAdminOrOwner: false }),
    ).not.toThrow();
    expect(() =>
      assertSelfKioskStaffOwnership({ method: "self_kiosk", callerUserId: "u-1", targetAuthUserId: "u-1" }),
    ).not.toThrow();

    // 4 & 5. Unauthorized punch submissions: cross-user self_kiosk, non-admin manual, and denied admin manual
    expect(() =>
      assertSelfKioskStaffOwnership({ method: "self_kiosk", callerUserId: "u-1", targetAuthUserId: "u-2" }),
    ).toThrow(/own staff profile/);
    expect(() =>
      assertKioskPunchMethodPermission({ method: "manual", permSet: grantedAllKiosk, isAdminOrOwner: false }),
    ).toThrow(/Hotel Admin and Super Admin/);
    expect(() =>
      assertKioskPunchMethodPermission({ method: "manual", permSet: new Set(["staff.self_service"]), isAdminOrOwner: true }),
    ).toThrow(/effective kiosk or attendance permission/);

    // 6. Existing 0069 Super Admin exception remains intact and full permissions pass all kiosk checks
    expect(superAdminMigSql).toContain("4c7e698a-051d-44b0-958f-70c2176c4e3f");
    const superAdminPerms = new Set(["staff.kiosk", "staff.self_service", "staff.attendance", "staff.master"]);
    expect(() => assertKioskAccessPermission(superAdminPerms)).not.toThrow();
    expect(() =>
      assertKioskPunchMethodPermission({ method: "manual", permSet: superAdminPerms, isAdminOrOwner: true }),
    ).not.toThrow();
  });
});
