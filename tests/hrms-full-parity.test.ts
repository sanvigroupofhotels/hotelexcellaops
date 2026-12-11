import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildEsiStatementRows,
  buildPfEcrRows,
  computeHrmsAnalytics,
} from "@/lib/hrms-analytics-and-statutory";
import {
  enqueueOfflineKioskPunch,
  flushOfflineKioskPunches,
  OFFLINE_KIOSK_QUEUE_KEY,
  readOfflineKioskPunches,
  type OfflineStorageLike,
} from "@/lib/kiosk-offline-queue";
import {
  NEW_STAFF_LEAVE_QUOTA_DEFAULTS,
  parseMyHrBankProfilePatch,
} from "@/lib/my-hr-helpers";
import { computeSalaryV2 } from "@/lib/payroll-engine";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";
import type { AttendanceRow, StaffHrRow } from "@/lib/staff-hr-api";

const repoRoot = path.resolve(__dirname, "..");

function createMemoryStorage(): OfflineStorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

function mkStaff(over: Partial<StaffHrRow> = {}): StaffHrRow {
  return {
    id: over.id ?? "s-1",
    user_id: "u-1",
    auth_user_id: over.auth_user_id ?? "auth-1",
    property_id: "hotel-excella",
    name: over.name ?? "Ramesh Kumar",
    mobile: "9876543210",
    active: true,
    employee_code: over.employee_code ?? "EMP001",
    designation: over.designation ?? "Front Office Associate",
    department: over.department ?? "Front Office",
    date_of_joining: "2026-01-01",
    pay_type: "monthly",
    basic_salary: 18000,
    monthly_salary: 18000,
    daily_rate: null,
    hourly_rate: null,
    hra_amount: 0,
    other_allowance: 0,
    default_shift_id: null,
    weekly_off_days: [0],
    alternate_week_off: false,
    pf_enabled: over.pf_enabled ?? false,
    pf_employee_pct: 12,
    pf_employer_pct: 12,
    esi_enabled: over.esi_enabled ?? false,
    esi_employee_pct: 0.75,
    esi_employer_pct: 3.25,
    pt_amount: 0,
    tds_amount: 0,
    bank_account_number: "1234567890",
    ifsc_code: "SBIN0001234",
    upi_id: "ramesh@upi",
    leave_quota_cl: 0,
    leave_quota_sl: 0,
    leave_quota_el: 0,
    face_descriptor: null,
    face_photo_path: null,
    face_enrolled_at: null,
    food_provided: false,
    accommodation_provided: false,
    geofence_required: over.geofence_required ?? true,
    available_in_cashbook: true,
    available_in_dues: true,
    available_in_complaints: true,
    created_at: "",
    updated_at: "",
    ...over,
  };
}

describe("HRMS Full Parity Suite", () => {
  it("enforces zero-leave default quotas on new staff", () => {
    expect(NEW_STAFF_LEAVE_QUOTA_DEFAULTS).toEqual({
      leave_quota_cl: 0,
      leave_quota_sl: 0,
      leave_quota_el: 0,
    });
  });

  it("allows bank/UPI updates and blocks restricted admin fields in My HR self-service", () => {
    expect(
      parseMyHrBankProfilePatch({
        bank_account_no: "555000111222",
        bank_ifsc: "hdfc0000111",
        upi_id: "staff@okhdfc",
      }),
    ).toEqual({
      bank_account_number: "555000111222",
      ifsc_code: "HDFC0000111",
      upi_id: "staff@okhdfc",
    });

    expect(() =>
      parseMyHrBankProfilePatch({ bank_account_no: "5550", monthly_salary: 99000 }),
    ).toThrow(/Unauthorized/);
  });

  it("validates self_kiosk GPS distance when geofence_required=true and bypasses when false", () => {
    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: true,
        gps: { lat: 17.4, lng: 78.4, distanceMeters: 420, verified: false },
        method: "self_kiosk",
      }),
    ).toThrow(/Outside property geo-fence/);

    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: true,
        gps: null,
        method: "self_kiosk",
      }),
    ).toThrow(/GPS location required/);

    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: false,
        gps: { lat: 17.4, lng: 78.4, distanceMeters: 1200, verified: false },
        method: "self_kiosk",
      }),
    ).not.toThrow();
  });

  it("calculates capped PF ECR (15,000 ceiling) and ESI Statement (0.75% / 3.25%)", () => {
    const highPayStaff = mkStaff({
      id: "s-pf",
      name: "Suresh",
      employee_code: "UAN1001",
      monthly_salary: 22000,
      basic_salary: 22000,
      pf_enabled: true,
      esi_enabled: true,
    });
    const lowPayStaff = mkStaff({
      id: "s-esi",
      name: "Anita",
      employee_code: "UAN1002",
      monthly_salary: 12000,
      basic_salary: 12000,
      pf_enabled: true,
      esi_enabled: true,
    });

    const c1 = computeSalaryV2({ staff: highPayStaff, month: "2026-12", basis: "30", attendance: [] });
    const c2 = computeSalaryV2({ staff: lowPayStaff, month: "2026-12", basis: "30", attendance: [] });
    const staffMap = new Map([
      [highPayStaff.id, highPayStaff],
      [lowPayStaff.id, lowPayStaff],
    ]);

    const pfRows = buildPfEcrRows({ computedRows: [c1, c2], staffById: staffMap });
    expect(pfRows).toHaveLength(2);
    expect(pfRows[0]["EPF Wages (Capped at 15000)"]).toBe(15000);
    expect(pfRows[0]["EPS Wages"]).toBe(15000);
    expect(pfRows[0]["EDLI Wages"]).toBe(15000);
    expect(pfRows[0]["EE Share (12%)"]).toBe(1800);
    expect(pfRows[0]["EPS Contribution (8.33%)"]).toBe(1250);
    expect(pfRows[0]["ER Share (3.67%)"]).toBe(550);

    expect(pfRows[1]["EPF Wages (Capped at 15000)"]).toBe(12000);
    expect(pfRows[1]["EE Share (12%)"]).toBe(1440);

    const esiRows = buildEsiStatementRows({ computedRows: [c1, c2], staffById: staffMap });
    expect(esiRows).toHaveLength(2);
    expect(esiRows[1]["Total Wages"]).toBe(12000);
    expect(esiRows[1]["Employee Contribution (0.75%)"]).toBe(90);
    expect(esiRows[1]["Employer Contribution (3.25%)"]).toBe(390);
  });

  it("serializes offline kiosk punches to localStorage and flushes FIFO on reconnect", async () => {
    const mem = createMemoryStorage();
    enqueueOfflineKioskPunch(
      {
        staffId: "s-1",
        staffName: "Ramesh",
        dateYmd: "2026-12-11",
        timeHHMM: "09:05:00",
        method: "kiosk_face",
        action: "in",
      },
      mem,
    );
    enqueueOfflineKioskPunch(
      {
        staffId: "s-2",
        staffName: "Sita",
        dateYmd: "2026-12-11",
        timeHHMM: "09:10:00",
        method: "kiosk_face",
        action: "in",
      },
      mem,
    );

    expect(mem.getItem(OFFLINE_KIOSK_QUEUE_KEY)).toBeTruthy();
    expect(readOfflineKioskPunches(mem)).toHaveLength(2);

    // Partial failure on 2nd item stops flush cleanly preserving remaining item
    let calls = 0;
    const partial = await flushOfflineKioskPunches(async () => {
      calls += 1;
      if (calls === 2) throw new Error("Failed to fetch");
    }, mem);
    expect(partial).toEqual({ syncedCount: 1, remainingCount: 1 });
    expect(readOfflineKioskPunches(mem)[0].staffId).toBe("s-2");

    // Full recovery clears queue
    const flushed = await flushOfflineKioskPunches(async () => {}, mem);
    expect(flushed).toEqual({ syncedCount: 1, remainingCount: 0 });
    expect(readOfflineKioskPunches(mem)).toEqual([]);
    expect(mem.getItem(OFFLINE_KIOSK_QUEUE_KEY)).toBeNull();
  });

  it("aggregates Staff Analytics by department, late minutes, OT & advances", () => {
    const s1 = mkStaff({ id: "s1", name: "FO One", department: "Front Office", monthly_salary: 15000 });
    const s2 = mkStaff({ id: "s2", name: "HK One", department: "Housekeeping", monthly_salary: 12000 });
    const att: AttendanceRow[] = [
      {
        id: "a1",
        user_id: "u1",
        staff_id: "s1",
        date: "2026-12-01",
        status: "Present",
        check_in_time: "09:20:00",
        check_out_time: "18:00:00",
        shift_id: null,
        late_minutes: 20,
        early_out_minutes: 0,
        overtime_minutes: 120,
        overtime_approved: true,
        late_fine_amount: 0,
        punch_method: "kiosk_face",
        selfie_path: null,
        punch_lat: null,
        punch_lng: null,
        geo_verified: true,
        face_distance: null,
        notes: null,
        created_at: "",
        updated_at: "",
      },
    ];

    const analytics = computeHrmsAnalytics({
      month: "2026-12",
      staff: [s1, s2],
      attendance: att,
      payments: [],
      advances: [
        {
          id: "adv-1",
          staff_id: "s1",
          advance_date: "2026-12-05",
          amount: 4000,
          recovered_amount: 1000,
          recovery_history: [],
          payment_mode: "Cash",
          cash_tx_id: null,
          recovered_in_month: null,
          notes: null,
          created_at: "",
        },
      ],
      leaveRequests: [],
      shifts: [],
    });

    expect(analytics.activeStaffCount).toBe(2);
    expect(analytics.totalLateMinutes).toBe(20);
    expect(analytics.totalOvertimeHours).toBe(2);
    expect(analytics.departments.map((d) => d.department)).toContain("Front Office");
    expect(analytics.departments.map((d) => d.department)).toContain("Housekeeping");
    expect(analytics.advancesSummary.issuedThisMonth).toBe(4000);
    expect(analytics.advancesSummary.remainingBalance).toBe(3000);
  });

  it("redirects legacy /staff route and replaces dormant /reporting/staff stub", () => {
    const legacySrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff.tsx"),
      "utf8",
    );
    expect(legacySrc).toContain('throw redirect({ to: "/staff-management/master" })');

    const reportingSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/reporting.staff.tsx"),
      "utf8",
    );
    expect(reportingSrc).toContain("computeHrmsAnalytics");
    expect(reportingSrc).toContain("Attendance Rate");
    expect(reportingSrc).toContain("Department Breakdown");
  });
});
