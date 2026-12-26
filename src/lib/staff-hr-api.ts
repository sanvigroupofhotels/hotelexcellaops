import type { Db } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";
import {
  getRawActivePropertyIdSnapshot,
  resolveConcretePropertyId,
  scopedPropertyFilter,
} from "@/context/property-context";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { logActivity } from "@/lib/activity-log";
import {
  allocateAdvanceRecoveries,
  computeSalaryV2,
  enumerateMonthDates,
  evaluatePunchAgainstShift,
  isScheduledWeekOff,
  remainingAdvanceBalance,
  type ComputedSalaryV2,
  type LateFineType,
  type LeaveRecordInput,
  type LeaveType,
  type PayType,
  type ShiftRule,
} from "@/lib/payroll-engine";

export type {
  ComputedSalaryV2,
  LateFineType,
  LeaveRecordInput,
  LeaveType,
  PayType,
  ShiftRule,
};
export {
  allocateAdvanceRecoveries,
  computeSalaryV2,
  evaluatePunchAgainstShift,
  isScheduledWeekOff,
  remainingAdvanceBalance,
};

// ---------- Staff (extended) ----------
export interface StaffHrRow {
  id: string;
  user_id: string;
  auth_user_id?: string | null;
  property_id?: string | null;
  name: string;
  mobile: string | null;
  active: boolean;
  employee_code: string | null;
  designation: string | null;
  department: string | null;
  date_of_joining: string | null;
  pay_type: PayType;
  basic_salary: number | null;
  monthly_salary: number | null;
  daily_rate: number | null;
  hourly_rate: number | null;
  hra_amount: number;
  other_allowance: number;
  default_shift_id: string | null;
  weekly_off_days: number[];
  alternate_week_off: boolean;
  pf_enabled: boolean;
  pf_employee_pct: number;
  pf_employer_pct: number;
  esi_enabled: boolean;
  esi_employee_pct: number;
  esi_employer_pct: number;
  pt_amount: number;
  tds_amount: number;
  bank_account_number: string | null;
  ifsc_code: string | null;
  upi_id: string | null;
  leave_quota_cl: number;
  leave_quota_sl: number;
  leave_quota_el: number;
  face_descriptor: number[] | null;
  face_photo_path: string | null;
  face_enrolled_at: string | null;
  food_provided: boolean;
  accommodation_provided: boolean;
  geofence_required: boolean;
  available_in_cashbook: boolean;
  available_in_dues: boolean;
  available_in_complaints: boolean;
  created_at: string;
  updated_at: string;
}

export async function listStaffHr(
  activeOnlyOrOpts: boolean | { activeOnly?: boolean; propertyId?: string | null } = false,
  propertyIdArg?: string | null,
  client: Db = supabase,
): Promise<StaffHrRow[]> {
  const activeOnly = typeof activeOnlyOrOpts === "boolean" ? activeOnlyOrOpts : Boolean(activeOnlyOrOpts?.activeOnly);
  const rawProp = typeof activeOnlyOrOpts === "boolean" ? propertyIdArg : activeOnlyOrOpts?.propertyId;
  const scoped = scopedPropertyFilter(rawProp);
  let q = client.from("staff" as any).select("*").order("name");
  if (activeOnly) q = q.eq("active", true);
  if (scoped) q = q.eq("property_id", scoped);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as StaffHrRow[];
}

export async function createStaffHr(input: Partial<StaffHrRow> & { name: string }) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const property_id = resolveConcretePropertyId(input.property_id ?? getRawActivePropertyIdSnapshot());
  const row: any = {
    user_id: user.id,
    property_id,
    ...input,
    geofence_required: input.geofence_required ?? true,
  };
  if (!row.property_id || row.property_id === "all") row.property_id = property_id;
  const { data, error } = await supabase.from("staff" as any).insert(row).select().single();
  if (error) throw error;
  return data as unknown as StaffHrRow;
}

export async function updateStaffHr(id: string, patch: Partial<StaffHrRow>) {
  const payload: Partial<StaffHrRow> =
    patch.geofence_required !== undefined
      ? { ...patch, geofence_required: Boolean(patch.geofence_required) }
      : patch;
  const { error } = await supabase.from("staff" as any).update(payload as any).eq("id", id);
  if (error) throw error;
}

// ---------- Shifts ----------
export interface StaffShiftRow extends ShiftRule {
  property_id: string;
  code: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export async function listStaffShifts(
  opts?: { activeOnly?: boolean; propertyId?: string | null },
  client: Db = supabase,
): Promise<StaffShiftRow[]> {
  const scoped = scopedPropertyFilter(opts?.propertyId);
  let q = client.from("staff_shifts" as any).select("*").order("start_time");
  if (opts?.activeOnly) q = q.eq("active", true);
  if (scoped) q = q.eq("property_id", scoped);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as StaffShiftRow[];
}

export async function createStaffShift(input: Partial<StaffShiftRow> & { name: string; start_time: string; end_time: string }) {
  const property_id = resolveConcretePropertyId(input.property_id ?? getRawActivePropertyIdSnapshot());
  const { data, error } = await supabase
    .from("staff_shifts" as any)
    .insert({ ...input, property_id } as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as StaffShiftRow;
}

export async function updateStaffShift(id: string, patch: Partial<StaffShiftRow>) {
  const { error } = await supabase.from("staff_shifts" as any).update(patch as any).eq("id", id);
  if (error) throw error;
}

export async function deleteStaffShift(id: string) {
  const { error } = await supabase.from("staff_shifts" as any).delete().eq("id", id);
  if (error) throw error;
}

// ---------- Face Enrollment & Kiosk Media ----------
const FACE_BUCKET = "staff-documents";

export async function enrollStaffFace(input: {
  staffId: string;
  staffName: string;
  propertyId?: string | null;
  photoFile: File;
  descriptor: number[];
}): Promise<{ face_photo_path: string; face_enrolled_at: string }> {
  const compressed = await compressUploadImage(input.photoFile);
  const safeName = compressed.name.replace(/[^A-Za-z0-9._-]/g, "_");
  const path = `${input.staffId}/face_${Date.now()}_${safeName}`;
  const { error: upErr } = await supabase.storage
    .from(FACE_BUCKET)
    .upload(path, compressed, { contentType: compressed.type || "image/jpeg", upsert: false });
  if (upErr) throw upErr;

  const { data: enrolledAtData, error } = await supabase.rpc(
    "enroll_staff_face_for_kiosk" as any,
    {
      _staff_id: input.staffId,
      _face_descriptor: input.descriptor,
      _face_photo_path: path,
    },
  );

  if (error) {
    // Best-effort cleanup (may fail for fo_staff who has no storage delete access).
    await supabase.storage.from(FACE_BUCKET).remove([path]).catch(() => {});
    if ((error as any)?.code === "42501") {
      throw new Error("This face is already registered — ask Admin/Owner");
    }
    throw error;
  }

  const enrolledAt =
    typeof enrolledAtData === "string" && enrolledAtData.length > 0
      ? enrolledAtData
      : new Date().toISOString();

  await logActivity({
    page: "/staff-management/master",
    action: "staff_face_enrolled",
    entity_type: "staff",
    entity_id: input.staffId,
    summary: `Enrolled Face ID for ${input.staffName}`,
    property_id: input.propertyId ?? undefined,
  });

  return { face_photo_path: path, face_enrolled_at: enrolledAt };
}

export async function clearStaffFace(staffId: string, staffName: string, oldPath?: string | null) {
  const { error } = await supabase
    .from("staff" as any)
    .update({ face_descriptor: null, face_photo_path: null, face_enrolled_at: null } as any)
    .eq("id", staffId);
  if (error) throw error;
  if (oldPath) {
    await supabase.storage.from(FACE_BUCKET).remove([oldPath]).catch(() => {});
  }
  await logActivity({
    page: "/staff-management/master",
    action: "staff_face_cleared",
    entity_type: "staff",
    entity_id: staffId,
    summary: `Cleared Face ID for ${staffName}`,
  });
}

export async function signedKioskMediaUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(FACE_BUCKET).createSignedUrl(path, 300);
  if (error) throw error;
  return data.signedUrl;
}

// ---------- Attendance ----------
export type AttendanceStatus = "Present" | "Absent" | "HalfDay" | "Leave";
export type PunchMethod = "manual" | "kiosk_face" | "self_kiosk";

export interface AttendanceRow {
  id: string;
  user_id: string;
  staff_id: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  check_in_time: string | null;
  check_out_time: string | null;
  shift_id: string | null;
  late_minutes: number;
  early_out_minutes: number;
  overtime_minutes: number;
  overtime_approved: boolean;
  late_fine_amount: number;
  punch_method: PunchMethod;
  selfie_path: string | null;
  punch_lat: number | null;
  punch_lng: number | null;
  geo_verified: boolean;
  face_distance: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export async function listAttendance(
  opts: { from: string; to: string; staff_id?: string; propertyId?: string | null },
  client: Db = supabase,
) {
  const scoped = scopedPropertyFilter(opts.propertyId);
  let q = scoped
    ? client.from("staff_attendance" as any).select("*, staff!inner(property_id)").eq("staff.property_id", scoped)
    : client.from("staff_attendance" as any).select("*");
  q = q.gte("date", opts.from).lte("date", opts.to);
  if (opts.staff_id) q = q.eq("staff_id", opts.staff_id);
  const { data, error } = await q.order("date");
  if (error) throw error;
  return (data ?? []) as unknown as AttendanceRow[];
}

export async function upsertAttendance(input: {
  staff_id: string;
  date: string;
  status: AttendanceStatus;
  check_in_time?: string | null;
  check_out_time?: string | null;
  shift_id?: string | null;
  late_minutes?: number;
  early_out_minutes?: number;
  overtime_minutes?: number;
  overtime_approved?: boolean;
  late_fine_amount?: number;
  punch_method?: PunchMethod;
  selfie_path?: string | null;
  punch_lat?: number | null;
  punch_lng?: number | null;
  geo_verified?: boolean;
  face_distance?: number | null;
  notes?: string | null;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const row: any = { user_id: user.id, ...input };
  const { error } = await supabase.from("staff_attendance" as any)
    .upsert(row, { onConflict: "staff_id,date" } as any);
  if (error) throw error;
}

export async function bulkMarkPresent(staffIds: string[], date: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const rows = staffIds.map((sid) => ({ user_id: user.id, staff_id: sid, date, status: "Present" as AttendanceStatus }));
  const { error } = await supabase.from("staff_attendance" as any)
    .upsert(rows as any, { onConflict: "staff_id,date" } as any);
  if (error) throw error;
}

export async function deleteAttendance(staff_id: string, date: string) {
  const { error } = await supabase.from("staff_attendance" as any).delete().eq("staff_id", staff_id).eq("date", date);
  if (error) throw error;
}

export type RollCallStatus = AttendanceStatus | "WeekOff";

/**
 * Persists a single-tap Daily Roll-Call attendance update.
 * Uses `deleteAttendance` on scheduled weekly-off days or a non-penalizing Leave note
 * on compensatory Week-Off days so Postgres status constraints and payroll agree cleanly.
 */
export async function recordManualAttendance(input: {
  staff_id: string;
  date: string;
  status: RollCallStatus;
  shift_id?: string | null;
  isScheduledOff?: boolean;
  notes?: string | null;
}): Promise<void> {
  if (input.status === "WeekOff") {
    if (input.isScheduledOff) {
      await deleteAttendance(input.staff_id, input.date);
      return;
    }
    await upsertAttendance({
      staff_id: input.staff_id,
      date: input.date,
      status: "Leave",
      shift_id: input.shift_id ?? null,
      punch_method: "manual",
      notes: input.notes ?? "Week Off (Roll-Call)",
    });
    return;
  }

  await upsertAttendance({
    staff_id: input.staff_id,
    date: input.date,
    status: input.status,
    shift_id: input.shift_id ?? null,
    punch_method: "manual",
    notes: input.notes ?? null,
  });
}

export async function recordKioskPunch(opts: {
  staff: StaffHrRow;
  shift?: ShiftRule | null;
  existingToday?: AttendanceRow | null;
  action?: "in" | "out" | "auto";
  dateYmd: string;
  timeHHMM: string; // HH:MM:SS or HH:MM
  method: PunchMethod;
  selfieFile?: File | null;
  lat?: number | null;
  lng?: number | null;
  geoVerified?: boolean;
  faceDistance?: number | null;
  notes?: string | null;
}): Promise<{ direction: "in" | "out"; status: AttendanceStatus; lateMinutes: number; overtimeMinutes: number }> {
  const {
    staff,
    shift,
    existingToday,
    action = "auto",
    dateYmd,
    timeHHMM,
    method,
    selfieFile,
    lat,
    lng,
    geoVerified = false,
    faceDistance,
    notes,
  } = opts;

  const direction: "in" | "out" =
    action === "auto"
      ? (existingToday?.check_in_time && !existingToday?.check_out_time ? "out" : "in")
      : action;

  let selfiePath = existingToday?.selfie_path ?? null;
  if (selfieFile) {
    try {
      const compressed = await compressUploadImage(selfieFile);
      const path = `kiosk-selfies/${staff.id}/${dateYmd}_${direction}_${Date.now()}.jpg`;
      const { error: upErr } = await supabase.storage
        .from(FACE_BUCKET)
        .upload(path, compressed, { contentType: compressed.type || "image/jpeg", upsert: false });
      if (!upErr) selfiePath = path;
    } catch {
      // Do not fail attendance punch if optional audit selfie compression/upload fails
    }
  }

  const checkIn = direction === "in" ? (existingToday?.check_in_time ?? timeHHMM) : (existingToday?.check_in_time ?? timeHHMM);
  const checkOut = direction === "out" ? timeHHMM : (existingToday?.check_out_time ?? null);
  const evalRes = evaluatePunchAgainstShift({
    checkInTime: checkIn,
    checkOutTime: checkOut,
    shift: shift ?? null,
  });

  const finalStatus: AttendanceStatus = direction === "out" && checkOut ? evalRes.suggestedStatus : "Present";

  await upsertAttendance({
    staff_id: staff.id,
    date: dateYmd,
    status: finalStatus,
    check_in_time: checkIn,
    check_out_time: checkOut,
    shift_id: shift?.id ?? existingToday?.shift_id ?? staff.default_shift_id ?? null,
    late_minutes: evalRes.lateMinutes,
    early_out_minutes: evalRes.earlyOutMinutes,
    overtime_minutes: evalRes.overtimeMinutes,
    overtime_approved: existingToday?.overtime_approved ?? false,
    late_fine_amount: evalRes.lateFineAmount,
    punch_method: method,
    selfie_path: selfiePath,
    punch_lat: lat ?? existingToday?.punch_lat ?? null,
    punch_lng: lng ?? existingToday?.punch_lng ?? null,
    geo_verified: geoVerified || !!existingToday?.geo_verified,
    face_distance: faceDistance ?? existingToday?.face_distance ?? null,
    notes: notes ?? existingToday?.notes ?? null,
  });

  await logActivity({
    page: "/staff-management/kiosk",
    action: direction === "in" ? "staff_kiosk_check_in" : "staff_kiosk_check_out",
    entity_type: "staff",
    entity_id: staff.id,
    summary: `${staff.name} punched ${direction.toUpperCase()} at ${timeHHMM} (${method})`,
    property_id: staff.property_id ?? undefined,
    metadata: { date: dateYmd, method, geo_verified: geoVerified, face_distance: faceDistance ?? null },
  });

  return {
    direction,
    status: finalStatus,
    lateMinutes: evalRes.lateMinutes,
    overtimeMinutes: evalRes.overtimeMinutes,
  };
}

// ---------- Leave Requests ----------
export type LeaveRequestStatus = "Pending" | "Approved" | "Rejected" | "Cancelled";

export interface StaffLeaveRequestRow {
  id: string;
  property_id: string;
  staff_id: string;
  leave_type: LeaveType;
  from_date: string;
  to_date: string;
  days_count: number;
  reason: string | null;
  status: LeaveRequestStatus;
  requested_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  created_at: string;
  updated_at: string;
}

export async function listLeaveRequests(
  opts?: { propertyId?: string | null; staff_id?: string; status?: LeaveRequestStatus },
  client: Db = supabase,
): Promise<StaffLeaveRequestRow[]> {
  const scoped = scopedPropertyFilter(opts?.propertyId);
  let q = client.from("staff_leave_requests" as any).select("*").order("created_at", { ascending: false });
  if (scoped) q = q.eq("property_id", scoped);
  if (opts?.staff_id) q = q.eq("staff_id", opts.staff_id);
  if (opts?.status) q = q.eq("status", opts.status);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as StaffLeaveRequestRow[];
}

export async function createLeaveRequest(input: {
  staff_id: string;
  property_id?: string | null;
  leave_type: LeaveType;
  from_date: string;
  to_date: string;
  days_count: number;
  reason?: string | null;
}): Promise<StaffLeaveRequestRow> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const property_id = resolveConcretePropertyId(input.property_id ?? getRawActivePropertyIdSnapshot());
  const { data, error } = await supabase
    .from("staff_leave_requests" as any)
    .insert({
      ...input,
      property_id,
      requested_by: user.id,
      status: "Pending",
    } as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as StaffLeaveRequestRow;
}

export async function reviewLeaveRequest(opts: {
  request: StaffLeaveRequestRow;
  staff?: StaffHrRow | null;
  decision: "Approved" | "Rejected";
  reviewNotes?: string | null;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const { error } = await supabase
    .from("staff_leave_requests" as any)
    .update({
      status: opts.decision,
      reviewed_by: user.id,
      reviewed_at: new Date().toISOString(),
      review_notes: opts.reviewNotes?.trim() || null,
    } as any)
    .eq("id", opts.request.id);
  if (error) throw error;

  if (opts.decision === "Approved") {
    const start = new Date(`${opts.request.from_date}T00:00:00Z`);
    const end = new Date(`${opts.request.to_date}T00:00:00Z`);
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const ymd = d.toISOString().slice(0, 10);
      const isOff = opts.staff
        ? isScheduledWeekOff(ymd, opts.staff.weekly_off_days, !!opts.staff.alternate_week_off)
        : false;
      if (!isOff) {
        await upsertAttendance({
          staff_id: opts.request.staff_id,
          date: ymd,
          status: "Leave",
          notes: `${opts.request.leave_type}: ${opts.request.reason || "Approved leave"}`,
        });
      }
    }
  }

  await logActivity({
    page: "/staff-management/attendance",
    action: opts.decision === "Approved" ? "staff_leave_approved" : "staff_leave_rejected",
    entity_type: "staff_leave_request",
    entity_id: opts.request.id,
    summary: `${opts.decision} ${opts.request.leave_type} (${opts.request.from_date} → ${opts.request.to_date})`,
    property_id: opts.request.property_id,
  });
}

// ---------- Salary Advances ----------
export interface AdvanceRecoveryEntry {
  month: string;
  amount: number;
  payment_id?: string | null;
  recovered_at?: string;
}

export interface AdvanceRow {
  id: string;
  user_id: string;
  staff_id: string;
  advance_date: string;
  amount: number;
  recovered_amount: number;
  recovered_in_month: string | null;
  recovery_history: AdvanceRecoveryEntry[];
  payment_mode: string | null;
  cash_tx_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export async function listAdvances(
  opts?: { staff_id?: string; unrecovered?: boolean; month?: string; propertyId?: string | null },
  client: Db = supabase,
) {
  const scoped = scopedPropertyFilter(opts?.propertyId);
  let q = (scoped
    ? client.from("salary_advances" as any).select("*, staff!inner(property_id)").eq("staff.property_id", scoped)
    : client.from("salary_advances" as any).select("*")).order("advance_date", { ascending: false });
  if (opts?.staff_id) q = q.eq("staff_id", opts.staff_id);
  if (opts?.month) q = q.eq("recovered_in_month", opts.month);
  const { data, error } = await q;
  if (error) throw error;
  const rows = (data ?? []) as unknown as AdvanceRow[];
  if (opts?.unrecovered) {
    return rows.filter((a) => remainingAdvanceBalance(a) > 0);
  }
  return rows;
}

export async function createAdvance(input: {
  staff_id: string;
  amount: number;
  advance_date?: string;
  payment_mode?: string | null;
  cash_tx_id?: string | null;
  notes?: string | null;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const row: any = {
    user_id: user.id,
    advance_date: input.advance_date ?? new Date().toISOString().slice(0, 10),
    recovered_amount: 0,
    recovery_history: [],
    ...input,
  };
  const { data, error } = await supabase.from("salary_advances" as any).insert(row).select().single();
  if (error) throw error;
  return data as unknown as AdvanceRow;
}

export async function updateAdvanceCashTx(id: string, cashTxId: string) {
  const { error } = await supabase
    .from("salary_advances" as any)
    .update({ cash_tx_id: cashTxId } as any)
    .eq("id", id);
  if (error) throw error;
}

export async function deleteAdvance(id: string) {
  const { error } = await supabase.from("salary_advances" as any).delete().eq("id", id);
  if (error) throw error;
}

export async function markAdvanceRecovered(id: string, month: string | null) {
  const { error } = await supabase.from("salary_advances" as any).update({ recovered_in_month: month } as any).eq("id", id);
  if (error) throw error;
}

export async function applyPartialAdvanceRecovery(opts: {
  staffId: string;
  recoverAmount: number;
  month: string;
  paymentId?: string | null;
}) {
  if (!(opts.recoverAmount > 0)) return;
  const unrec = await listAdvances({ staff_id: opts.staffId, unrecovered: true });
  const allocations = allocateAdvanceRecoveries(unrec, opts.recoverAmount, opts.month, opts.paymentId);
  for (const alloc of allocations) {
    const { error } = await supabase
      .from("salary_advances" as any)
      .update({
        recovered_amount: alloc.newRecoveredAmount,
        recovered_in_month: alloc.recoveredInMonth,
        recovery_history: alloc.recoveryHistory,
      } as any)
      .eq("id", alloc.id);
    if (error) throw error;
  }
}

// ---------- Salary Payments ----------
export type SalaryStatus = "Pending" | "Partial" | "Paid";

export interface SalaryPaymentRow {
  id: string;
  user_id: string;
  staff_id: string;
  month: string;
  salary_period_from: string | null;
  salary_period_to: string | null;
  pay_type: PayType;
  basic_component: number;
  hra_component: number;
  allowance_component: number;
  overtime_hours: number;
  overtime_pay: number;
  gross: number;
  bonus: number;
  incentives: number;
  present_days: number;
  absent_days: number;
  halfday_count: number;
  leave_days: number;
  paid_leave_days: number;
  week_off_days: number;
  working_days_basis: string;
  absent_deduction: number;
  halfday_deduction: number;
  late_fine_deduction: number;
  pf_deduction: number;
  esi_deduction: number;
  pt_deduction: number;
  tds_deduction: number;
  advance_recovery: number;
  other_deductions: number;
  net: number;
  paid_amount: number;
  status: SalaryStatus;
  payment_mode: string | null;
  cash_tx_id: string | null;
  paid_at: string | null;
  payslip_shared_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export async function listSalaryPayments(
  opts?: { month?: string; staff_id?: string; propertyId?: string | null },
  client: Db = supabase,
) {
  const scoped = scopedPropertyFilter(opts?.propertyId);
  let q = (scoped
    ? client.from("salary_payments" as any).select("*, staff!inner(property_id)").eq("staff.property_id", scoped)
    : client.from("salary_payments" as any).select("*")).order("month", { ascending: false });
  if (opts?.month) q = q.eq("month", opts.month);
  if (opts?.staff_id) q = q.eq("staff_id", opts.staff_id);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as SalaryPaymentRow[];
}

export async function upsertSalaryPayment(row: Partial<SalaryPaymentRow> & { staff_id: string; month: string }) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const payload: any = { user_id: user.id, ...row };
  const { data, error } = await supabase.from("salary_payments" as any)
    .upsert(payload, { onConflict: "staff_id,month" } as any).select().single();
  if (error) throw error;
  return data as unknown as SalaryPaymentRow;
}

export async function deleteSalaryPayment(id: string) {
  const { error } = await supabase.from("salary_payments" as any).delete().eq("id", id);
  if (error) throw error;
}

// ---------- Salary Engine ----------
export interface SalaryBasis { basis: "30" | "calendar"; }

export async function getSalaryBasis(propertyIdOrCtx?: unknown): Promise<SalaryBasis> {
  const { DEFAULT_PROPERTY_ID, scopedSettingKey } = await import("@/lib/property-domain");
  const raw = typeof propertyIdOrCtx === "string" ? propertyIdOrCtx.trim() : "";
  const pid = raw && raw !== "all" ? raw : DEFAULT_PROPERTY_ID;
  const { data } = await supabase.from("app_settings" as any).select("value").eq("key", scopedSettingKey("salary_basis", pid)).maybeSingle();
  const v = (data as any)?.value;
  const basis = (typeof v === "string" ? v : v?.basis) === "calendar" ? "calendar" : "30";
  return { basis };
}

export async function setSalaryBasis(basis: "30" | "calendar", propertyId?: string | null): Promise<void> {
  let pid = String(propertyId ?? "").trim();
  if (!pid && typeof window !== "undefined") {
    const { getRawActivePropertyIdSnapshot } = await import("@/context/property-context");
    pid = getRawActivePropertyIdSnapshot();
  }
  if (!pid || pid === "all") throw new Error("Please select a specific property to update salary basis.");
  const { scopedSettingKey } = await import("@/lib/property-domain");
  const { error } = await supabase.from("app_settings" as any)
    .upsert({ key: scopedSettingKey("salary_basis", pid), value: { basis }, updated_at: new Date().toISOString() } as any);
  if (error) throw error;
}

export function monthKey(date: Date) {
  const y = date.getFullYear(); const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function daysInMonth(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, "0");
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

export interface ComputedSalary extends ComputedSalaryV2 {
  payment?: SalaryPaymentRow | null;
}

export function computeSalary(opts: {
  staff: StaffHrRow;
  month: string;
  basis: "30" | "calendar";
  attendance: AttendanceRow[];
  shiftsById?: Map<string, ShiftRule>;
  approvedLeaves?: LeaveRecordInput[];
  unrecoveredAdvanceTotal: number;
  existing?: SalaryPaymentRow | null;
}): ComputedSalary {
  const staffAttendance = opts.attendance.filter((a) => a.staff_id === opts.staff.id);
  const staffLeaves = (opts.approvedLeaves ?? []).filter((l) => l.staff_id === opts.staff.id);
  const v2 = computeSalaryV2({
    staff: opts.staff,
    month: opts.month,
    basis: opts.basis,
    attendance: staffAttendance,
    shiftsById: opts.shiftsById,
    approvedLeaves: staffLeaves,
    unrecoveredAdvanceTotal: opts.unrecoveredAdvanceTotal,
    existing: opts.existing ?? null,
  });
  return {
    ...v2,
    payment: opts.existing ?? null,
  };
}

export function buildMusterRollMap(opts: {
  staff: StaffHrRow[];
  attendance: AttendanceRow[];
  month: string;
}): Map<string, string> {
  const glyph: Record<AttendanceStatus, string> = {
    Present: "P",
    Absent: "A",
    HalfDay: "H",
    Leave: "L",
  };
  const attMap = new Map(opts.attendance.map((a) => [`${a.staff_id}|${a.date}`, glyph[a.status]]));
  const dates = enumerateMonthDates(opts.month);
  const out = new Map<string, string>();
  for (const s of opts.staff) {
    for (const dstr of dates) {
      const cell = attMap.get(`${s.id}|${dstr}`);
      if (cell) {
        out.set(`${s.id}|${dstr}`, cell);
      } else if (isScheduledWeekOff(dstr, s.weekly_off_days, !!s.alternate_week_off)) {
        out.set(`${s.id}|${dstr}`, "WO");
      } else {
        out.set(`${s.id}|${dstr}`, "-");
      }
    }
  }
  return out;
}

// ---------- Month-End Payroll Finalization & Locks ----------
export interface PayrollMonthLockRow {
  id: string;
  property_id: string;
  month: string;
  status: "open" | "locked";
  locked_by: string | null;
  locked_by_name: string | null;
  locked_at: string;
  reopened_by: string | null;
  reopened_by_name: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
  snapshot_totals: Record<string, any>;
  created_at: string;
  updated_at: string;
}

export async function getPayrollMonthLock(
  propertyId: string | null | undefined,
  month: string,
  client: Db = supabase,
): Promise<PayrollMonthLockRow | null> {
  const concrete = resolveConcretePropertyId(propertyId);
  const { data, error } = await client
    .from("payroll_month_locks" as any)
    .select("*")
    .eq("property_id", concrete)
    .eq("month", month)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as unknown as PayrollMonthLockRow | null;
}

export async function finalizePayrollMonth(opts: {
  propertyId: string;
  month: string;
  snapshotTotals: Record<string, any>;
}): Promise<PayrollMonthLockRow> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const concrete = resolveConcretePropertyId(opts.propertyId);
  const actorName = (user.user_metadata as any)?.display_name || user.email || null;
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from("payroll_month_locks" as any)
    .upsert(
      {
        property_id: concrete,
        month: opts.month,
        status: "locked",
        locked_by: user.id,
        locked_by_name: actorName,
        locked_at: nowIso,
        reopen_reason: null,
        snapshot_totals: opts.snapshotTotals,
      } as any,
      { onConflict: "property_id,month" } as any,
    )
    .select()
    .single();
  if (error) throw error;

  await logActivity({
    page: "/staff-management/salary",
    action: "staff_payroll_month_locked",
    entity_type: "payroll_month_lock",
    entity_id: (data as any)?.id ?? null,
    summary: `Finalized & locked payroll for ${opts.month}`,
    property_id: concrete,
    metadata: opts.snapshotTotals,
  });

  return data as unknown as PayrollMonthLockRow;
}

export async function reopenPayrollMonth(opts: {
  lockId: string;
  propertyId: string;
  month: string;
  reason: string;
}): Promise<PayrollMonthLockRow> {
  if (!opts.reason.trim()) throw new Error("A reopen reason is required");
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const actorName = (user.user_metadata as any)?.display_name || user.email || null;

  const { data, error } = await supabase
    .from("payroll_month_locks" as any)
    .update({
      status: "open",
      reopened_by: user.id,
      reopened_by_name: actorName,
      reopened_at: new Date().toISOString(),
      reopen_reason: opts.reason.trim(),
    } as any)
    .eq("id", opts.lockId)
    .select()
    .single();
  if (error) throw error;

  await logActivity({
    page: "/staff-management/salary",
    action: "staff_payroll_month_reopened",
    entity_type: "payroll_month_lock",
    entity_id: opts.lockId,
    summary: `Reopened payroll for ${opts.month}: ${opts.reason.trim()}`,
    property_id: opts.propertyId,
  });

  return data as unknown as PayrollMonthLockRow;
}

export const finalizeSalaryPeriod = finalizePayrollMonth;
export const reopenSalaryPeriod = reopenPayrollMonth;

/**
 * Guard helper enforcing that locked months cannot have salary/attendance modified
 * unless reopened with an explicit `reopen_reason`.
 */
export function assertSalaryMonthEditable(
  lock: Pick<PayrollMonthLockRow, "month" | "status" | "reopen_reason"> | null | undefined,
  reopenReason?: string | null,
): void {
  if (!lock || lock.status !== "locked") return;
  if (reopenReason && reopenReason.trim().length > 0) return;
  throw new Error(
    `Payroll month ${lock.month} is finalized and locked. Provide a reopen_reason to reopen before making changes.`,
  );
}

export async function markPayslipSharedAt(staffId: string, month: string): Promise<void> {
  const { error } = await supabase
    .from("salary_payments" as any)
    .update({ payslip_shared_at: new Date().toISOString() } as any)
    .eq("staff_id", staffId)
    .eq("month", month);
  if (error) throw error;
}

// ---------- PagarBook CSV Bulk Migration ----------
export interface PagarBookImportRowInput {
  action: "create" | "update" | "error";
  matchedStaffId: string | null;
  employee_code: string | null;
  name: string;
  mobile: string | null;
  designation: string | null;
  department: string | null;
  date_of_joining: string | null;
  pay_type: PayType;
  basic_salary: number | null;
  monthly_salary: number | null;
  daily_rate: number | null;
  hourly_rate: number | null;
  hra_amount: number;
  other_allowance: number;
  opening_advance: number;
  bank_account_number: string | null;
  ifsc_code: string | null;
  upi_id: string | null;
}

export async function importPagarBookStaffBatch(opts: {
  propertyId: string;
  rows: PagarBookImportRowInput[];
  importOpeningAdvances: boolean;
}): Promise<{ created: number; updated: number; advancesCreated: number }> {
  const concrete = resolveConcretePropertyId(opts.propertyId);
  const validRows = opts.rows.filter((r) => r.action === "create" || r.action === "update");
  let created = 0;
  let updated = 0;
  let advancesCreated = 0;

  const existingAdvances = opts.importOpeningAdvances
    ? await listAdvances({ propertyId: concrete })
    : [];
  const staffWithOpeningAdv = new Set(
    existingAdvances
      .filter((a) => (a.notes ?? "").toLowerCase().includes("pagarbook"))
      .map((a) => a.staff_id),
  );

  for (const r of validRows) {
    const payload = {
      property_id: concrete,
      employee_code: r.employee_code,
      name: r.name,
      mobile: r.mobile,
      designation: r.designation,
      department: r.department,
      date_of_joining: r.date_of_joining,
      pay_type: r.pay_type,
      basic_salary: r.basic_salary,
      monthly_salary: r.monthly_salary,
      daily_rate: r.daily_rate,
      hourly_rate: r.hourly_rate,
      hra_amount: r.hra_amount,
      other_allowance: r.other_allowance,
      bank_account_number: r.bank_account_number,
      ifsc_code: r.ifsc_code,
      upi_id: r.upi_id,
      active: true,
    };

    let targetId = r.matchedStaffId;
    if (r.action === "update" && targetId) {
      await updateStaffHr(targetId, payload);
      updated++;
    } else {
      const inserted = await createStaffHr(payload);
      targetId = inserted.id;
      created++;
    }

    if (
      opts.importOpeningAdvances &&
      targetId &&
      r.opening_advance > 0 &&
      !staffWithOpeningAdv.has(targetId)
    ) {
      await createAdvance({
        staff_id: targetId,
        amount: r.opening_advance,
        notes: "Opening balance imported from PagarBook",
      });
      staffWithOpeningAdv.add(targetId);
      advancesCreated++;
    }
  }

  await logActivity({
    page: "/staff-management/master",
    action: "staff_pagarbook_csv_imported",
    entity_type: "staff",
    summary: `Imported PagarBook CSV: ${created} created, ${updated} updated, ${advancesCreated} opening advances`,
    property_id: concrete,
  });

  return { created, updated, advancesCreated };
}
