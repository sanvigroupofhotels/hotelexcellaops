import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  Plus, Pencil, Search, Users as UsersIcon, BookOpen, FileText, ScanFace, Upload, CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";
import {
  listStaffHr, createStaffHr, updateStaffHr, listStaffShifts,
  listAttendance, listAdvances, listSalaryPayments, listLeaveRequests, getSalaryBasis,
  monthKey, monthRange,
  type StaffHrRow, type PayType,
} from "@/lib/staff-hr-api";
import { computeStaffMasterLiveBalances } from "@/lib/hrms-analytics-and-statutory";
import { NEW_STAFF_LEAVE_QUOTA_DEFAULTS } from "@/lib/my-hr-helpers";
import { listUsers } from "@/lib/users-admin-api";
import { useUserRole } from "@/hooks/use-role";
import { useProperty, resolveConcretePropertyId } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { PermissionGate } from "@/components/permission-gate";
import { StaffDocumentsSection } from "@/components/staff-documents-section";
import { FaceEnrollmentPanel } from "@/components/face-enrollment-panel";
import { PagarBookImportDialog } from "@/components/pagarbook-import-dialog";

export const Route = createFileRoute("/_authenticated/staff-management/master")({
  component: () => <PermissionGate permission="staff.master"><StaffPage /></PermissionGate>,
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type FormState = Partial<StaffHrRow> & { name: string };

const empty: FormState = {
  name: "", mobile: "", employee_code: "", designation: "", department: "",
  date_of_joining: null, pay_type: "monthly",
  basic_salary: null, monthly_salary: null, daily_rate: null, hourly_rate: null,
  hra_amount: 0, other_allowance: 0,
  default_shift_id: null, weekly_off_days: [0], alternate_week_off: false,
  pf_enabled: false, pf_employee_pct: 12, pf_employer_pct: 12,
  esi_enabled: false, esi_employee_pct: 0.75, esi_employer_pct: 3.25,
  pt_amount: 0, tds_amount: 0,
  bank_account_number: "", ifsc_code: "", upi_id: "",
  leave_quota_cl: NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_cl,
  leave_quota_sl: NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_sl,
  leave_quota_el: NEW_STAFF_LEAVE_QUOTA_DEFAULTS.leave_quota_el,
  auth_user_id: null,
  food_provided: false, accommodation_provided: false, geofence_required: true, active: true,
  available_in_cashbook: true, available_in_dues: true, available_in_complaints: true,
};

type ModalTab = "profile" | "statutory" | "shifts" | "face" | "documents";

function StaffPage() {
  const qc = useQueryClient();
  const { isAdmin } = useUserRole();
  const { activePropertyId, isAllPropertiesMode, properties } = useProperty();
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [open, setOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<StaffHrRow | null>(null);
  const [form, setForm] = useState<FormState>(empty);
  const [activeTab, setActiveTab] = useState<ModalTab>("profile");

  const { data: staff = [] } = useQuery({
    queryKey: ["staff-hr", activePropertyId],
    queryFn: () => listStaffHr(false, activePropertyId),
  });

  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ activeOnly: true, propertyId: activePropertyId }),
  });

  const currentMonth = monthKey(new Date());
  const currentRange = monthRange(currentMonth);

  const { data: monthAttendance = [] } = useQuery({
    queryKey: ["attendance", activePropertyId, currentRange.from, currentRange.to],
    queryFn: () => listAttendance({ from: currentRange.from, to: currentRange.to, propertyId: activePropertyId }),
  });

  const { data: advances = [] } = useQuery({
    queryKey: ["advances", activePropertyId],
    queryFn: () => listAdvances({ propertyId: activePropertyId }),
  });

  const { data: payments = [] } = useQuery({
    queryKey: ["salary-payments", activePropertyId, currentMonth],
    queryFn: () => listSalaryPayments({ month: currentMonth, propertyId: activePropertyId }),
  });

  const { data: approvedLeaves = [] } = useQuery({
    queryKey: ["staff-leave-requests", activePropertyId, "Approved"],
    queryFn: () => listLeaveRequests({ propertyId: activePropertyId, status: "Approved" }),
  });

  const { data: basisData } = useQuery({
    queryKey: ["salary-basis"],
    queryFn: getSalaryBasis,
  });

  const liveBalances = useMemo(
    () =>
      computeStaffMasterLiveBalances({
        staff,
        month: currentMonth,
        attendance: monthAttendance,
        advances,
        payments,
        leaveRequests: approvedLeaves,
        shifts,
        basis: basisData?.basis ?? "30",
      }),
    [staff, currentMonth, monthAttendance, advances, payments, approvedLeaves, shifts, basisData?.basis],
  );

  const { data: appUsers = [] } = useQuery({
    queryKey: ["admin-users-for-staff-link"],
    enabled: isAdmin,
    queryFn: listUsers,
  });

  const shiftById = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return staff.filter((s) => {
      if (!showInactive && !s.active) return false;
      if (!term) return true;
      return (
        s.name.toLowerCase().includes(term)
        || (s.employee_code ?? "").toLowerCase().includes(term)
        || (s.mobile ?? "").includes(term)
        || (s.designation ?? "").toLowerCase().includes(term)
        || (s.department ?? "").toLowerCase().includes(term)
      );
    });
  }, [staff, search, showInactive]);

  function openCreate() {
    setEditing(null);
    setForm({ ...empty, property_id: resolveConcretePropertyId(activePropertyId) });
    setActiveTab("profile");
    setOpen(true);
  }
  function openEdit(s: StaffHrRow) {
    setEditing(s);
    setForm({
      ...empty,
      ...s,
      geofence_required: s.geofence_required ?? true,
      weekly_off_days: Array.isArray(s.weekly_off_days) ? s.weekly_off_days : [0],
    });
    setActiveTab("profile");
    setOpen(true);
  }

  const save = useMutation({
    mutationFn: async () => {
      if (!form.name?.trim()) throw new Error("Name is required");
      const numOrNull = (v: any) => (v !== null && v !== undefined && v !== "" ? Number(v) : null);
      const numOrZero = (v: any) => (v !== null && v !== undefined && v !== "" ? Number(v) : 0);
      const payload: any = {
        name: form.name.trim(),
        mobile: form.mobile?.trim() || null,
        employee_code: form.employee_code?.trim() || null,
        designation: form.designation?.trim() || null,
        department: form.department?.trim() || null,
        date_of_joining: form.date_of_joining || null,
        pay_type: (form.pay_type as PayType) || "monthly",
        basic_salary: numOrNull(form.basic_salary),
        monthly_salary: numOrNull(form.monthly_salary),
        daily_rate: numOrNull(form.daily_rate),
        hourly_rate: numOrNull(form.hourly_rate),
        hra_amount: numOrZero(form.hra_amount),
        other_allowance: numOrZero(form.other_allowance),
        default_shift_id: form.default_shift_id || null,
        weekly_off_days: Array.isArray(form.weekly_off_days) ? form.weekly_off_days : [0],
        alternate_week_off: !!form.alternate_week_off,
        pf_enabled: !!form.pf_enabled,
        pf_employee_pct: numOrZero(form.pf_employee_pct ?? 12),
        pf_employer_pct: numOrZero(form.pf_employer_pct ?? 12),
        esi_enabled: !!form.esi_enabled,
        esi_employee_pct: numOrZero(form.esi_employee_pct ?? 0.75),
        esi_employer_pct: numOrZero(form.esi_employer_pct ?? 3.25),
        pt_amount: numOrZero(form.pt_amount),
        tds_amount: numOrZero(form.tds_amount),
        bank_account_number: form.bank_account_number?.trim() || null,
        ifsc_code: form.ifsc_code?.trim().toUpperCase() || null,
        upi_id: form.upi_id?.trim() || null,
        leave_quota_cl: numOrZero(form.leave_quota_cl ?? 0),
        leave_quota_sl: numOrZero(form.leave_quota_sl ?? 0),
        leave_quota_el: numOrZero(form.leave_quota_el ?? 0),
        auth_user_id: form.auth_user_id || null,
        food_provided: !!form.food_provided,
        accommodation_provided: !!form.accommodation_provided,
        geofence_required: form.geofence_required ?? true,
        active: form.active ?? true,
        available_in_cashbook: form.available_in_cashbook ?? true,
        available_in_dues: form.available_in_dues ?? true,
        available_in_complaints: form.available_in_complaints ?? true,
        property_id: resolveConcretePropertyId(form.property_id ?? activePropertyId),
      };
      if (editing) await updateStaffHr(editing.id, payload);
      else await createStaffHr(payload);
    },
    onSuccess: () => {
      toast.success(editing ? "Staff updated" : "Staff added");
      qc.invalidateQueries({ queryKey: ["staff-hr"] });
      qc.invalidateQueries({ queryKey: ["staff-hr-active"] });
      setOpen(false);
    },
    onError: (e: any) => toast.error(e.message ?? "Failed to save"),
  });

  function toggleFormWeekOff(dayIdx: number) {
    const curr = Array.isArray(form.weekly_off_days) ? form.weekly_off_days : [0];
    const next = curr.includes(dayIdx) ? curr.filter((d) => d !== dayIdx) : [...curr, dayIdx].sort();
    setForm({ ...form, weekly_off_days: next });
  }

  const formPropId = resolveConcretePropertyId(form.property_id ?? activePropertyId);
  const propShifts = shifts.filter((sh) => sh.property_id === formPropId);

  return (
    <div className="min-h-screen">
      <Topbar title="Staff Master" subtitle="Manage employees, pay models, statutory PF/ESI, shifts & Face ID" />
      <main className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <UsersIcon className="h-5 w-5 text-gold" />
            <h1 className="font-display text-2xl">Staff Master</h1>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Upload className="h-4 w-4" /> Import from PagarBook
              </Button>
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" /> Add Staff
              </Button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative w-full sm:flex-1 min-w-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="Search name, code, mobile..." value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={showInactive} onCheckedChange={setShowInactive} /> Show inactive
          </label>
        </div>

        {/* Mobile Staff Cards */}
        <div className="md:hidden space-y-3">
          {filtered.length === 0 && (
            <div className="luxe-card rounded-xl p-8 text-center text-sm text-muted-foreground">No staff</div>
          )}
          {filtered.map((s) => {
            const shift = s.default_shift_id ? shiftById.get(s.default_shift_id) : undefined;
            const payAmount = s.pay_type === "daily"
              ? (s.daily_rate != null ? `₹${Number(s.daily_rate).toLocaleString()}/d` : "—")
              : s.pay_type === "hourly"
                ? (s.hourly_rate != null ? `₹${Number(s.hourly_rate).toLocaleString()}/h` : "—")
                : (s.monthly_salary != null ? `₹${Number(s.monthly_salary).toLocaleString()}/m` : "—");
            const bal = liveBalances.get(s.id);
            return (
              <div key={s.id} className="luxe-card rounded-xl p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm">{s.name}</span>
                      {s.employee_code && (
                        <span className="font-mono text-[10px] text-muted-foreground border border-border rounded px-1.5 py-0.5">
                          {s.employee_code}
                        </span>
                      )}
                      {s.auth_user_id && (
                        <span className="inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                          ESS
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {s.designation ?? "Staff"} {s.department ? `· ${s.department}` : ""} · {shift?.name ?? "Default"} · {payAmount}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Link to="/staff/$id/ledger" params={{ id: s.id }}>
                      <Button variant="ghost" size="icon" title="Ledger"><BookOpen className="h-4 w-4" /></Button>
                    </Link>
                    {isAdmin && (
                      <Button variant="ghost" size="icon" onClick={() => openEdit(s)} title="Edit">
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-border/50">
                  <div className="rounded-md bg-muted/30 px-2 py-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Att ({currentMonth.slice(5)})</div>
                    <div className="font-mono font-medium mt-0.5 tabular-nums">
                      P:{bal?.presentDays ?? 0} · HD:{bal?.halfDayCount ?? 0} · AB:{bal?.absentDays ?? 0}
                    </div>
                  </div>
                  <div className="rounded-md bg-muted/30 px-2 py-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Advance</div>
                    <div className={`font-medium mt-0.5 tabular-nums ${(bal?.outstandingAdvance ?? 0) > 0 ? "text-amber-400" : "text-foreground"}`}>
                      ₹{(bal?.outstandingAdvance ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-md bg-muted/30 px-2 py-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Net Pending</div>
                    <div className="font-medium mt-0.5 tabular-nums text-gold">
                      ₹{(bal?.netPendingSalary ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Staff Table */}
        <div className="hidden md:block rounded-md border border-border overflow-x-auto bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Designation</TableHead>
                <TableHead>Shift</TableHead>
                <TableHead>Pay Basis</TableHead>
                <TableHead className="text-right">Rate / Salary</TableHead>
                <TableHead className="text-center">Month Att. (P/HD/AB)</TableHead>
                <TableHead className="text-right">Advance Bal.</TableHead>
                <TableHead className="text-right">Net Pending</TableHead>
                <TableHead className="text-center">Face ID</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 && (
                <TableRow><TableCell colSpan={12} className="text-center text-muted-foreground py-8">No staff</TableCell></TableRow>
              )}
              {filtered.map((s) => {
                const shift = s.default_shift_id ? shiftById.get(s.default_shift_id) : undefined;
                const bal = liveBalances.get(s.id);
                const payAmount = s.pay_type === "daily"
                  ? (s.daily_rate != null ? `₹${Number(s.daily_rate).toLocaleString()}/d` : "—")
                  : s.pay_type === "hourly"
                    ? (s.hourly_rate != null ? `₹${Number(s.hourly_rate).toLocaleString()}/h` : "—")
                    : (s.monthly_salary != null ? `₹${Number(s.monthly_salary).toLocaleString()}/m` : "—");
                return (
                  <TableRow key={s.id}>
                    <TableCell className="font-mono text-xs">{s.employee_code ?? "—"}</TableCell>
                    <TableCell className="font-medium">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{s.name}</span>
                        {isAllPropertiesMode && s.property_id && (
                          <span className="inline-flex items-center rounded border border-gold/30 bg-gold-soft/30 px-1.5 py-0.5 text-[10px] font-medium text-gold">
                            {getPropertyDisplayName(s.property_id)}
                          </span>
                        )}
                        {s.auth_user_id && (
                          <span className="inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                            ESS
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground">{s.mobile ?? ""}</div>
                    </TableCell>
                    <TableCell>
                      <div>{s.designation ?? "—"}</div>
                      <div className="text-[11px] text-muted-foreground">{s.department ?? ""}</div>
                    </TableCell>
                    <TableCell className="text-xs">{shift?.name ?? "Default"}</TableCell>
                    <TableCell className="text-xs uppercase">{s.pay_type ?? "monthly"}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{payAmount}</TableCell>
                    <TableCell className="text-center font-mono text-xs tabular-nums whitespace-nowrap">
                      <span className="text-emerald-400">{bal?.presentDays ?? 0}P</span>
                      {" / "}
                      <span className="text-amber-400">{bal?.halfDayCount ?? 0}HD</span>
                      {" / "}
                      <span className="text-red-400">{bal?.absentDays ?? 0}AB</span>
                    </TableCell>
                    <TableCell className={`text-right font-mono text-xs tabular-nums ${(bal?.outstandingAdvance ?? 0) > 0 ? "text-amber-400" : "text-muted-foreground"}`}>
                      ₹{(bal?.outstandingAdvance ?? 0).toLocaleString("en-IN")}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs font-semibold tabular-nums text-gold">
                      ₹{(bal?.netPendingSalary ?? 0).toLocaleString("en-IN")}
                    </TableCell>
                    <TableCell className="text-center">
                      {Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" /> Enrolled
                        </span>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className={s.active ? "text-emerald-500 text-xs" : "text-muted-foreground text-xs"}>
                        {s.active ? "Active" : "Inactive"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Link to="/staff/$id/ledger" params={{ id: s.id }}>
                          <Button variant="ghost" size="icon" title="Ledger"><BookOpen className="h-4 w-4" /></Button>
                        </Link>
                        {isAdmin && (
                          <Button variant="ghost" size="icon" onClick={() => openEdit(s)} title="Edit">
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </main>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl w-[calc(100vw-1rem)] sm:w-full max-h-[92vh] p-0 gap-0 flex flex-col">
          <DialogHeader className="px-4 sm:px-6 py-4 border-b border-border flex-shrink-0">
            <DialogTitle>{editing ? `Edit Staff — ${editing.name}` : "Add Staff"}</DialogTitle>
          </DialogHeader>

          <div className="px-4 sm:px-6 pt-3 flex gap-1 border-b border-border overflow-x-auto flex-shrink-0">
            {([
              { id: "profile", label: "Profile & Pay" },
              { id: "statutory", label: "Salary & Statutory" },
              { id: "shifts", label: "Shift & Week-Offs" },
              ...(editing && isAdmin
                ? [
                    { id: "face", label: "Face ID", icon: ScanFace },
                    { id: "documents", label: "Documents", icon: FileText },
                  ]
                : []),
            ] as Array<{ id: ModalTab; label: string; icon?: any }>).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={
                    "px-3 py-2 text-xs uppercase tracking-wider rounded-t-md border-b-2 transition whitespace-nowrap inline-flex items-center gap-1 " +
                    (activeTab === t.id
                      ? "border-gold text-gold"
                      : "border-transparent text-muted-foreground hover:text-foreground")
                  }
                >
                  {Icon && <Icon className="h-3 w-3" />} {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
            {activeTab === "profile" && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Employee Code">
                    <input className={inputCls} value={form.employee_code ?? ""} onChange={(e) => setForm({ ...form, employee_code: e.target.value })} />
                  </Field>
                  {(isAllPropertiesMode || !!editing) && properties.length > 0 && (
                    <Field label="Property *">
                      <select className={inputCls} value={formPropId} onChange={(e) => setForm({ ...form, property_id: e.target.value })}>
                        {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </Field>
                  )}
                  <Field label="Full Name *">
                    <input className={inputCls} value={form.name ?? ""} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </Field>
                  <Field label="Mobile">
                    <input className={inputCls} value={form.mobile ?? ""} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />
                  </Field>
                  <Field label="Designation">
                    <input className={inputCls} value={form.designation ?? ""} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
                  </Field>
                  <Field label="Department">
                    <input className={inputCls} value={form.department ?? ""} onChange={(e) => setForm({ ...form, department: e.target.value })} />
                  </Field>
                  <Field label="Date of Joining">
                    <input type="date" className={inputCls} value={form.date_of_joining ?? ""} onChange={(e) => setForm({ ...form, date_of_joining: e.target.value || null })} />
                  </Field>
                  <Field label="Pay Basis">
                    <select className={inputCls} value={form.pay_type ?? "monthly"} onChange={(e) => setForm({ ...form, pay_type: e.target.value as PayType })}>
                      <option value="monthly">Monthly Salaried</option>
                      <option value="daily">Daily Wage</option>
                      <option value="hourly">Hourly Rate</option>
                    </select>
                  </Field>
                  {(form.pay_type ?? "monthly") === "monthly" && (
                    <Field label="Monthly Salary (₹)">
                      <input type="number" inputMode="decimal" className={inputCls} value={form.monthly_salary as any ?? ""} onChange={(e) => setForm({ ...form, monthly_salary: e.target.value === "" ? null : Number(e.target.value) })} />
                    </Field>
                  )}
                  {form.pay_type === "daily" && (
                    <Field label="Daily Wage Rate (₹ / day)">
                      <input type="number" inputMode="decimal" className={inputCls} value={form.daily_rate as any ?? ""} onChange={(e) => setForm({ ...form, daily_rate: e.target.value === "" ? null : Number(e.target.value) })} />
                    </Field>
                  )}
                  {form.pay_type === "hourly" && (
                    <Field label="Hourly Rate (₹ / hr)">
                      <input type="number" inputMode="decimal" className={inputCls} value={form.hourly_rate as any ?? ""} onChange={(e) => setForm({ ...form, hourly_rate: e.target.value === "" ? null : Number(e.target.value) })} />
                    </Field>
                  )}
                  <Field label="Link HEOS Login (Self-Service / My HR)">
                    <select className={inputCls} value={form.auth_user_id ?? ""} onChange={(e) => setForm({ ...form, auth_user_id: e.target.value || null })}>
                      <option value="">Not linked</option>
                      {appUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.display_name || u.email || u.username} ({u.role})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Bank Account Number">
                    <input className={inputCls} value={form.bank_account_number ?? ""} onChange={(e) => setForm({ ...form, bank_account_number: e.target.value })} />
                  </Field>
                  <Field label="IFSC Code">
                    <input className={inputCls} value={form.ifsc_code ?? ""} onChange={(e) => setForm({ ...form, ifsc_code: e.target.value })} />
                  </Field>
                  <Field label="UPI ID">
                    <input className={inputCls} value={form.upi_id ?? ""} onChange={(e) => setForm({ ...form, upi_id: e.target.value })} />
                  </Field>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={!!form.food_provided} onCheckedChange={(v) => setForm({ ...form, food_provided: v })} /> Food provided
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={!!form.accommodation_provided} onCheckedChange={(v) => setForm({ ...form, accommodation_provided: v })} /> Accommodation provided
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={form.active ?? true} onCheckedChange={(v) => setForm({ ...form, active: v })} /> Active
                  </label>
                  <label className="flex flex-wrap items-center gap-2 text-sm font-medium sm:col-span-2">
                    <Switch
                      checked={form.geofence_required ?? true}
                      onCheckedChange={(v) => setForm({ ...form, geofence_required: v })}
                    />
                    <span>Require Geofencing for Attendance</span>
                    <span className="text-[11px] text-muted-foreground font-normal">
                      (If disabled, this staff member can punch attendance even outside property GPS radius)
                    </span>
                  </label>
                </div>
                <div className="mt-3 rounded-md border border-border bg-muted/30 p-3 space-y-2">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Availability in dropdowns</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={form.available_in_cashbook ?? true} onCheckedChange={(v) => setForm({ ...form, available_in_cashbook: v })} /> Cashbook
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={form.available_in_dues ?? true} onCheckedChange={(v) => setForm({ ...form, available_in_dues: v })} /> Due Collection
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={form.available_in_complaints ?? true} onCheckedChange={(v) => setForm({ ...form, available_in_complaints: v })} /> Complaint Assignment
                    </label>
                  </div>
                </div>
              </>
            )}

            {activeTab === "statutory" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Basic Salary Component (₹)">
                  <input type="number" className={inputCls} value={form.basic_salary as any ?? ""} onChange={(e) => setForm({ ...form, basic_salary: e.target.value === "" ? null : Number(e.target.value) })} />
                </Field>
                <Field label="HRA Component (₹)">
                  <input type="number" className={inputCls} value={form.hra_amount ?? 0} onChange={(e) => setForm({ ...form, hra_amount: Number(e.target.value) || 0 })} />
                </Field>
                <Field label="Other Allowances (₹)">
                  <input type="number" className={inputCls} value={form.other_allowance ?? 0} onChange={(e) => setForm({ ...form, other_allowance: Number(e.target.value) || 0 })} />
                </Field>
                <Field label="Professional Tax / PT (₹ / mo)">
                  <input type="number" className={inputCls} value={form.pt_amount ?? 0} onChange={(e) => setForm({ ...form, pt_amount: Number(e.target.value) || 0 })} />
                </Field>
                <Field label="Monthly TDS (₹ / mo)">
                  <input type="number" className={inputCls} value={form.tds_amount ?? 0} onChange={(e) => setForm({ ...form, tds_amount: Number(e.target.value) || 0 })} />
                </Field>
                <div className="sm:col-span-2 border-t border-border/50 pt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex items-center gap-2 text-sm sm:col-span-3">
                    <Switch checked={!!form.pf_enabled} onCheckedChange={(v) => setForm({ ...form, pf_enabled: v })} /> Enable Provident Fund (PF)
                  </label>
                  {form.pf_enabled && (
                    <>
                      <Field label="Employee PF (%)"><input type="number" step="0.1" className={inputCls} value={form.pf_employee_pct ?? 12} onChange={(e) => setForm({ ...form, pf_employee_pct: Number(e.target.value) || 0 })} /></Field>
                      <Field label="Employer PF (%)"><input type="number" step="0.1" className={inputCls} value={form.pf_employer_pct ?? 12} onChange={(e) => setForm({ ...form, pf_employer_pct: Number(e.target.value) || 0 })} /></Field>
                    </>
                  )}
                </div>
                <div className="sm:col-span-2 border-t border-border/50 pt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex items-center gap-2 text-sm sm:col-span-3">
                    <Switch checked={!!form.esi_enabled} onCheckedChange={(v) => setForm({ ...form, esi_enabled: v })} /> Enable ESI Deduction
                  </label>
                  {form.esi_enabled && (
                    <>
                      <Field label="Employee ESI (%)"><input type="number" step="0.05" className={inputCls} value={form.esi_employee_pct ?? 0.75} onChange={(e) => setForm({ ...form, esi_employee_pct: Number(e.target.value) || 0 })} /></Field>
                      <Field label="Employer ESI (%)"><input type="number" step="0.05" className={inputCls} value={form.esi_employer_pct ?? 3.25} onChange={(e) => setForm({ ...form, esi_employer_pct: Number(e.target.value) || 0 })} /></Field>
                    </>
                  )}
                </div>
                <div className="sm:col-span-2 border-t border-border/50 pt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Field label="Annual Casual Leave (CL)"><input type="number" step="0.5" className={inputCls} value={form.leave_quota_cl ?? 0} onChange={(e) => setForm({ ...form, leave_quota_cl: Number(e.target.value) || 0 })} /></Field>
                  <Field label="Annual Sick Leave (SL)"><input type="number" step="0.5" className={inputCls} value={form.leave_quota_sl ?? 0} onChange={(e) => setForm({ ...form, leave_quota_sl: Number(e.target.value) || 0 })} /></Field>
                  <Field label="Annual Earned Leave (EL)"><input type="number" step="0.5" className={inputCls} value={form.leave_quota_el ?? 0} onChange={(e) => setForm({ ...form, leave_quota_el: Number(e.target.value) || 0 })} /></Field>
                </div>
              </div>
            )}

            {activeTab === "shifts" && (
              <div className="space-y-4">
                <Field label="Default Assigned Shift">
                  <select className={inputCls} value={form.default_shift_id ?? ""} onChange={(e) => setForm({ ...form, default_shift_id: e.target.value || null })}>
                    <option value="">Unassigned (8h standard)</option>
                    {propShifts.map((sh) => (
                      <option key={sh.id} value={sh.id}>
                        {sh.name} ({sh.start_time.slice(0, 5)} – {sh.end_time.slice(0, 5)}{sh.is_overnight ? ", Overnight" : ""})
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="space-y-2">
                  <div className="text-xs uppercase tracking-wider text-muted-foreground">Scheduled Weekly Off Days (No Absent Deduction)</div>
                  <div className="flex flex-wrap gap-2">
                    {WEEKDAYS.map((lbl, idx) => {
                      const active = (form.weekly_off_days ?? [0]).includes(idx);
                      return (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => toggleFormWeekOff(idx)}
                          className={
                            "px-3 py-1.5 rounded-md text-xs border transition " +
                            (active ? "bg-gold/20 border-gold/40 text-gold font-medium" : "border-border text-muted-foreground")
                          }
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm pt-2">
                  <Switch checked={!!form.alternate_week_off} onCheckedChange={(v) => setForm({ ...form, alternate_week_off: v })} />
                  Alternate Saturdays Off (2nd & 4th Saturday)
                </label>
              </div>
            )}

            {activeTab === "face" && editing && (
              <FaceEnrollmentPanel
                staff={editing}
                onChanged={(updated) => {
                  setEditing(updated);
                  qc.invalidateQueries({ queryKey: ["staff-hr"] });
                  qc.invalidateQueries({ queryKey: ["staff-hr-active"] });
                }}
              />
            )}

            {activeTab === "documents" && editing && <StaffDocumentsSection staffId={editing.id} />}
          </div>

          <DialogFooter className="px-4 sm:px-6 py-3 border-t border-border bg-background flex-shrink-0 sticky bottom-0 gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} className="flex-1 sm:flex-none">Cancel</Button>
            {activeTab !== "documents" && activeTab !== "face" && (
              <Button onClick={() => save.mutate()} disabled={save.isPending} className="flex-1 sm:flex-none">
                {save.isPending ? "Saving..." : (editing ? "Update" : "Add")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {importOpen && (
        <PagarBookImportDialog
          propertyId={resolveConcretePropertyId(activePropertyId)}
          propertyName={getPropertyDisplayName(resolveConcretePropertyId(activePropertyId))}
          existingStaff={staff.filter((s) => s.property_id === resolveConcretePropertyId(activePropertyId))}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            qc.invalidateQueries({ queryKey: ["staff-hr"] });
            qc.invalidateQueries({ queryKey: ["staff-hr-active"] });
            qc.invalidateQueries({ queryKey: ["advances"] });
            setImportOpen(false);
          }}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}
