/**
 * Pure Payroll, Shift, Week-Off, Statutory & Advance Allocation Engine.
 * Zero DOM / database imports so it runs identically in browser, SSR, and Vitest.
 */

export type PayType = "monthly" | "daily" | "hourly";
export type LateFineType = "none" | "per_occurrence" | "per_minute";
export type LeaveType = "CL" | "SL" | "EL" | "LWP";

export interface ShiftRule {
  id: string;
  name: string;
  start_time: string; // HH:MM or HH:MM:SS
  end_time: string;
  is_overnight: boolean;
  grace_minutes: number;
  half_day_threshold_minutes: number;
  late_fine_type: LateFineType;
  late_fine_amount: number;
  overtime_multiplier: number;
  overtime_grace_minutes: number;
}

export interface StaffPayProfile {
  id: string;
  name: string;
  pay_type?: PayType | string | null;
  basic_salary?: number | null;
  monthly_salary?: number | null;
  daily_rate?: number | null;
  hourly_rate?: number | null;
  hra_amount?: number | null;
  other_allowance?: number | null;
  default_shift_id?: string | null;
  weekly_off_days?: number[] | null;
  alternate_week_off?: boolean | null;
  pf_enabled?: boolean | null;
  pf_employee_pct?: number | null;
  pf_employer_pct?: number | null;
  esi_enabled?: boolean | null;
  esi_employee_pct?: number | null;
  esi_employer_pct?: number | null;
  pt_amount?: number | null;
  tds_amount?: number | null;
}

export interface AttendanceEvalInput {
  date: string;
  status: "Present" | "Absent" | "HalfDay" | "Leave";
  check_in_time?: string | null;
  check_out_time?: string | null;
  shift_id?: string | null;
  late_minutes?: number;
  overtime_minutes?: number;
  overtime_approved?: boolean;
  late_fine_amount?: number;
}

export interface LeaveRecordInput {
  staff_id: string;
  leave_type: LeaveType | string;
  from_date: string;
  to_date: string;
  status: string;
}

export interface AdvanceAllocationInput {
  id: string;
  advance_date: string;
  amount: number;
  recovered_amount?: number | null;
  recovered_in_month?: string | null;
  recovery_history?: Array<{ month: string; amount: number; payment_id?: string | null; recovered_at?: string }> | null;
}

export interface AdvanceAllocationResult {
  id: string;
  appliedAmount: number;
  newRecoveredAmount: number;
  fullyRecovered: boolean;
  recoveredInMonth: string | null;
  recoveryHistory: Array<{ month: string; amount: number; payment_id?: string | null; recovered_at?: string }>;
}

export interface PunchEvaluation {
  lateMinutes: number;
  earlyOutMinutes: number;
  workedMinutes: number;
  overtimeMinutes: number;
  lateFineAmount: number;
  suggestedStatus: "Present" | "HalfDay";
}

export interface ComputedSalaryV2 {
  staff_id: string;
  name: string;
  pay_type: PayType;
  monthly_salary: number;
  per_day: number;
  effective_hourly_rate: number;
  present_days: number;
  absent_days: number;
  halfday_count: number;
  leave_days: number;
  paid_leave_days: number;
  lwp_days: number;
  week_off_days: number;
  basic_component: number;
  hra_component: number;
  allowance_component: number;
  base_pay: number;
  overtime_hours: number;
  overtime_pay: number;
  bonus: number;
  incentives: number;
  gross: number;
  absent_deduction: number;
  halfday_deduction: number;
  late_fine_deduction: number;
  pf_deduction: number;
  esi_deduction: number;
  pt_deduction: number;
  tds_deduction: number;
  advance_recovery: number;
  other_deductions: number;
  total_deductions: number;
  net: number;
  unrecovered_advance_total: number;
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function parseTimeMinutes(timeStr?: string | null): number | null {
  if (!timeStr) return null;
  const parts = String(timeStr).trim().split(":");
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function shiftDurationMinutes(shift: Pick<ShiftRule, "start_time" | "end_time" | "is_overnight">): number {
  const start = parseTimeMinutes(shift.start_time);
  const end = parseTimeMinutes(shift.end_time);
  if (start === null || end === null) return 480;
  let diff = end - start;
  if (shift.is_overnight || diff <= 0) diff += 24 * 60;
  return Math.max(60, diff);
}

/**
 * Evaluate a punch-in / punch-out pair against a shift definition.
 * Properly handles overnight shifts crossing midnight (e.g., 22:00 -> 07:00).
 */
export function evaluatePunchAgainstShift(opts: {
  checkInTime?: string | null;
  checkOutTime?: string | null;
  shift?: ShiftRule | null;
}): PunchEvaluation {
  const { checkInTime, checkOutTime, shift } = opts;
  const inMin = parseTimeMinutes(checkInTime);
  const outMin = parseTimeMinutes(checkOutTime);

  if (!shift || inMin === null) {
    return {
      lateMinutes: 0,
      earlyOutMinutes: 0,
      workedMinutes: inMin !== null && outMin !== null ? (outMin >= inMin ? outMin - inMin : outMin + 1440 - inMin) : 0,
      overtimeMinutes: 0,
      lateFineAmount: 0,
      suggestedStatus: "Present",
    };
  }

  const shiftStart = parseTimeMinutes(shift.start_time) ?? 540;
  let shiftEnd = parseTimeMinutes(shift.end_time) ?? 1080;
  const overnight = shift.is_overnight || shiftEnd <= shiftStart;
  if (overnight) shiftEnd += 1440;

  // Normalize punch-in relative to shift window (early morning punch for night shift or late evening)
  let normIn = inMin;
  if (overnight && inMin < shiftStart - 360) {
    normIn += 1440;
  }

  const rawLate = Math.max(0, normIn - shiftStart);
  const lateMinutes = rawLate > (shift.grace_minutes ?? 0) ? rawLate : 0;

  let lateFineAmount = 0;
  if (lateMinutes > 0 && (shift.late_fine_amount ?? 0) > 0) {
    if (shift.late_fine_type === "per_occurrence") {
      lateFineAmount = round2(shift.late_fine_amount);
    } else if (shift.late_fine_type === "per_minute") {
      lateFineAmount = round2(lateMinutes * shift.late_fine_amount);
    }
  }

  let workedMinutes = 0;
  let earlyOutMinutes = 0;
  let overtimeMinutes = 0;
  let suggestedStatus: "Present" | "HalfDay" = "Present";

  if (outMin !== null) {
    let normOut = outMin;
    if (normOut < normIn) normOut += 1440;
    workedMinutes = Math.max(0, normOut - normIn);

    if (normOut < shiftEnd) {
      earlyOutMinutes = shiftEnd - normOut;
    }

    const scheduledDuration = shiftEnd - shiftStart;
    const rawOt = Math.max(0, workedMinutes - scheduledDuration);
    if (rawOt > (shift.overtime_grace_minutes ?? 30)) {
      overtimeMinutes = rawOt;
    }

    if (workedMinutes > 0 && workedMinutes < (shift.half_day_threshold_minutes ?? 240)) {
      suggestedStatus = "HalfDay";
    }
  }

  return {
    lateMinutes,
    earlyOutMinutes,
    workedMinutes,
    overtimeMinutes,
    lateFineAmount,
    suggestedStatus,
  };
}

/**
 * Determine whether a YYYY-MM-DD date is a scheduled weekly off for a staff member.
 */
export function isScheduledWeekOff(
  dateYmd: string,
  weeklyOffDays: readonly number[] | null | undefined = [0],
  alternateWeekOff = false,
): boolean {
  const [y, m, d] = dateYmd.split("-").map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const days = weeklyOffDays && weeklyOffDays.length > 0 ? weeklyOffDays : [];
  if (days.includes(dow)) return true;
  if (alternateWeekOff && dow === 6) {
    const nthSat = Math.ceil(d / 7);
    return nthSat === 2 || nthSat === 4;
  }
  return false;
}

export function daysInMonthPure(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

export function enumerateMonthDates(month: string): string[] {
  const total = daysInMonthPure(month);
  return Array.from({ length: total }, (_, idx) => `${month}-${String(idx + 1).padStart(2, "0")}`);
}

export function remainingAdvanceBalance(a: Pick<AdvanceAllocationInput, "amount" | "recovered_amount" | "recovered_in_month">): number {
  const total = Number(a.amount || 0);
  const rec = a.recovered_amount !== undefined && a.recovered_amount !== null
    ? Number(a.recovered_amount)
    : (a.recovered_in_month ? total : 0);
  return round2(Math.max(0, total - rec));
}

/**
 * Chronological FIFO partial recovery allocator across multiple salary advances.
 */
export function allocateAdvanceRecoveries(
  advances: AdvanceAllocationInput[],
  recoverAmount: number,
  month: string,
  paymentId?: string | null,
  recoveredAt = new Date().toISOString(),
): AdvanceAllocationResult[] {
  let remainingToRecover = round2(Math.max(0, recoverAmount));
  if (remainingToRecover <= 0) return [];

  const sorted = [...advances].sort((a, b) => a.advance_date.localeCompare(b.advance_date));
  const results: AdvanceAllocationResult[] = [];

  for (const adv of sorted) {
    if (remainingToRecover <= 0) break;
    const balance = remainingAdvanceBalance(adv);
    if (balance <= 0) continue;

    const apply = round2(Math.min(balance, remainingToRecover));
    const prevRec = round2(Number(adv.recovered_amount ?? (adv.recovered_in_month ? adv.amount : 0)));
    const newRecovered = round2(prevRec + apply);
    const fullyRecovered = newRecovered >= round2(Number(adv.amount)) - 0.01;
    const prevHistory = Array.isArray(adv.recovery_history) ? adv.recovery_history : [];

    results.push({
      id: adv.id,
      appliedAmount: apply,
      newRecoveredAmount: fullyRecovered ? round2(Number(adv.amount)) : newRecovered,
      fullyRecovered,
      recoveredInMonth: fullyRecovered ? month : null,
      recoveryHistory: [
        ...prevHistory,
        { month, amount: apply, payment_id: paymentId ?? null, recovered_at: recoveredAt },
      ],
    });

    remainingToRecover = round2(remainingToRecover - apply);
  }

  return results;
}

/**
 * Haversine distance in meters between two GPS coordinates.
 */
export function haversineDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeSalaryV2(opts: {
  staff: StaffPayProfile;
  month: string;
  basis: "30" | "calendar";
  attendance: AttendanceEvalInput[];
  shiftsById?: Map<string, ShiftRule>;
  approvedLeaves?: LeaveRecordInput[];
  unrecoveredAdvanceTotal: number;
  existing?: {
    bonus?: number | null;
    incentives?: number | null;
    other_deductions?: number | null;
    advance_recovery?: number | null;
  } | null;
}): ComputedSalaryV2 {
  const {
    staff,
    month,
    basis,
    attendance,
    shiftsById = new Map(),
    approvedLeaves = [],
    unrecoveredAdvanceTotal,
    existing,
  } = opts;

  const payType: PayType =
    staff.pay_type === "daily" || staff.pay_type === "hourly" ? staff.pay_type : "monthly";

  const basicConfigured = Number(staff.basic_salary ?? 0);
  const hraConfigured = Number(staff.hra_amount ?? 0);
  const allowanceConfigured = Number(staff.other_allowance ?? 0);
  const monthlyConfigured = Number(staff.monthly_salary ?? 0);
  const monthly = monthlyConfigured > 0
    ? monthlyConfigured
    : round2(basicConfigured + hraConfigured + allowanceConfigured);

  const denom = basis === "30" ? 30 : daysInMonthPure(month);
  const perDayMonthly = denom > 0 ? monthly / denom : 0;
  const dailyRate = Number(staff.daily_rate ?? 0) > 0 ? Number(staff.daily_rate) : perDayMonthly;
  const defaultShift = staff.default_shift_id ? shiftsById.get(staff.default_shift_id) : undefined;
  const shiftHours = defaultShift ? shiftDurationMinutes(defaultShift) / 60 : 8;
  const hourlyRate = Number(staff.hourly_rate ?? 0) > 0
    ? Number(staff.hourly_rate)
    : (dailyRate / Math.max(1, shiftHours));

  const attByDate = new Map(attendance.map((a) => [a.date, a]));
  const monthDates = enumerateMonthDates(month);

  let present_days = 0;
  let absent_days = 0;
  let halfday_count = 0;
  let leave_days = 0;
  let paid_leave_days = 0;
  let lwp_days = 0;
  let week_off_days = 0;
  let late_fine_deduction = 0;
  let overtime_hours = 0;
  let overtime_pay = 0;
  let regular_hours = 0;

  for (const dstr of monthDates) {
    const rec = attByDate.get(dstr);
    const weekOff = isScheduledWeekOff(dstr, staff.weekly_off_days, !!staff.alternate_week_off);
    const approvedLeave = approvedLeaves.find(
      (l) => l.status === "Approved" && dstr >= l.from_date && dstr <= l.to_date,
    );

    if (!rec) {
      if (weekOff) {
        week_off_days++;
      } else if (approvedLeave) {
        leave_days++;
        if (approvedLeave.leave_type === "LWP") lwp_days++;
        else paid_leave_days++;
      }
      continue;
    }

    if (rec.status === "Present") {
      present_days++;
      const rowShift = (rec.shift_id ? shiftsById.get(rec.shift_id) : undefined) ?? defaultShift;
      const evalPunch = evaluatePunchAgainstShift({
        checkInTime: rec.check_in_time,
        checkOutTime: rec.check_out_time,
        shift: rowShift,
      });
      const workedHrs = evalPunch.workedMinutes > 0 ? evalPunch.workedMinutes / 60 : shiftHours;
      const otMins = rec.overtime_minutes ?? evalPunch.overtimeMinutes;
      const regularHrs = Math.max(0, workedHrs - (rec.overtime_approved ? otMins / 60 : 0));
      regular_hours += regularHrs;
    } else if (rec.status === "HalfDay") {
      halfday_count++;
      regular_hours += shiftHours * 0.5;
    } else if (rec.status === "Absent") {
      // Scheduled week-off never penalizes even if accidentally left Absent unless explicitly needed;
      // normal working day Absent counts toward absent_days.
      if (weekOff) week_off_days++;
      else absent_days++;
    } else if (rec.status === "Leave") {
      leave_days++;
      if (approvedLeave?.leave_type === "LWP") lwp_days++;
      else paid_leave_days++;
    }

    late_fine_deduction += Number(rec.late_fine_amount ?? 0);

    if (rec.overtime_approved && (rec.overtime_minutes ?? 0) > 0) {
      const hrs = Number(rec.overtime_minutes) / 60;
      const rowShift = (rec.shift_id ? shiftsById.get(rec.shift_id) : undefined) ?? defaultShift;
      const mult = Number(rowShift?.overtime_multiplier ?? 1.5);
      overtime_hours += hrs;
      overtime_pay += hrs * hourlyRate * mult;
    }
  }

  overtime_hours = round2(overtime_hours);
  overtime_pay = round2(overtime_pay);
  late_fine_deduction = round2(late_fine_deduction);

  let base_pay = 0;
  let absent_deduction = 0;
  let halfday_deduction = 0;
  let per_day = perDayMonthly;

  if (payType === "monthly") {
    base_pay = monthly;
    absent_deduction = round2(perDayMonthly * (absent_days + lwp_days));
    halfday_deduction = round2(perDayMonthly * 0.5 * halfday_count);
  } else if (payType === "daily") {
    per_day = dailyRate;
    base_pay = round2((present_days + paid_leave_days + 0.5 * halfday_count) * dailyRate);
  } else {
    per_day = dailyRate;
    base_pay = round2(regular_hours * hourlyRate + paid_leave_days * dailyRate);
  }

  // Split components proportionally if configured; else full base_pay = basic
  const basic_component = basicConfigured > 0 ? round2(basicConfigured) : round2(base_pay);
  const hra_component = round2(hraConfigured);
  const allowance_component = round2(allowanceConfigured);

  const bonus = round2(Number(existing?.bonus ?? 0));
  const incentives = round2(Number(existing?.incentives ?? 0));
  const other_deductions = round2(Number(existing?.other_deductions ?? 0));
  const advance_recovery = round2(Number(existing?.advance_recovery ?? 0));

  const gross = round2(base_pay + overtime_pay + bonus + incentives);

  // Statutory calculations on earned gross / basic
  const earnedRatio = monthly > 0
    ? Math.max(0, Math.min(1, (base_pay - absent_deduction - halfday_deduction) / monthly))
    : 1;
  const pfBase = round2(basic_component * earnedRatio);
  const pf_deduction = staff.pf_enabled
    ? round2(pfBase * (Number(staff.pf_employee_pct ?? 12) / 100))
    : 0;
  const esiBase = Math.max(0, gross - absent_deduction - halfday_deduction);
  const esi_deduction = staff.esi_enabled
    ? round2(esiBase * (Number(staff.esi_employee_pct ?? 0.75) / 100))
    : 0;
  const pt_deduction = round2(Number(staff.pt_amount ?? 0));
  const tds_deduction = round2(Number(staff.tds_amount ?? 0));

  const total_deductions = round2(
    absent_deduction +
    halfday_deduction +
    late_fine_deduction +
    pf_deduction +
    esi_deduction +
    pt_deduction +
    tds_deduction +
    advance_recovery +
    other_deductions,
  );
  const net = round2(gross - total_deductions);

  return {
    staff_id: staff.id,
    name: staff.name,
    pay_type: payType,
    monthly_salary: round2(monthly),
    per_day: round2(per_day),
    effective_hourly_rate: round2(hourlyRate),
    present_days,
    absent_days,
    halfday_count,
    leave_days,
    paid_leave_days,
    lwp_days,
    week_off_days,
    basic_component,
    hra_component,
    allowance_component,
    base_pay,
    overtime_hours,
    overtime_pay,
    bonus,
    incentives,
    gross,
    absent_deduction,
    halfday_deduction,
    late_fine_deduction,
    pf_deduction,
    esi_deduction,
    pt_deduction,
    tds_deduction,
    advance_recovery,
    other_deductions,
    total_deductions,
    net,
    unrecovered_advance_total: round2(unrecoveredAdvanceTotal),
  };
}
