import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeStaffMasterLiveBalances,
  getRollcallVisualStatus,
  groupStaffByDepartment,
} from "@/lib/hrms-analytics-and-statutory";
import {
  enqueueOfflineKioskPunch,
  flushOfflineKioskPunches,
  readOfflineKioskPunches,
  type OfflineStorageLike,
} from "@/lib/kiosk-offline-queue";
import { canAccessHomepageFaceKiosk } from "@/lib/my-hr-helpers";
import { assertSalaryMonthEditable, finalizeSalaryPeriod } from "@/lib/staff-hr-api";
import type { AdvanceRow, AttendanceRow, SalaryPaymentRow, StaffHrRow } from "@/lib/staff-hr-api";

const repoRoot = path.resolve(__dirname, "../..");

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
    name: over.name ?? "Rajesh Sharma",
    mobile: "9876543210",
    active: true,
    employee_code: over.employee_code ?? "EMP01",
    designation: over.designation ?? "Receptionist",
    department: over.department ?? "Front Office",
    date_of_joining: "2026-01-01",
    pay_type: "monthly",
    basic_salary: 15000,
    monthly_salary: 15000,
    daily_rate: null,
    hourly_rate: null,
    hra_amount: 0,
    other_allowance: 0,
    default_shift_id: null,
    weekly_off_days: [0],
    alternate_week_off: false,
    pf_enabled: false,
    pf_employee_pct: 12,
    pf_employer_pct: 12,
    esi_enabled: false,
    esi_employee_pct: 0.75,
    esi_employer_pct: 3.25,
    pt_amount: 0,
    tds_amount: 0,
    bank_account_number: null,
    ifsc_code: null,
    upi_id: null,
    leave_quota_cl: 0,
    leave_quota_sl: 0,
    leave_quota_el: 0,
    face_descriptor: null,
    face_photo_path: null,
    face_enrolled_at: null,
    food_provided: false,
    accommodation_provided: false,
    geofence_required: true,
    available_in_cashbook: true,
    available_in_dues: true,
    available_in_complaints: true,
    created_at: "",
    updated_at: "",
    ...over,
  };
}

function mkAtt(over: Partial<AttendanceRow>): AttendanceRow {
  return {
    id: over.id ?? "a-1",
    user_id: "u-1",
    staff_id: over.staff_id ?? "s-1",
    date: over.date ?? "2026-12-10",
    status: over.status ?? "Present",
    check_in_time: null,
    check_out_time: null,
    shift_id: null,
    late_minutes: 0,
    early_out_minutes: 0,
    overtime_minutes: 0,
    overtime_approved: false,
    late_fine_amount: 0,
    punch_method: "manual",
    selfie_path: null,
    punch_lat: null,
    punch_lng: null,
    geo_verified: false,
    face_distance: null,
    notes: over.notes ?? null,
    created_at: "",
    updated_at: "",
    ...over,
  };
}

describe("HRMS Daily Roll-Call, Live Balances & Live UAT Verification", () => {
  it("groups active staff by department and resolves Roll-Call visual statuses cleanly", () => {
    const s1 = mkStaff({ id: "s1", name: "Anita", department: "Housekeeping" });
    const s2 = mkStaff({ id: "s2", name: "Bala", department: "Front Office" });
    const s3 = mkStaff({ id: "s3", name: "Chetan", department: null });

    const groups = groupStaffByDepartment([s1, s2, s3]);
    expect(groups.map(([d]) => d)).toEqual(["Front Office", "General", "Housekeeping"]);

    // 2026-12-06 is a Sunday -> default scheduled WeekOff
    expect(getRollcallVisualStatus(null, s1, "2026-12-06")).toBe("WeekOff");
    // Weekday unmarked -> null
    expect(getRollcallVisualStatus(null, s1, "2026-12-07")).toBeNull();
    // Explicit compensatory Roll-Call WeekOff on weekday
    expect(
      getRollcallVisualStatus(
        mkAtt({ status: "Leave", notes: "Week Off (Roll-Call)" }),
        s1,
        "2026-12-07",
      ),
    ).toBe("WeekOff");
    expect(getRollcallVisualStatus(mkAtt({ status: "HalfDay" }), s1, "2026-12-07")).toBe("HalfDay");

    const attSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/attendance.tsx"),
      "utf8",
    );
    expect(attSrc).toContain("Daily Roll-Call");
    expect(attSrc).toContain("Monthly Muster");
    expect(attSrc).toContain("recordManualAttendance");
    expect(attSrc).toContain("Mark All Remaining as Present");
    expect(attSrc).toContain("onMutate");
  });

  it("computes Staff Master live attendance summary, outstanding advances, and net pending salary", () => {
    const staff = [
      mkStaff({ id: "s1", name: "Ramesh", monthly_salary: 15000 }),
    ];
    const attendance: AttendanceRow[] = [
      mkAtt({ id: "a1", staff_id: "s1", date: "2026-12-01", status: "Present" }),
      mkAtt({ id: "a2", staff_id: "s1", date: "2026-12-02", status: "HalfDay" }),
      mkAtt({ id: "a3", staff_id: "s1", date: "2026-12-03", status: "Absent" }),
    ];
    const advances: AdvanceRow[] = [
      {
        id: "adv1",
        user_id: "u1",
        staff_id: "s1",
        advance_date: "2026-12-04",
        amount: 5000,
        recovered_amount: 1500,
        recovery_history: [],
        payment_mode: "Cash",
        cash_tx_id: null,
        recovered_in_month: null,
        notes: null,
        created_at: "",
        updated_at: "",
      },
    ];
    const payments: SalaryPaymentRow[] = [
      {
        id: "pay1",
        user_id: "u1",
        staff_id: "s1",
        month: "2026-12",
        salary_period_from: null,
        salary_period_to: null,
        pay_type: "monthly",
        basic_component: 15000,
        hra_component: 0,
        allowance_component: 0,
        overtime_hours: 0,
        overtime_pay: 0,
        working_days_basis: "30",
        present_days: 1,
        absent_days: 1,
        halfday_count: 1,
        leave_days: 0,
        paid_leave_days: 0,
        week_off_days: 0,
        gross: 15000,
        absent_deduction: 500,
        halfday_deduction: 250,
        late_fine_deduction: 0,
        pf_deduction: 0,
        esi_deduction: 0,
        pt_deduction: 0,
        tds_deduction: 0,
        bonus: 0,
        incentives: 0,
        advance_recovery: 0,
        other_deductions: 0,
        net: 14250,
        paid_amount: 4000,
        status: "Partial",
        payment_mode: "UPI",
        cash_tx_id: null,
        paid_at: null,
        payslip_shared_at: null,
        notes: null,
        created_at: "",
        updated_at: "",
      },
    ];

    const map = computeStaffMasterLiveBalances({
      staff,
      month: "2026-12",
      attendance,
      advances,
      payments,
      leaveRequests: [],
      shifts: [],
      basis: "30",
    });

    const bal = map.get("s1")!;
    expect(bal.presentDays).toBe(1);
    expect(bal.halfDayCount).toBe(1);
    expect(bal.absentDays).toBe(1);
    expect(bal.outstandingAdvance).toBe(3500);
    expect(bal.netSalary).toBe(14250);
    expect(bal.paidAmount).toBe(4000);
    expect(bal.netPendingSalary).toBe(10250);

    const masterSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff-management.master.tsx"),
      "utf8",
    );
    expect(masterSrc).toContain("computeStaffMasterLiveBalances");
    expect(masterSrc).toContain("Net Pending");
    expect(masterSrc).toContain("Advance");
  });

  it("persists timestamp & geolocation in offline Kiosk queue and blocks third-party kitchen roles", async () => {
    expect(canAccessHomepageFaceKiosk({ role: "kitchen_staff" })).toBe(false);
    expect(
      canAccessHomepageFaceKiosk({ role: "kitchen", isKitchen: true, activeKitchenType: "third_party" }),
    ).toBe(false);
    expect(
      canAccessHomepageFaceKiosk({ role: "kitchen", isKitchen: true, activeKitchenType: "in_house" }),
    ).toBe(true);

    const mem = createMemoryStorage();
    enqueueOfflineKioskPunch(
      {
        staffId: "s1",
        staffName: "Rajesh",
        dateYmd: "2026-12-12",
        timeHHMM: "08:59:00",
        method: "kiosk_face",
        action: "in",
        lat: 17.4485,
        lng: 78.3908,
        gpsVerified: true,
        distanceMeters: 18,
      },
      mem,
    );

    const queued = readOfflineKioskPunches(mem);
    expect(queued).toHaveLength(1);
    expect(queued[0].queuedAt).toBeTruthy();
    expect(queued[0].lat).toBe(17.4485);
    expect(queued[0].lng).toBe(78.3908);
    expect(queued[0].gpsVerified).toBe(true);

    const retried: number[] = [];
    const res = await flushOfflineKioskPunches(async (item) => {
      retried.push(item.lat ?? 0);
    }, mem);
    expect(res).toEqual({ syncedCount: 1, remainingCount: 0 });
    expect(retried).toEqual([17.4485]);
  });

  it("enforces finalizeSalaryPeriod lock & rejects salary modifications without reopen_reason", () => {
    expect(typeof finalizeSalaryPeriod).toBe("function");

    const lockedMonth = { month: "2026-11", status: "locked" as const, reopen_reason: null };
    expect(() => assertSalaryMonthEditable(lockedMonth)).toThrow(/reopen_reason/);
    expect(() => assertSalaryMonthEditable(lockedMonth, "   ")).toThrow(/reopen_reason/);
    expect(() => assertSalaryMonthEditable(lockedMonth, "OT adjustment approved")).not.toThrow();
    expect(() =>
      assertSalaryMonthEditable({ month: "2026-11", status: "open", reopen_reason: "Correction" }),
    ).not.toThrow();

    const lockSql = fs.readFileSync(
      path.join(repoRoot, "drizzle/migrations/0053_hrms_payroll_month_locks.sql"),
      "utf8",
    );
    expect(lockSql).toContain("trg_guard_salary_payments_payroll_lock");
    expect(lockSql).toContain("trg_guard_staff_attendance_payroll_lock");
  });

  it("redirects legacy /staff route cleanly to /staff-management", () => {
    const staffSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff.tsx"),
      "utf8",
    );
    expect(staffSrc).toContain("redirect");
    expect(staffSrc).toContain("/staff-management/master");
  });
});
