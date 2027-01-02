import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getOperationalAttendanceViewFn } from "@/lib/my-hr.functions";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  ClipboardCheck, ChevronLeft, ChevronRight, CheckCheck, ScanFace, CalendarClock, Check, X, MapPin, Lock, FileSpreadsheet,
} from "lucide-react";
import { AttendanceRegisterScanDialog } from "@/components/attendance-register-scan-dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  listAttendance, upsertAttendance, bulkMarkPresent, deleteAttendance, recordManualAttendance,
  listStaffHr, listStaffShifts, listLeaveRequests, reviewLeaveRequest, signedKioskMediaUrl,
  getPayrollMonthLock, evaluatePunchAgainstShift, isScheduledWeekOff, monthRange, monthKey,
  type AttendanceRow, type AttendanceStatus, type RollCallStatus, type StaffHrRow,
} from "@/lib/staff-hr-api";
import { getRollcallVisualStatus, groupStaffByDepartment } from "@/lib/hrms-analytics-and-statutory";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toLocalYMD } from "@/lib/utils";
import { useUserRole } from "@/hooks/use-role";
import { useProperty } from "@/context/property-context";
import { PermissionGate } from "@/components/permission-gate";

export const Route = createFileRoute("/_authenticated/attendance")({
  component: () => <PermissionGate permission="staff.attendance"><AttendancePage /></PermissionGate>,
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const STATUS_CYCLE: (AttendanceStatus | null)[] = [null, "Present", "Absent", "HalfDay", "Leave"];
const STATUS_GLYPH: Record<AttendanceStatus, string> = { Present: "P", Absent: "A", HalfDay: "H", Leave: "L" };
const STATUS_COLOR: Record<AttendanceStatus, string> = {
  Present: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  Absent: "bg-red-500/20 text-red-300 border-red-500/40",
  HalfDay: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  Leave: "bg-sky-500/20 text-sky-300 border-sky-500/40",
};

export function AttendancePage() {
  const qc = useQueryClient();
  const { isAdmin, isOwner } = useUserRole();
  const isHrAdmin = isAdmin || isOwner;
  const fetchOperationalAttendance = useServerFn(getOperationalAttendanceViewFn);
  const { activePropertyId, activeProperty, isAllPropertiesMode } = useProperty();
  const [scanDialogOpen, setScanDialogOpen] = useState(false);
  const [monthDate, setMonthDate] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [activeView, setActiveView] = useState<"rollcall" | "muster">("rollcall");
  const [rollcallDate, setRollcallDate] = useState(() => toLocalYMD());
  const [quickCycle, setQuickCycle] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{ staff: StaffHrRow; date: string; existing: AttendanceRow | null } | null>(null);
  const [leaveDrawerOpen, setLeaveDrawerOpen] = useState(false);

  const month = monthKey(monthDate);
  const range = monthRange(month);
  const numDays = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate();
  const today = toLocalYMD();
  const rollcallMonth = rollcallDate.slice(0, 7);
  const rcRange = monthRange(rollcallMonth);

  const { data: monthLock } = useQuery({
    queryKey: ["payroll-month-lock", activePropertyId, month],
    enabled: !isAllPropertiesMode,
    queryFn: () => getPayrollMonthLock(activePropertyId, month),
  });
  const isMonthLocked = monthLock?.status === "locked";

  const { data: opMuster } = useQuery({
    queryKey: ["operational-attendance", activePropertyId, range.from, range.to],
    enabled: !isHrAdmin,
    queryFn: () => fetchOperationalAttendance({ data: { propertyId: activePropertyId, from: range.from, to: range.to } }),
  });
  const { data: opRollcall } = useQuery({
    queryKey: ["operational-attendance", activePropertyId, rcRange.from, rcRange.to],
    enabled: !isHrAdmin,
    queryFn: () => fetchOperationalAttendance({ data: { propertyId: activePropertyId, from: rcRange.from, to: rcRange.to } }),
  });

  const { data: adminStaff = [] } = useQuery({
    queryKey: ["staff-hr-active", activePropertyId],
    enabled: isHrAdmin,
    queryFn: () => listStaffHr(true, activePropertyId),
  });
  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ activeOnly: true, propertyId: activePropertyId }),
  });
  const { data: adminAtt = [] } = useQuery({
    queryKey: ["attendance", activePropertyId, range.from, range.to],
    enabled: isHrAdmin,
    queryFn: () => listAttendance({ from: range.from, to: range.to, propertyId: activePropertyId }),
  });
  const { data: adminRollcallAtt = [] } = useQuery({
    queryKey: ["attendance", activePropertyId, rcRange.from, rcRange.to],
    enabled: isHrAdmin,
    queryFn: () => listAttendance({ from: rcRange.from, to: rcRange.to, propertyId: activePropertyId }),
  });

  const staff = isHrAdmin ? adminStaff : ((opMuster?.staff ?? opRollcall?.staff ?? []) as StaffHrRow[]);
  const att = isHrAdmin ? adminAtt : ((opMuster?.attendance ?? []) as AttendanceRow[]);
  const rollcallAtt = isHrAdmin ? adminRollcallAtt : ((opRollcall?.attendance ?? []) as AttendanceRow[]);
  const { data: rollcallMonthLock } = useQuery({
    queryKey: ["payroll-month-lock", activePropertyId, rollcallMonth],
    enabled: !isAllPropertiesMode,
    queryFn: () => getPayrollMonthLock(activePropertyId, rollcallMonth),
  });
  const isRollcallLocked = rollcallMonthLock?.status === "locked";
  const { data: leaveRequests = [] } = useQuery({
    queryKey: ["staff-leave-requests", activePropertyId],
    queryFn: () => listLeaveRequests({ propertyId: activePropertyId }),
  });

  const pendingLeaves = useMemo(() => leaveRequests.filter((l) => l.status === "Pending"), [leaveRequests]);
  const staffById = useMemo(() => new Map(staff.map((s) => [s.id, s])), [staff]);
  const shiftById = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);

  const rowMap = useMemo(() => {
    const m = new Map<string, AttendanceRow>();
    for (const a of att) m.set(`${a.staff_id}|${a.date}`, a);
    return m;
  }, [att]);

  const cycleStatus = useMutation({
    mutationFn: async (input: { staff_id: string; date: string; current: AttendanceStatus | undefined }) => {
      const idx = STATUS_CYCLE.indexOf(input.current ?? null);
      const next = STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
      if (next === null) await deleteAttendance(input.staff_id, input.date);
      else await upsertAttendance({ staff_id: input.staff_id, date: input.date, status: next });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["attendance"] }),
    onError: (e: any) => toast.error(e.message ?? "Failed"),
  });

  const markAllToday = useMutation({
    mutationFn: () => bulkMarkPresent(staff.map((s) => s.id), today),
    onSuccess: () => { toast.success("Marked Present for today"); qc.invalidateQueries({ queryKey: ["attendance"] }); },
    onError: (e: any) => toast.error(e.message ?? "Failed"),
  });

  const rollcallByStaffId = useMemo(() => {
    const m = new Map<string, AttendanceRow>();
    for (const a of rollcallAtt) {
      if (a.date === rollcallDate) m.set(a.staff_id, a);
    }
    return m;
  }, [rollcallAtt, rollcallDate]);

  const deptGroups = useMemo(() => groupStaffByDepartment(staff), [staff]);

  const remainingForPresentIds = useMemo(() => {
    return staff
      .filter((s) => {
        const rec = rollcallByStaffId.get(s.id);
        const vis = getRollcallVisualStatus(rec, s, rollcallDate);
        return vis === null;
      })
      .map((s) => s.id);
  }, [staff, rollcallByStaffId, rollcallDate]);

  const rollcallTapMut = useMutation({
    mutationFn: async (input: { staffRow: StaffHrRow; target: RollCallStatus }) => {
      const isSchedOff = isScheduledWeekOff(
        rollcallDate,
        input.staffRow.weekly_off_days,
        !!input.staffRow.alternate_week_off,
      );
      await recordManualAttendance({
        staff_id: input.staffRow.id,
        date: rollcallDate,
        status: input.target,
        shift_id: input.staffRow.default_shift_id,
        isScheduledOff: isSchedOff,
      });
    },
    onMutate: async (input) => {
      const qKey = ["attendance", activePropertyId, rcRange.from, rcRange.to];
      await qc.cancelQueries({ queryKey: qKey });
      const prev = qc.getQueryData<AttendanceRow[]>(qKey) ?? [];
      const isSchedOff = isScheduledWeekOff(
        rollcallDate,
        input.staffRow.weekly_off_days,
        !!input.staffRow.alternate_week_off,
      );
      const nextList = prev.filter(
        (r) => !(r.staff_id === input.staffRow.id && r.date === rollcallDate),
      );
      if (!(input.target === "WeekOff" && isSchedOff)) {
        const existing = prev.find(
          (r) => r.staff_id === input.staffRow.id && r.date === rollcallDate,
        );
        const mappedStatus: AttendanceStatus = input.target === "WeekOff" ? "Leave" : input.target;
        nextList.push({
          id: existing?.id ?? `opt-${input.staffRow.id}-${rollcallDate}`,
          user_id: existing?.user_id ?? "optimistic",
          staff_id: input.staffRow.id,
          date: rollcallDate,
          status: mappedStatus,
          check_in_time: existing?.check_in_time ?? null,
          check_out_time: existing?.check_out_time ?? null,
          shift_id: input.staffRow.default_shift_id ?? null,
          late_minutes: existing?.late_minutes ?? 0,
          early_out_minutes: existing?.early_out_minutes ?? 0,
          overtime_minutes: existing?.overtime_minutes ?? 0,
          overtime_approved: existing?.overtime_approved ?? false,
          late_fine_amount: existing?.late_fine_amount ?? 0,
          punch_method: "manual",
          selfie_path: existing?.selfie_path ?? null,
          punch_lat: existing?.punch_lat ?? null,
          punch_lng: existing?.punch_lng ?? null,
          geo_verified: existing?.geo_verified ?? false,
          face_distance: existing?.face_distance ?? null,
          notes: input.target === "WeekOff" ? "Week Off (Roll-Call)" : existing?.notes ?? null,
          created_at: existing?.created_at ?? new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      }
      qc.setQueryData(qKey, nextList);
      return { prev, qKey };
    },
    onError: (e: any, _vars, ctx) => {
      if (ctx) qc.setQueryData(ctx.qKey, ctx.prev);
      toast.error(e?.message ?? "Failed to update attendance");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
    },
  });

  const markRemainingPresentMut = useMutation({
    mutationFn: async (ids: string[]) => {
      if (ids.length === 0) return;
      await bulkMarkPresent(ids, rollcallDate);
    },
    onMutate: async (ids) => {
      const qKey = ["attendance", activePropertyId, rcRange.from, rcRange.to];
      await qc.cancelQueries({ queryKey: qKey });
      const prev = qc.getQueryData<AttendanceRow[]>(qKey) ?? [];
      const additions: AttendanceRow[] = ids.map((sid) => ({
        id: `opt-${sid}-${rollcallDate}`,
        user_id: "optimistic",
        staff_id: sid,
        date: rollcallDate,
        status: "Present",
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
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }));
      qc.setQueryData(qKey, [...prev, ...additions]);
      return { prev, qKey };
    },
    onSuccess: (_d, ids) => {
      toast.success(`Marked ${ids.length} remaining staff Present`);
    },
    onError: (e: any, _ids, ctx) => {
      if (ctx) qc.setQueryData(ctx.qKey, ctx.prev);
      toast.error(e?.message ?? "Bulk update failed");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
    },
  });

  const days = Array.from({ length: numDays }, (_, i) => i + 1);

  function shiftMonth(delta: number) {
    const d = new Date(monthDate); d.setMonth(d.getMonth() + delta); d.setDate(1); setMonthDate(d);
  }

  function summary(s: StaffHrRow) {
    let p = 0, a = 0, h = 0, l = 0, wo = 0;
    for (const day of days) {
      const dstr = `${month}-${String(day).padStart(2, "0")}`;
      const rec = rowMap.get(`${s.id}|${dstr}`);
      if (rec?.status === "Present") p++;
      else if (rec?.status === "Absent") a++;
      else if (rec?.status === "HalfDay") h++;
      else if (rec?.status === "Leave") l++;
      else if (isScheduledWeekOff(dstr, s.weekly_off_days, !!s.alternate_week_off)) wo++;
    }
    return { p, a, h, l, wo };
  }

  return (
    <div className="min-h-screen">
      <Topbar title="Staff Attendance" subtitle="Daily Roll-Call, monthly muster, punch times, overtime & leave approvals" />
      <main className="p-4 md:p-6 max-w-[1600px] mx-auto space-y-4">
        <Tabs value={activeView} onValueChange={(v) => setActiveView(v as "rollcall" | "muster")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList>
              <TabsTrigger value="rollcall">Daily Roll-Call</TabsTrigger>
              <TabsTrigger value="muster">Monthly Muster</TabsTrigger>
            </TabsList>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setLeaveDrawerOpen(true)}>
                <CalendarClock className="h-4 w-4" /> Leave Requests
                {pendingLeaves.length > 0 && (
                  <span className="ml-1 rounded-full bg-gold text-charcoal px-1.5 py-0.5 text-[10px] font-bold">
                    {pendingLeaves.length}
                  </span>
                )}
              </Button>
              <Link to="/staff-management/kiosk">
                <Button variant="outline" size="sm"><ScanFace className="h-4 w-4" /> Face Kiosk</Button>
              </Link>
              {isHrAdmin && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isAllPropertiesMode}
                  title={
                    isAllPropertiesMode
                      ? "Select a specific hotel property to scan an attendance register"
                      : "Scan handwritten attendance register photo"
                  }
                  onClick={() => setScanDialogOpen(true)}
                >
                  <FileSpreadsheet className="h-4 w-4" /> Scan Register
                </Button>
              )}
            </div>
          </div>

          <TabsContent value="rollcall" className="space-y-4 mt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="Roll-Call Date"
                  value={rollcallDate}
                  max={today}
                  onChange={(e) => e.target.value && setRollcallDate(e.target.value)}
                  className="bg-input/60 border border-border rounded-md px-3 py-1.5 text-sm"
                />
                {rollcallDate !== today && (
                  <Button size="sm" variant="outline" onClick={() => setRollcallDate(today)}>Today</Button>
                )}
                <span className="text-xs text-muted-foreground">
                  {staff.length - remainingForPresentIds.length} / {staff.length} marked
                </span>
              </div>
              {isAdmin && (
                <Button
                  size="sm"
                  onClick={() => markRemainingPresentMut.mutate(remainingForPresentIds)}
                  disabled={markRemainingPresentMut.isPending || isRollcallLocked || remainingForPresentIds.length === 0}
                >
                  <CheckCheck className="h-4 w-4" />
                  Mark All Remaining as Present ({remainingForPresentIds.length})
                </Button>
              )}
            </div>

            {isRollcallLocked && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
                <Lock className="h-4 w-4 text-amber-400" />
                <b>Payroll Month {rollcallMonth} is Finalized & Locked.</b> Attendance edits are blocked until reopened.
              </div>
            )}

            {staff.length === 0 ? (
              <div className="luxe-card rounded-xl p-10 text-center text-sm text-muted-foreground">
                No active staff. Add staff in Staff Master.
              </div>
            ) : (
              <div className="space-y-4">
                {deptGroups.map(([dept, members]) => (
                  <div key={dept} className="luxe-card rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-border bg-secondary/30 flex items-center justify-between">
                      <span className="font-display text-sm text-gold uppercase tracking-wider">{dept}</span>
                      <span className="text-[11px] text-muted-foreground">{members.length} staff</span>
                    </div>
                    <div className="divide-y divide-border/60">
                      {members.map((s) => {
                        const rec = rollcallByStaffId.get(s.id);
                        const activeVis = getRollcallVisualStatus(rec, s, rollcallDate);
                        const shift = s.default_shift_id ? shiftById.get(s.default_shift_id) : undefined;
                        const btnOpts: Array<{
                          target: RollCallStatus;
                          code: string;
                          label: string;
                          activeCls: string;
                        }> = [
                          { target: "Present", code: "P", label: "Present", activeCls: "bg-emerald-500/25 border-emerald-500/60 text-emerald-300" },
                          { target: "HalfDay", code: "HD", label: "Half Day", activeCls: "bg-amber-500/25 border-amber-500/60 text-amber-300" },
                          { target: "Absent", code: "AB", label: "Absent", activeCls: "bg-red-500/25 border-red-500/60 text-red-300" },
                          { target: "WeekOff", code: "WO", label: "Week Off", activeCls: "bg-purple-500/25 border-purple-500/60 text-purple-300" },
                        ];
                        return (
                          <div key={s.id} className="p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div className="min-w-0">
                              <div className="font-medium text-sm truncate">{s.name}</div>
                              <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-2">
                                <span>{s.designation ?? "Staff"}</span>
                                {shift && <span>· {shift.name}</span>}
                                {rec?.check_in_time && (
                                  <span className="text-gold">
                                    · In {rec.check_in_time.slice(0, 5)}
                                    {rec.check_out_time ? ` / Out ${rec.check_out_time.slice(0, 5)}` : ""}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="grid grid-cols-4 sm:flex items-center gap-1.5 shrink-0">
                              {btnOpts.map((opt) => {
                                const isActive = activeVis === opt.target;
                                return (
                                  <button
                                    key={opt.target}
                                    type="button"
                                    disabled={!isAdmin || isRollcallLocked}
                                    onClick={() => rollcallTapMut.mutate({ staffRow: s, target: opt.target })}
                                    className={cn(
                                      "h-9 px-2.5 rounded-md border text-xs font-medium transition whitespace-nowrap disabled:opacity-40",
                                      isActive
                                        ? opt.activeCls
                                        : "border-border bg-card text-muted-foreground hover:text-foreground hover:border-gold/40",
                                    )}
                                    title={`Mark ${opt.label}`}
                                  >
                                    <span className="font-bold">{opt.code}</span>
                                    <span className="hidden md:inline"> · {opt.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="muster" className="space-y-4 mt-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-gold" />
              <span className="font-display text-xl">
                {monthDate.toLocaleString(undefined, { month: "long", year: "numeric" })}
              </span>
            </div>
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground border border-border rounded-md px-2.5 py-1.5">
              <Switch checked={quickCycle} onCheckedChange={setQuickCycle} /> Quick Cycle
            </label>
            {isAdmin && (
              <Button size="sm" onClick={() => markAllToday.mutate()} disabled={markAllToday.isPending || isMonthLocked}>
                <CheckCheck className="h-4 w-4" /> Mark all Present (today)
              </Button>
            )}
          </div>
        </div>

        {isMonthLocked && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-amber-400" />
              <b>Payroll Month {month} is Finalized & Locked.</b> Attendance edits are blocked — reopen the month in Salary & Payroll to make changes.
            </span>
          </div>
        )}

        <div className="flex gap-3 text-xs text-muted-foreground flex-wrap">
          {(["Present", "Absent", "HalfDay", "Leave"] as AttendanceStatus[]).map((s) => (
            <span key={s} className={cn("inline-flex items-center gap-1.5 px-2 py-1 rounded border", STATUS_COLOR[s])}>
              <span className="font-bold">{STATUS_GLYPH[s]}</span> {s}
            </span>
          ))}
          <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-purple-500/40 bg-purple-500/15 text-purple-300">
            <span className="font-bold">WO</span> Week Off
          </span>
        </div>

        <div className="rounded-md border border-border overflow-x-auto bg-card">
          <table className="text-xs">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b border-border">
                <th className="sticky left-0 bg-card text-left px-2 py-2 z-10 whitespace-nowrap w-px">Employee</th>
                {days.map((d) => {
                  const dstr = `${month}-${String(d).padStart(2, "0")}`;
                  const isToday = dstr === today;
                  return (
                    <th key={d} className={cn("text-center px-1 py-2 min-w-[34px] sm:min-w-[40px]", isToday && "text-gold font-bold")}>{d}</th>
                  );
                })}
                <th className="text-center px-2 py-2 whitespace-nowrap">P/A/H/L/WO</th>
              </tr>
            </thead>
            <tbody>
              {staff.length === 0 && (
                <tr><td colSpan={numDays + 2} className="text-center text-muted-foreground py-8">No active staff. Add staff in Staff Master.</td></tr>
              )}
              {staff.map((s) => {
                const sum = summary(s);
                return (
                  <tr key={s.id} className="border-b border-border/50">
                    <td className="sticky left-0 bg-card px-2 py-1.5 font-medium z-10 whitespace-nowrap w-px">
                      <div>{s.name}</div>
                      <div className="text-[10px] text-muted-foreground">{s.designation ?? ""}</div>
                    </td>
                    {days.map((d) => {
                      const dstr = `${month}-${String(d).padStart(2, "0")}`;
                      const rec = rowMap.get(`${s.id}|${dstr}`);
                      const status = rec?.status;
                      const isOff = !status && isScheduledWeekOff(dstr, s.weekly_off_days, !!s.alternate_week_off);
                      const isFuture = dstr > today;
                      return (
                        <td key={d} className="text-center p-0.5 min-w-[34px] sm:min-w-[40px]">
                          <button
                            disabled={!isAdmin || isFuture || isMonthLocked}
                            onClick={() => {
                              if (quickCycle) {
                                cycleStatus.mutate({ staff_id: s.id, date: dstr, current: status });
                              } else {
                                setSelectedCell({ staff: s, date: dstr, existing: rec ?? null });
                              }
                            }}
                            title={
                              rec?.check_in_time
                                ? `${rec.status} (${rec.check_in_time.slice(0, 5)}–${rec.check_out_time?.slice(0, 5) ?? "?"})`
                                : isOff
                                  ? "Scheduled Week Off"
                                  : undefined
                            }
                            className={cn(
                              "relative w-8 h-8 sm:w-9 sm:h-9 rounded text-[11px] font-bold border transition",
                              status
                                ? STATUS_COLOR[status]
                                : isOff
                                  ? "border-purple-500/40 bg-purple-500/15 text-purple-300"
                                  : "border-border/40 text-muted-foreground/40 hover:border-gold/40",
                              isFuture && "opacity-30 cursor-not-allowed",
                            )}
                          >
                            {status ? STATUS_GLYPH[status] : isOff ? "WO" : "·"}
                            {rec && (rec.overtime_minutes > 0 || rec.late_minutes > 0) && (
                              <span className={cn(
                                "absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full",
                                rec.overtime_minutes > 0 ? "bg-emerald-400" : "bg-amber-400",
                              )} />
                            )}
                          </button>
                        </td>
                      );
                    })}
                    <td className="text-center px-2 py-1.5 text-[11px] font-mono whitespace-nowrap">
                      <span className="text-emerald-400">{sum.p}</span>/
                      <span className="text-red-400">{sum.a}</span>/
                      <span className="text-amber-400">{sum.h}</span>/
                      <span className="text-sky-400">{sum.l}</span>/
                      <span className="text-purple-400">{sum.wo}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
          </TabsContent>
        </Tabs>
      </main>

      {selectedCell && (
        <PunchDetailDialog
          staff={selectedCell.staff}
          date={selectedCell.date}
          existing={selectedCell.existing}
          shifts={shifts.filter((sh) => sh.property_id === (selectedCell.staff.property_id ?? "hotel-excella"))}
          shiftById={shiftById}
          onClose={() => setSelectedCell(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["attendance"] });
            setSelectedCell(null);
          }}
        />
      )}

      {leaveDrawerOpen && (
        <LeaveRequestsDialog
          requests={leaveRequests}
          staffById={staffById}
          canEdit={isAdmin && !isMonthLocked}
          onClose={() => setLeaveDrawerOpen(false)}
          onReviewed={() => {
            qc.invalidateQueries({ queryKey: ["staff-leave-requests"] });
            qc.invalidateQueries({ queryKey: ["attendance"] });
          }}
        />
      )}
      <AttendanceRegisterScanDialog
        open={scanDialogOpen}
        onOpenChange={setScanDialogOpen}
        propertyId={activePropertyId}
        propertyName={activeProperty?.name || activePropertyId}
        onApplied={(_res, appliedMonth) => {
          const [y, m] = appliedMonth.split("-").map(Number);
          if (y && m) setMonthDate(new Date(y, m - 1, 1));
        }}
      />
    </div>
  );
}

function PunchDetailDialog({
  staff,
  date,
  existing,
  shifts,
  shiftById,
  onClose,
  onSaved,
}: {
  staff: StaffHrRow;
  date: string;
  existing: AttendanceRow | null;
  shifts: any[];
  shiftById: Map<string, any>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<AttendanceStatus>(existing?.status ?? "Present");
  const [shiftId, setShiftId] = useState<string>(existing?.shift_id ?? staff.default_shift_id ?? "");
  const [checkIn, setCheckIn] = useState<string>(existing?.check_in_time?.slice(0, 5) ?? "");
  const [checkOut, setCheckOut] = useState<string>(existing?.check_out_time?.slice(0, 5) ?? "");
  const [otApproved, setOtApproved] = useState<boolean>(existing?.overtime_approved ?? false);
  const [notes, setNotes] = useState<string>(existing?.notes ?? "");
  const [selfieUrl, setSelfieUrl] = useState<string | null>(null);

  const selectedShift = shiftId ? shiftById.get(shiftId) : undefined;
  const evalPreview = evaluatePunchAgainstShift({
    checkInTime: checkIn ? `${checkIn}:00` : null,
    checkOutTime: checkOut ? `${checkOut}:00` : null,
    shift: selectedShift,
  });

  const [lateFineOverride, setLateFineOverride] = useState<number>(
    existing ? Number(existing.late_fine_amount ?? 0) : evalPreview.lateFineAmount,
  );
  const [otMinsOverride, setOtMinsOverride] = useState<number>(
    existing ? Number(existing.overtime_minutes ?? 0) : evalPreview.overtimeMinutes,
  );

  function recalcFromShift(nextIn: string, nextOut: string, nextShiftId: string) {
    const sh = nextShiftId ? shiftById.get(nextShiftId) : undefined;
    const ev = evaluatePunchAgainstShift({
      checkInTime: nextIn ? `${nextIn}:00` : null,
      checkOutTime: nextOut ? `${nextOut}:00` : null,
      shift: sh,
    });
    setLateFineOverride(ev.lateFineAmount);
    setOtMinsOverride(ev.overtimeMinutes);
  }

  const save = useMutation({
    mutationFn: async () => {
      await upsertAttendance({
        staff_id: staff.id,
        date,
        status,
        shift_id: shiftId || null,
        check_in_time: checkIn ? `${checkIn}:00` : null,
        check_out_time: checkOut ? `${checkOut}:00` : null,
        late_minutes: evalPreview.lateMinutes,
        early_out_minutes: evalPreview.earlyOutMinutes,
        overtime_minutes: Math.max(0, Number(otMinsOverride) || 0),
        overtime_approved: otApproved,
        late_fine_amount: Math.max(0, Number(lateFineOverride) || 0),
        punch_method: existing?.punch_method ?? "manual",
        notes: notes.trim() || null,
      });
    },
    onSuccess: () => { toast.success("Attendance updated"); onSaved(); },
    onError: (e: any) => toast.error(e.message ?? "Failed to save"),
  });

  const remove = useMutation({
    mutationFn: () => deleteAttendance(staff.id, date),
    onSuccess: () => { toast.success("Cleared entry"); onSaved(); },
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{staff.name} — {date}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Status">
              <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as AttendanceStatus)}>
                <option value="Present">Present</option>
                <option value="HalfDay">Half Day</option>
                <option value="Absent">Absent</option>
                <option value="Leave">Leave</option>
              </select>
            </Field>
            <Field label="Shift">
              <select className={inputCls} value={shiftId} onChange={(e) => { setShiftId(e.target.value); recalcFromShift(checkIn, checkOut, e.target.value); }}>
                <option value="">Default (8h)</option>
                {shifts.map((sh) => <option key={sh.id} value={sh.id}>{sh.name} ({sh.start_time.slice(0, 5)}–{sh.end_time.slice(0, 5)})</option>)}
              </select>
            </Field>
            <Field label="Punch In">
              <input type="time" className={inputCls} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); recalcFromShift(e.target.value, checkOut, shiftId); }} />
            </Field>
            <Field label="Punch Out">
              <input type="time" className={inputCls} value={checkOut} onChange={(e) => { setCheckOut(e.target.value); recalcFromShift(checkIn, e.target.value, shiftId); }} />
            </Field>
            <Field label={`Late Fine (₹) · ${evalPreview.lateMinutes}m late`}>
              <input type="number" className={inputCls} value={lateFineOverride} onChange={(e) => setLateFineOverride(Number(e.target.value) || 0)} />
            </Field>
            <Field label="Overtime (mins)">
              <input type="number" className={inputCls} value={otMinsOverride} onChange={(e) => setOtMinsOverride(Number(e.target.value) || 0)} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={otApproved} onCheckedChange={setOtApproved} />
            Approve Overtime Pay ({(otMinsOverride / 60).toFixed(2)} hrs)
          </label>
          {existing?.punch_method && existing.punch_method !== "manual" && (
            <div className="rounded border border-border bg-muted/30 p-2.5 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-3.5 w-3.5 text-gold" />
                <span>Method: <b>{existing.punch_method}</b></span>
                {existing.geo_verified && <span className="text-emerald-400">GPS Verified</span>}
              </div>
              {existing.selfie_path && !selfieUrl && (
                <Button size="sm" variant="ghost" onClick={() => void signedKioskMediaUrl(existing.selfie_path!).then(setSelfieUrl)}>
                  View Selfie
                </Button>
              )}
            </div>
          )}
          {selfieUrl && <img src={selfieUrl} alt="Kiosk Selfie" className="w-32 h-32 object-cover rounded border border-border" />}
          <Field label="Notes">
            <textarea className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <DialogFooter className="gap-2">
          {existing && (
            <Button variant="ghost" className="text-red-400 mr-auto" onClick={() => remove.mutate()} disabled={remove.isPending}>
              Clear
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LeaveRequestsDialog({
  requests,
  staffById,
  canEdit,
  onClose,
  onReviewed,
}: {
  requests: any[];
  staffById: Map<string, StaffHrRow>;
  canEdit: boolean;
  onClose: () => void;
  onReviewed: () => void;
}) {
  const act = useMutation({
    mutationFn: async (opts: { req: any; decision: "Approved" | "Rejected" }) => {
      await reviewLeaveRequest({
        request: opts.req,
        staff: staffById.get(opts.req.staff_id) ?? null,
        decision: opts.decision,
      });
    },
    onSuccess: (_, vars) => {
      toast.success(`Leave ${vars.decision.toLowerCase()}`);
      onReviewed();
    },
    onError: (e: any) => toast.error(e.message ?? "Failed"),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Staff Leave Requests</DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto space-y-2">
          {requests.length === 0 && (
            <div className="text-center py-8 text-sm text-muted-foreground">No leave requests submitted yet.</div>
          )}
          {requests.map((r) => {
            const st = staffById.get(r.staff_id);
            return (
              <div key={r.id} className="rounded-lg border border-border p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-sm">{st?.name ?? "Staff"} · <span className="text-gold">{r.leave_type}</span></div>
                  <div className="text-muted-foreground">
                    {r.from_date} → {r.to_date} ({r.days_count} day{r.days_count > 1 ? "s" : ""})
                  </div>
                  {r.reason && <div className="mt-1 text-foreground/80">{r.reason}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <span className={cn(
                    "px-2 py-0.5 rounded border text-[10px]",
                    r.status === "Approved" ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                      : r.status === "Rejected" ? "border-red-500/40 bg-red-500/20 text-red-300"
                        : "border-amber-500/40 bg-amber-500/20 text-amber-300",
                  )}>
                    {r.status}
                  </span>
                  {canEdit && r.status === "Pending" && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => act.mutate({ req: r, decision: "Approved" })} disabled={act.isPending}>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Approve
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => act.mutate({ req: r, decision: "Rejected" })} disabled={act.isPending}>
                        <X className="h-3.5 w-3.5 text-red-400" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}
