import { describe, expect, it } from "vitest";
import {
  allocateAdvanceRecoveries,
  computeSalaryV2,
  evaluatePunchAgainstShift,
  haversineDistanceMeters,
  isScheduledWeekOff,
  remainingAdvanceBalance,
  type ShiftRule,
} from "@/lib/payroll-engine";

const NIGHT_SHIFT: ShiftRule = {
  id: "shift-night",
  name: "Night Audit",
  start_time: "22:00:00",
  end_time: "07:00:00",
  is_overnight: true,
  grace_minutes: 15,
  half_day_threshold_minutes: 240,
  late_fine_type: "per_occurrence",
  late_fine_amount: 100,
  overtime_multiplier: 1.5,
  overtime_grace_minutes: 30,
};

const DAY_SHIFT: ShiftRule = {
  id: "shift-day",
  name: "Morning",
  start_time: "09:00:00",
  end_time: "18:00:00",
  is_overnight: false,
  grace_minutes: 10,
  half_day_threshold_minutes: 240,
  late_fine_type: "per_minute",
  late_fine_amount: 2,
  overtime_multiplier: 1.5,
  overtime_grace_minutes: 30,
};

describe("Shift punch evaluation (standard & overnight)", () => {
  it("evaluates overnight shift crossing midnight accurately without negative duration", () => {
    const res = evaluatePunchAgainstShift({
      checkInTime: "22:20:00", // 20 min late (> 15 min grace)
      checkOutTime: "08:00:00", // worked 9h40m (580m vs 540m shift => 40m OT > 30m grace)
      shift: NIGHT_SHIFT,
    });
    expect(res.lateMinutes).toBe(20);
    expect(res.lateFineAmount).toBe(100);
    expect(res.workedMinutes).toBe(580);
    expect(res.overtimeMinutes).toBe(40);
    expect(res.suggestedStatus).toBe("Present");
  });

  it("ignores late arrival within grace period and flags half-day if short worked", () => {
    const res = evaluatePunchAgainstShift({
      checkInTime: "09:08:00", // within 10 min grace
      checkOutTime: "12:30:00", // 202 mins (< 240 threshold)
      shift: DAY_SHIFT,
    });
    expect(res.lateMinutes).toBe(0);
    expect(res.lateFineAmount).toBe(0);
    expect(res.suggestedStatus).toBe("HalfDay");
  });

  it("calculates per-minute late fines accurately", () => {
    const res = evaluatePunchAgainstShift({
      checkInTime: "09:25:00", // 25 min late > 10 min grace
      checkOutTime: "18:00:00",
      shift: DAY_SHIFT,
    });
    expect(res.lateMinutes).toBe(25);
    expect(res.lateFineAmount).toBe(50);
  });
});

describe("Scheduled week-offs & alternate Saturdays", () => {
  it("recognizes Sunday and 2nd/4th Saturdays", () => {
    // June 2026: 2026-06-07 is Sunday, 2026-06-13 is 2nd Saturday, 2026-06-20 is 3rd Saturday, 2026-06-27 is 4th Saturday
    expect(isScheduledWeekOff("2026-06-07", [0], false)).toBe(true);
    expect(isScheduledWeekOff("2026-06-06", [0], true)).toBe(false); // 1st Sat
    expect(isScheduledWeekOff("2026-06-13", [0], true)).toBe(true);  // 2nd Sat
    expect(isScheduledWeekOff("2026-06-20", [0], true)).toBe(false); // 3rd Sat
    expect(isScheduledWeekOff("2026-06-27", [0], true)).toBe(true);  // 4th Sat
  });
});

describe("Partial FIFO advance recovery across months", () => {
  it("partially recovers older advances first and preserves remaining balances", () => {
    const advances = [
      { id: "a1", advance_date: "2026-04-05", amount: 5000, recovered_amount: 2000, recovery_history: [] },
      { id: "a2", advance_date: "2026-05-10", amount: 4000, recovered_amount: 0, recovery_history: [] },
    ];
    expect(remainingAdvanceBalance(advances[0])).toBe(3000);

    const allocs = allocateAdvanceRecoveries(advances, 4500, "2026-06", "pay-1", "2026-06-30T10:00:00Z");
    expect(allocs).toHaveLength(2);
    expect(allocs[0]).toMatchObject({
      id: "a1",
      appliedAmount: 3000,
      newRecoveredAmount: 5000,
      fullyRecovered: true,
      recoveredInMonth: "2026-06",
    });
    expect(allocs[1]).toMatchObject({
      id: "a2",
      appliedAmount: 1500,
      newRecoveredAmount: 1500,
      fullyRecovered: false,
      recoveredInMonth: null,
    });
  });
});

describe("computeSalaryV2 (monthly, daily, hourly, statutory & overtime)", () => {
  it("computes monthly salary with statutory PF/ESI/PT/TDS, approved OT, late fine, and non-deducted week-off/paid leave", () => {
    const res = computeSalaryV2({
      staff: {
        id: "st-1",
        name: "Ramesh",
        pay_type: "monthly",
        basic_salary: 15000,
        hra_amount: 3000,
        other_allowance: 2000,
        monthly_salary: 20000,
        default_shift_id: "shift-day",
        weekly_off_days: [0],
        pf_enabled: true,
        pf_employee_pct: 12,
        esi_enabled: true,
        esi_employee_pct: 0.75,
        pt_amount: 200,
        tds_amount: 0,
      },
      month: "2026-06",
      basis: "30",
      shiftsById: new Map([["shift-day", DAY_SHIFT]]),
      attendance: [
        { date: "2026-06-01", status: "Present", overtime_minutes: 120, overtime_approved: true, late_fine_amount: 50 },
        { date: "2026-06-02", status: "Present", overtime_minutes: 60, overtime_approved: false }, // unapproved OT ignored
        { date: "2026-06-03", status: "Absent" },
        { date: "2026-06-04", status: "Leave" }, // Paid leave (no LWP record)
        { date: "2026-06-07", status: "Absent" }, // Sunday week-off -> not deducted!
      ],
      approvedLeaves: [
        { staff_id: "st-1", leave_type: "CL", from_date: "2026-06-04", to_date: "2026-06-04", status: "Approved" },
      ],
      unrecoveredAdvanceTotal: 2500,
      existing: { bonus: 500, incentives: 0, other_deductions: 0, advance_recovery: 1000 },
    });

    // Base hourly = (20000 / 30) / 9h = 74.074 -> 2h * 74.074 * 1.5 = 222.22
    expect(res.absent_days).toBe(1);
    expect(res.week_off_days).toBeGreaterThanOrEqual(4);
    expect(res.paid_leave_days).toBe(1);
    expect(res.overtime_hours).toBe(2);
    expect(res.overtime_pay).toBeCloseTo(222.22, 1);
    expect(res.late_fine_deduction).toBe(50);
    expect(res.absent_deduction).toBeCloseTo(666.67, 1);
    expect(res.pf_deduction).toBeGreaterThan(0);
    expect(res.esi_deduction).toBeGreaterThan(0);
    expect(res.pt_deduction).toBe(200);
    expect(res.advance_recovery).toBe(1000);
    expect(res.net).toBeLessThan(res.gross);
  });

  it("computes daily-wage staff strictly from worked + paid leave days", () => {
    const res = computeSalaryV2({
      staff: {
        id: "st-2",
        name: "Sita",
        pay_type: "daily",
        daily_rate: 600,
        weekly_off_days: [0],
      },
      month: "2026-06",
      basis: "30",
      attendance: [
        { date: "2026-06-01", status: "Present" },
        { date: "2026-06-02", status: "Present" },
        { date: "2026-06-03", status: "HalfDay" },
        { date: "2026-06-04", status: "Absent" },
      ],
      unrecoveredAdvanceTotal: 0,
    });
    expect(res.base_pay).toBe(1500); // 2.5 * 600
    expect(res.absent_deduction).toBe(0);
    expect(res.net).toBe(1500);
  });
});

describe("Geo-fence Haversine distance", () => {
  it("computes short distance accurately within hotel radius", () => {
    const d = haversineDistanceMeters(17.686815, 83.218482, 17.687215, 83.218482);
    expect(d).toBeGreaterThan(30);
    expect(d).toBeLessThan(60);
  });
});
