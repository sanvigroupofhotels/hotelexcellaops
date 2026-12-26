import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertMyHrFaceMutationAllowed, assertSelfKioskStaffOwnership } from "@/lib/my-hr-helpers";
import {
  getIstDateAndTime,
  signKioskFaceAttestation,
  validateLivenessSamplesBounds,
  verifyKioskFaceAttestationToken,
} from "@/lib/kiosk-attestation";
import { createClient } from "@supabase/supabase-js";
import { assertIsolatedTestSupabaseEnv, PRODUCTION_PROJECT_REF } from "@/test/helpers/test-db-preflight";

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {},
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
}));

import { executeRecordUniversalKioskPunch, executeVerifyKioskFaceDescriptor } from "@/lib/my-hr.functions";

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
        dateYmd: "2026-12-26",
        expiresAtMs: now + 90_000,
      },
      secret,
    );

    const verified = verifyKioskFaceAttestationToken(
      tokenForEmpA,
      { callerUserId: "fo-user-1", staffId: "emp-A", propertyId: "prop-1", dateYmd: "2026-12-26", nowMs: now + 1_000 },
      secret,
    );
    expect(verified.id).toBe("att-1");

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-1", staffId: "emp-B", propertyId: "prop-1", dateYmd: "2026-12-26", nowMs: now + 1_000 },
        secret,
      ),
    ).toThrow(/does not match target employee/);

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-2", staffId: "emp-A", propertyId: "prop-1", dateYmd: "2026-12-26", nowMs: now + 1_000 },
        secret,
      ),
    ).toThrow(/belongs to another caller/);

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-1", staffId: "emp-A", propertyId: "prop-1", dateYmd: "2026-12-26", nowMs: now + 91_000 },
        secret,
      ),
    ).toThrow(/expired/);

    expect(() =>
      verifyKioskFaceAttestationToken(
        tokenForEmpA,
        { callerUserId: "fo-user-1", staffId: "emp-A", propertyId: "prop-1", dateYmd: "2026-12-27", nowMs: now + 1_000 },
        secret,
      ),
    ).toThrow(/IST attendance date/);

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

  it("executes server-side attestation issuance, atomic single-use consumption, concurrent replay rejection, and server IST timestamp/direction binding", async () => {
    const prevSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "unit-test-kiosk-attestation-secret";
    try {
      const descA = Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0));
      const descB = Array.from({ length: 128 }, (_, i) => (i === 1 ? 1 : 0));
      const state = {
        userRoles: [{ user_id: "fo-1", role: "fo_staff" }, { user_id: "fo-2", role: "fo_staff" }],
        profiles: [
          { id: "fo-1", assigned_property_id: "prop-1", assigned_kitchen_id: null },
          { id: "fo-2", assigned_property_id: "prop-1", assigned_kitchen_id: null },
        ],
        staff: [
          { id: "staff-a", property_id: "prop-1", name: "Alice", active: true, geofence_required: false, face_descriptor: descA, auth_user_id: "u-a" },
          { id: "staff-b", property_id: "prop-1", name: "Bob", active: true, geofence_required: false, face_descriptor: descB, auth_user_id: "u-b" },
        ],
        attestations: [] as any[],
        attendance: [] as any[],
        activityLog: [] as any[],
        hrSettings: { geo_fence_enabled: false, liveness_required: false, face_match_threshold: 0.45 },
      };

      const makeQuery = (table: string) => {
        const filters: Array<(row: any) => boolean> = [];
        let updatePatch: any = null;
        const api: any = {
          select: () => api,
          eq: (col: string, val: any) => { filters.push((r) => r[col] === val); return api; },
          is: (col: string, val: any) => { filters.push((r) => (r[col] ?? null) === val); return api; },
          gt: (col: string, val: any) => { filters.push((r) => String(r[col]) > String(val)); return api; },
          order: () => api,
          maybeSingle: async () => {
            if (table === "app_settings") return { data: { value: state.hrSettings }, error: null };
            const rows =
              table === "profiles" ? state.profiles :
              table === "staff" ? state.staff :
              table === "staff_attendance" ? state.attendance :
              table === "kiosk_face_attestations" ? state.attestations : [];
            const match = rows.find((r) => filters.every((f) => f(r))) ?? null;
            if (updatePatch && match) {
              Object.assign(match, updatePatch);
            }
            return { data: match ? { ...match } : null, error: null };
          },
          update: (patch: any) => { updatePatch = patch; return api; },
          insert: async (payload: any) => {
            const arr = Array.isArray(payload) ? payload : [payload];
            if (table === "kiosk_face_attestations") state.attestations.push(...arr);
            if (table === "activity_log") state.activityLog.push(...arr);
            return { error: null };
          },
          upsert: async (payload: any) => {
            if (table === "staff_attendance") {
              const idx = state.attendance.findIndex((r) => r.staff_id === payload.staff_id && r.date === payload.date);
              if (idx >= 0) state.attendance[idx] = { ...payload };
              else state.attendance.push({ ...payload });
            }
            return { error: null };
          },
          then: (resolveFn: any) => {
            const rows =
              table === "user_roles" ? state.userRoles :
              table === "staff" ? state.staff : [];
            return Promise.resolve(resolveFn({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }));
          },
        };
        return api;
      };
      const dbAdmin = { from: (table: string) => makeQuery(table) };
      const makeCtx = (userId: string) => ({
        userId,
        supabase: { rpc: async () => ({ data: ["staff.kiosk", "staff.attendance"], error: null }) },
      });

      const fixedNow = new Date("2026-12-26T04:30:00Z"); // 10:00 IST on 2026-12-26
      const { istDateYmd, istTimeHHMM } = getIstDateAndTime(fixedNow);

      // Step 1: Server verifies Alice's descriptor and issues single-use attestation
      const verifyRes = await executeVerifyKioskFaceDescriptor({
        data: { propertyId: "prop-1", descriptor: descA },
        context: makeCtx("fo-1"),
        dbAdmin,
        now: fixedNow,
      });
      expect(verifyRes.matched?.staffId).toBe("staff-a");
      expect(verifyRes.attestationToken).toBeTruthy();

      // Step 2: Manipulated dateYmd/timeHHMM/action/faceDistance are ignored; server binds IST date/time/direction
      const punchRes = await executeRecordUniversalKioskPunch({
        data: {
          staffId: "staff-a",
          dateYmd: "2020-01-01",
          timeHHMM: "00:01",
          method: "kiosk_face",
          action: "out", // manipulated direction on first scan
          faceDistance: 0.999, // manipulated client distance
          faceAttestationToken: verifyRes.attestationToken,
        },
        context: makeCtx("fo-1"),
        dbAdmin,
        now: fixedNow,
      });
      expect(punchRes.direction).toBe("in");
      expect(punchRes.checkInTime).toBe(istTimeHHMM);
      expect(state.attendance[0].date).toBe(istDateYmd);
      expect(state.attendance[0].face_distance).toBe(0);

      // Step 3: Replaying the consumed token fails
      await expect(
        executeRecordUniversalKioskPunch({
          data: {
            staffId: "staff-a",
            dateYmd: istDateYmd,
            timeHHMM: istTimeHHMM,
            method: "kiosk_face",
            action: "auto",
            faceAttestationToken: verifyRes.attestationToken,
          },
          context: makeCtx("fo-1"),
          dbAdmin,
          now: fixedNow,
        }),
      ).rejects.toThrow(/invalid, expired, or already used/);

      // Step 4: Concurrent replay with a fresh token allows exactly 1 and rejects the other
      const verifyRes2 = await executeVerifyKioskFaceDescriptor({
        data: { propertyId: "prop-1", descriptor: descA },
        context: makeCtx("fo-1"),
        dbAdmin,
        now: fixedNow,
      });
      const concurrent = await Promise.allSettled([
        executeRecordUniversalKioskPunch({
          data: {
            staffId: "staff-a",
            dateYmd: istDateYmd,
            timeHHMM: istTimeHHMM,
            method: "kiosk_face",
            action: "auto",
            faceAttestationToken: verifyRes2.attestationToken,
          },
          context: makeCtx("fo-1"),
          dbAdmin,
          now: fixedNow,
        }),
        executeRecordUniversalKioskPunch({
          data: {
            staffId: "staff-a",
            dateYmd: istDateYmd,
            timeHHMM: istTimeHHMM,
            method: "kiosk_face",
            action: "auto",
            faceAttestationToken: verifyRes2.attestationToken,
          },
          context: makeCtx("fo-1"),
          dbAdmin,
          now: fixedNow,
        }),
      ]);
      expect(concurrent.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(concurrent.filter((r) => r.status === "rejected")).toHaveLength(1);

      // Step 5: When liveness_required is enabled, omitting livenessSamples is rejected server-side
      state.hrSettings.liveness_required = true;
      const verifyRes3 = await executeVerifyKioskFaceDescriptor({
        data: { propertyId: "prop-1", descriptor: descA },
        context: makeCtx("fo-1"),
        dbAdmin,
        now: fixedNow,
      });
      await expect(
        executeRecordUniversalKioskPunch({
          data: {
            staffId: "staff-a",
            dateYmd: istDateYmd,
            timeHHMM: istTimeHHMM,
            method: "kiosk_face",
            action: "auto",
            faceAttestationToken: verifyRes3.attestationToken,
            livenessSamples: [],
          },
          context: makeCtx("fo-1"),
          dbAdmin,
          now: fixedNow,
        }),
      ).rejects.toThrow(/between 3 and 20 samples/);
    } finally {
      if (prevSecret === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSecret;
    }
  });

  it("enforces self_kiosk authorization (staff.self_service + own profile only) without claiming biometric auth", async () => {
    const state = {
      userRoles: [{ user_id: "u-a", role: "housekeeping" }, { user_id: "u-b", role: "housekeeping" }],
      profiles: [
        { id: "u-a", assigned_property_id: "prop-1", assigned_kitchen_id: null },
        { id: "u-b", assigned_property_id: "prop-1", assigned_kitchen_id: null },
      ],
      staff: [
        { id: "staff-a", property_id: "prop-1", name: "Alice", active: true, geofence_required: false, auth_user_id: "u-a" },
        { id: "staff-b", property_id: "prop-1", name: "Bob", active: true, geofence_required: false, auth_user_id: "u-b" },
      ],
      attendance: [] as any[],
      activityLog: [] as any[],
      hrSettings: { geo_fence_enabled: false, liveness_required: false },
    };

    const makeQuery = (table: string) => {
      const filters: Array<(row: any) => boolean> = [];
      const api: any = {
        select: () => api,
        eq: (col: string, val: any) => { filters.push((r) => r[col] === val); return api; },
        order: () => api,
        maybeSingle: async () => {
          if (table === "app_settings") return { data: { value: state.hrSettings }, error: null };
          const rows =
            table === "profiles" ? state.profiles :
            table === "staff" ? state.staff :
            table === "staff_attendance" ? state.attendance : [];
          return { data: rows.find((r) => filters.every((f) => f(r))) ?? null, error: null };
        },
        upsert: async (payload: any) => {
          if (table === "staff_attendance") state.attendance.push({ ...payload });
          return { error: null };
        },
        insert: async (payload: any) => {
          if (table === "activity_log") state.activityLog.push(payload);
          return { error: null };
        },
        then: (resolveFn: any) => {
          const rows = table === "user_roles" ? state.userRoles : [];
          return Promise.resolve(resolveFn({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }));
        },
      };
      return api;
    };
    const dbAdmin = { from: (t: string) => makeQuery(t) };
    const fixedNow = new Date("2026-12-26T04:30:00Z");

    // 1. Denied staff.self_service -> rejected
    await expect(
      executeRecordUniversalKioskPunch({
        data: { staffId: "staff-a", dateYmd: "2026-12-26", timeHHMM: "10:00", method: "self_kiosk", action: "auto" },
        context: { userId: "u-a", supabase: { rpc: async () => ({ data: ["staff.kiosk"], error: null }) } },
        dbAdmin,
        now: fixedNow,
      }),
    ).rejects.toThrow(/staff\.self_service/);

    // 2. Attempting another employee's staffId -> rejected
    await expect(
      executeRecordUniversalKioskPunch({
        data: { staffId: "staff-b", dateYmd: "2026-12-26", timeHHMM: "10:00", method: "self_kiosk", action: "auto" },
        context: { userId: "u-a", supabase: { rpc: async () => ({ data: ["staff.self_service"], error: null }) } },
        dbAdmin,
        now: fixedNow,
      }),
    ).rejects.toThrow(/own staff profile/);

    // 3. Linked employee's own profile when authorized -> accepted with server IST date/time/direction
    const res = await executeRecordUniversalKioskPunch({
      data: { staffId: "staff-a", dateYmd: "2020-01-01", timeHHMM: "01:00", method: "self_kiosk", action: "out" },
      context: { userId: "u-a", supabase: { rpc: async () => ({ data: ["staff.self_service"], error: null }) } },
      dbAdmin,
      now: fixedNow,
    });
    expect(res.direction).toBe("in");
    expect(state.attendance[0].date).toBe("2026-12-26");
  });

  it("enforces strict bounds on livenessSamples (count, landmarks, coords, EAR, timestamp ordering/spacing)", () => {
    const baseNow = 1_800_000_000_000;
    const validLandmarks = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i, y: 200 + i }));
    const validSamples = [
      { ear: 0.28, landmarks: validLandmarks, timestamp: baseNow - 2000 },
      { ear: 0.17, landmarks: validLandmarks, timestamp: baseNow - 1300 },
      { ear: 0.29, landmarks: validLandmarks, timestamp: baseNow - 600 },
    ];
    expect(() => validateLivenessSamplesBounds(validSamples, baseNow)).not.toThrow();

    // Too few samples
    expect(() => validateLivenessSamplesBounds(validSamples.slice(0, 2), baseNow)).toThrow(/3 and 20/);
    // Invalid EAR
    expect(() =>
      validateLivenessSamplesBounds([{ ...validSamples[0], ear: 2.1 }, validSamples[1], validSamples[2]], baseNow),
    ).toThrow(/EAR/);
    // Too few landmarks
    expect(() =>
      validateLivenessSamplesBounds([{ ...validSamples[0], landmarks: [{ x: 1, y: 2 }] }, validSamples[1], validSamples[2]], baseNow),
    ).toThrow(/landmark count/);
    // Out-of-bounds coordinates
    expect(() =>
      validateLivenessSamplesBounds(
        [{ ...validSamples[0], landmarks: [...validLandmarks.slice(0, 5), { x: 999_999, y: 0 }] }, validSamples[1], validSamples[2]],
        baseNow,
      ),
    ).toThrow(/coordinates/);
    // Non-increasing / too-tight timestamp spacing (< 50ms)
    expect(() =>
      validateLivenessSamplesBounds(
        [validSamples[0], { ...validSamples[1], timestamp: validSamples[0].timestamp + 10 }, validSamples[2]],
        baseNow,
      ),
    ).toThrow(/strictly ordered/);
    // Excessive total span (> 15s)
    expect(() =>
      validateLivenessSamplesBounds(
        [
          { ...validSamples[0], timestamp: baseNow - 20_000 },
          { ...validSamples[1], timestamp: baseNow - 16_000 },
          { ...validSamples[2], timestamp: baseNow - 1_000 },
        ],
        baseNow,
      ),
    ).toThrow(/strictly ordered|span/);
  });

  it.skipIf(process.env.RUN_MOD10_DB_TESTS !== "1")(
    "PostgreSQL integration: kiosk_face_attestations enforces atomic single-use consumption under concurrent replay",
    async () => {
      const cfg = assertIsolatedTestSupabaseEnv();
      const sb = createClient(cfg.url, cfg.serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
      const runId = `qa_att_${Date.now()}`;
      const propId = `qa-att-prop-${runId}`;
      let staffId: string | null = null;
      let userId: string | null = null;
      const attIds: string[] = [];

      try {
        const { data: uRes, error: uErr } = await sb.auth.admin.createUser({
          email: `qa_mod10_att_${runId}@example.test`,
          password: `QaPass!_${runId}_99`,
          email_confirm: true,
        });
        if (uErr) throw uErr;
        userId = uRes.user.id;
        await sb.from("properties").insert({ id: propId, name: `QA_ATT_${runId}`, code: `QA_${runId.slice(-5)}` });
        const { data: sRes, error: sErr } = await sb
          .from("staff")
          .insert({ user_id: userId, property_id: propId, name: `QA_STAFF_${runId}`, mobile: "9000000099", active: true })
          .select("id")
          .single();
        if (sErr) throw sErr;
        staffId = sRes.id;

        const attId = crypto.randomUUID();
        attIds.push(attId);
        const nowIso = new Date().toISOString();
        const futureIso = new Date(Date.now() + 60_000).toISOString();
        const { error: insErr } = await (sb as any).from("kiosk_face_attestations").insert({
          id: attId,
          caller_user_id: userId,
          staff_id: staffId,
          property_id: propId,
          face_distance: 0.12,
          expires_at: futureIso,
        });
        expect(insErr).toBeNull();

        const attemptConsume = async () =>
          (sb as any)
            .from("kiosk_face_attestations")
            .update({ consumed_at: new Date().toISOString() })
            .eq("id", attId)
            .eq("caller_user_id", userId)
            .eq("staff_id", staffId)
            .eq("property_id", propId)
            .is("consumed_at", null)
            .gt("expires_at", nowIso)
            .select("id, face_distance")
            .maybeSingle();

        const [r1, r2] = await Promise.all([attemptConsume(), attemptConsume()]);
        const winners = [r1, r2].filter((r) => !r.error && r.data?.id === attId);
        expect(winners).toHaveLength(1);
      } finally {
        if (attIds.length) await (sb as any).from("kiosk_face_attestations").delete().in("id", attIds);
        if (staffId) await sb.from("staff").delete().eq("id", staffId);
        await sb.from("properties").delete().eq("id", propId);
        if (userId) await sb.auth.admin.deleteUser(userId);
      }
    },
  );
});
