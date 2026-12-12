/**
 * Pure HRMS Analytics & Indian Statutory Compliance (PF ECR / ESI) builders.
 */
import {
  computeSalaryV2,
  daysInMonthPure,
  isScheduledWeekOff,
  remainingAdvanceBalance,
  round2,
  type ComputedSalaryV2,
} from "@/lib/payroll-engine";
import type {
  AdvanceRow,
  AttendanceRow,
  SalaryPaymentRow,
  StaffHrRow,
  StaffLeaveRequestRow,
  StaffShiftRow,
} from "@/lib/staff-hr-api";

export interface PfEcrCsvRow {
  "Member ID / UAN": string;
  "Member Name": string;
  "Gross Wages": number;
  "EPF Wages (Capped at 15000)": number;
  "EPS Wages": number;
  "EDLI Wages": number;
  "EE Share (12%)": number;
  "EPS Contribution (8.33%)": number;
  "ER Share (3.67%)": number;
}

export interface EsiStatementCsvRow {
  "IP Number (ESI No)": string;
  "IP Name": string;
  "Days Worked": number;
  "Total Wages": number;
  "Employee Contribution (0.75%)": number;
  "Employer Contribution (3.25%)": number;
}

export function buildPfEcrRows(opts: {
  computedRows: ComputedSalaryV2[];
  staffById: Map<string, StaffHrRow>;
}): PfEcrCsvRow[] {
  const rows: PfEcrCsvRow[] = [];
  for (const r of opts.computedRows) {
    const st = opts.staffById.get(r.staff_id);
    if (!st?.pf_enabled && !(r.pf_deduction > 0)) continue;

    const earnedGross = Math.max(0, r.gross - r.absent_deduction - r.halfday_deduction);
    const eePct = Number(st?.pf_employee_pct ?? 12) || 12;
    const derivedPfWages =
      r.pf_deduction > 0
        ? Math.round(r.pf_deduction / (eePct / 100))
        : Math.round(r.basic_component > 0 ? Math.min(r.basic_component, earnedGross) : earnedGross);

    const epfWages = Math.min(15000, Math.max(0, derivedPfWages));
    const epsWages = epfWages;
    const edliWages = epfWages;
    const eeShare = Math.round(epfWages * 0.12);
    const epsContribution = Math.round(epsWages * 0.0833);
    const erShare = Math.max(0, eeShare - epsContribution);

    rows.push({
      "Member ID / UAN": st?.employee_code?.trim() || r.staff_id.slice(0, 8),
      "Member Name": r.name,
      "Gross Wages": Math.round(r.gross),
      "EPF Wages (Capped at 15000)": epfWages,
      "EPS Wages": epsWages,
      "EDLI Wages": edliWages,
      "EE Share (12%)": eeShare,
      "EPS Contribution (8.33%)": epsContribution,
      "ER Share (3.67%)": erShare,
    });
  }
  return rows;
}

export function buildEsiStatementRows(opts: {
  computedRows: ComputedSalaryV2[];
  staffById: Map<string, StaffHrRow>;
}): EsiStatementCsvRow[] {
  const rows: EsiStatementCsvRow[] = [];
  for (const r of opts.computedRows) {
    const st = opts.staffById.get(r.staff_id);
    if (!st?.esi_enabled && !(r.esi_deduction > 0)) continue;

    const daysWorked = round2(
      r.present_days + r.paid_leave_days + 0.5 * r.halfday_count + r.week_off_days,
    );
    const totalWages = Math.max(0, Math.round(r.gross - r.absent_deduction - r.halfday_deduction));
    const eeRate = Number(st?.esi_employee_pct ?? 0.75) / 100;
    const erRate = Number(st?.esi_employer_pct ?? 3.25) / 100;

    rows.push({
      "IP Number (ESI No)": st?.employee_code?.trim() || r.staff_id.slice(0, 8),
      "IP Name": r.name,
      "Days Worked": daysWorked,
      "Total Wages": totalWages,
      "Employee Contribution (0.75%)": round2(totalWages * eeRate),
      "Employer Contribution (3.25%)": round2(totalWages * erRate),
    });
  }
  return rows;
}

export interface DepartmentAnalyticsRow {
  department: string;
  staffCount: number;
  presentPct: number;
  totalDeductions: number;
  netPayout: number;
}

export interface HrmsAnalyticsSummary {
  activeStaffCount: number;
  attendanceRatePct: number;
  totalLateMinutes: number;
  totalOvertimeHours: number;
  totalOvertimeCost: number;
  totalGrossPayroll: number;
  totalNetPayroll: number;
  totalPaidPayroll: number;
  departments: DepartmentAnalyticsRow[];
  advancesSummary: {
    issuedThisMonth: number;
    recoveredInPayroll: number;
    remainingBalance: number;
  };
}

export function computeHrmsAnalytics(opts: {
  month: string;
  staff: StaffHrRow[];
  attendance: AttendanceRow[];
  payments: SalaryPaymentRow[];
  advances: AdvanceRow[];
  leaveRequests: StaffLeaveRequestRow[];
  shifts: StaffShiftRow[];
  basis?: "30" | "calendar";
}): HrmsAnalyticsSummary {
  const { month, staff, attendance, payments, advances, leaveRequests, shifts, basis = "30" } = opts;
  const activeStaff = staff.filter((s) => s.active !== false);
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const paymentByStaffId = new Map(payments.map((p) => [p.staff_id, p]));
  const monthDays = daysInMonthPure(month);

  let expectedWorkingDaysTotal = 0;
  let presentCreditsTotal = 0;
  let totalOvertimeHours = 0;
  let totalOvertimeCost = 0;
  let totalGrossPayroll = 0;
  let totalNetPayroll = 0;
  let totalPaidPayroll = 0;
  let recoveredInPayroll = 0;

  const deptMap = new Map<
    string,
    { staffCount: number; expectedDays: number; presentCredits: number; totalDeductions: number; netPayout: number }
  >();

  for (const s of activeStaff) {
    const stAtt = attendance.filter((a) => a.staff_id === s.id);
    const stLeaves = leaveRequests.filter((l) => l.staff_id === s.id && l.status === "Approved");
    const unrec = advances
      .filter((a) => a.staff_id === s.id)
      .reduce((sum, a) => sum + remainingAdvanceBalance(a), 0);
    const existing = paymentByStaffId.get(s.id);
    const shift = s.default_shift_id ? shiftById.get(s.default_shift_id) : undefined;

    const comp = computeSalaryV2({
      staff: s,
      month,
      basis,
      attendance: stAtt,
      approvedLeaves: stLeaves,
      shiftsById: shiftById,
      unrecoveredAdvanceTotal: unrec,
      existing,
    });

    const expectedDays = Math.max(1, monthDays - comp.week_off_days);
    const presentCredits = round2(comp.present_days + comp.paid_leave_days + 0.5 * comp.halfday_count);

    expectedWorkingDaysTotal += expectedDays;
    presentCreditsTotal += presentCredits;
    totalOvertimeHours = round2(totalOvertimeHours + comp.overtime_hours);
    totalOvertimeCost = round2(totalOvertimeCost + comp.overtime_pay);
    totalGrossPayroll = round2(totalGrossPayroll + comp.gross);
    totalNetPayroll = round2(totalNetPayroll + comp.net);
    totalPaidPayroll = round2(totalPaidPayroll + Number(existing?.paid_amount ?? 0));
    recoveredInPayroll = round2(recoveredInPayroll + comp.advance_recovery);

    const dept = s.department?.trim() || "General";
    const prev = deptMap.get(dept) ?? {
      staffCount: 0,
      expectedDays: 0,
      presentCredits: 0,
      totalDeductions: 0,
      netPayout: 0,
    };
    prev.staffCount += 1;
    prev.expectedDays += expectedDays;
    prev.presentCredits += presentCredits;
    prev.totalDeductions = round2(prev.totalDeductions + comp.total_deductions);
    prev.netPayout = round2(prev.netPayout + comp.net);
    deptMap.set(dept, prev);
  }

  const attendanceRatePct =
    expectedWorkingDaysTotal > 0
      ? Math.min(100, round2((presentCreditsTotal / expectedWorkingDaysTotal) * 100))
      : 0;

  const totalLateMinutes = attendance.reduce((sum, a) => sum + Number(a.late_minutes || 0), 0);

  const departments: DepartmentAnalyticsRow[] = Array.from(deptMap.entries())
    .map(([department, d]) => ({
      department,
      staffCount: d.staffCount,
      presentPct: d.expectedDays > 0 ? Math.min(100, round2((d.presentCredits / d.expectedDays) * 100)) : 0,
      totalDeductions: d.totalDeductions,
      netPayout: d.netPayout,
    }))
    .sort((a, b) => b.netPayout - a.netPayout);

  const issuedThisMonth = round2(
    advances
      .filter((a) => (a.advance_date ?? "").slice(0, 7) === month)
      .reduce((sum, a) => sum + Number(a.amount || 0), 0),
  );
  const remainingBalance = round2(
    advances.reduce((sum, a) => sum + remainingAdvanceBalance(a), 0),
  );

  return {
    activeStaffCount: activeStaff.length,
    attendanceRatePct,
    totalLateMinutes,
    totalOvertimeHours,
    totalOvertimeCost,
    totalGrossPayroll,
    totalNetPayroll,
    totalPaidPayroll,
    departments,
    advancesSummary: {
      issuedThisMonth,
      recoveredInPayroll,
      remainingBalance,
    },
  };
}

export interface StaffLiveBalance {
  presentDays: number;
  halfDayCount: number;
  absentDays: number;
  weekOffDays: number;
  paidLeaveDays: number;
  outstandingAdvance: number;
  netSalary: number;
  paidAmount: number;
  netPendingSalary: number;
}

/**
 * Computes current-month Attendance summary (P / HD / AB), outstanding advance balance,
 * and net pending salary for each staff member rendered in Staff Master.
 */
export function computeStaffMasterLiveBalances(opts: {
  staff: StaffHrRow[];
  month: string;
  attendance: AttendanceRow[];
  advances: AdvanceRow[];
  payments: SalaryPaymentRow[];
  leaveRequests: StaffLeaveRequestRow[];
  shifts: StaffShiftRow[];
  basis?: "30" | "calendar";
}): Map<string, StaffLiveBalance> {
  const { staff, month, attendance, advances, payments, leaveRequests, shifts, basis = "30" } = opts;
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const paymentByStaffId = new Map(payments.map((p) => [p.staff_id, p]));
  const out = new Map<string, StaffLiveBalance>();

  for (const s of staff) {
    const stAtt = attendance.filter((a) => a.staff_id === s.id);
    const stLeaves = leaveRequests.filter((l) => l.staff_id === s.id && l.status === "Approved");
    const outstandingAdvance = round2(
      advances
        .filter((a) => a.staff_id === s.id)
        .reduce((sum, a) => sum + remainingAdvanceBalance(a), 0),
    );
    const existing = paymentByStaffId.get(s.id);
    const comp = computeSalaryV2({
      staff: s,
      month,
      basis,
      attendance: stAtt,
      approvedLeaves: stLeaves,
      shiftsById: shiftById,
      unrecoveredAdvanceTotal: outstandingAdvance,
      existing,
    });
    const paidAmount = round2(Number(existing?.paid_amount ?? 0));
    const netPendingSalary = Math.max(0, round2(comp.net - paidAmount));

    out.set(s.id, {
      presentDays: comp.present_days,
      halfDayCount: comp.halfday_count,
      absentDays: comp.absent_days,
      weekOffDays: comp.week_off_days,
      paidLeaveDays: comp.paid_leave_days,
      outstandingAdvance,
      netSalary: comp.net,
      paidAmount,
      netPendingSalary,
    });
  }

  return out;
}

export function groupStaffByDepartment(staffList: StaffHrRow[]): Array<[string, StaffHrRow[]]> {
  const map = new Map<string, StaffHrRow[]>();
  for (const s of staffList) {
    const dept = s.department?.trim() || "General";
    const bucket = map.get(dept) ?? [];
    bucket.push(s);
    map.set(dept, bucket);
  }
  return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
}

export type RollcallVisualStatus = "Present" | "HalfDay" | "Absent" | "WeekOff" | "Leave" | null;

export function getRollcallVisualStatus(
  rec: Pick<AttendanceRow, "status" | "notes"> | undefined | null,
  staff: Pick<StaffHrRow, "weekly_off_days" | "alternate_week_off">,
  dateYmd: string,
): RollcallVisualStatus {
  if (rec) {
    if (rec.status === "Leave" && rec.notes?.includes("Week Off")) return "WeekOff";
    return rec.status;
  }
  if (isScheduledWeekOff(dateYmd, staff.weekly_off_days, !!staff.alternate_week_off)) {
    return "WeekOff";
  }
  return null;
}
