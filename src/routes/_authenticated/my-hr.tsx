import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Building2, CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Clock,
  FileDown, FileText, Landmark, Loader2, Lock, LogIn, LogOut, MapPin, Receipt, Save, ScanFace, Shield, UserCheck, X,
} from "lucide-react";
import { toast } from "sonner";
import { PermissionGate } from "@/components/permission-gate";
import { useUserRole } from "@/hooks/use-role";
import { FaceEnrollmentPanel } from "@/components/face-enrollment-panel";
import { StaffDocumentsSection } from "@/components/staff-documents-section";
import {
  cancelMyLeaveRequest,
  getMyHrBundle,
  recordUniversalKioskPunchFn,
  submitMyLeaveRequest,
  updateMyHrProfileFn,
} from "@/lib/my-hr.functions";
import { formatWeekOffDays } from "@/lib/my-hr-helpers";
import { monthKey, monthRange } from "@/lib/staff-hr-api";
import { computeSalaryV2, haversineDistanceMeters, type LeaveType } from "@/lib/payroll-engine";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";
import { DEFAULT_HR_SETTINGS } from "@/lib/app-settings-api";
import { downloadSalarySlipPdf } from "@/lib/salary-slip-pdf";
import { cn, toLocalYMD } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/my-hr")({
  component: GatedMyHrPage,
});

function GatedMyHrPage() {
  const { isKitchen, isLoading: roleLoading } = useUserRole();
  if (roleLoading) {
    return (
      <div className="p-20 flex justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }
  if (isKitchen) return <Navigate to="/kitchen" />;
  return (
    <PermissionGate permission="staff.self_service">
      <MyHrPage />
    </PermissionGate>
  );
}

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";

function inr(n: number) {
  return `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

type MyHrTab = "profile" | "slips" | "attendance";

function MyHrPage() {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<MyHrTab>("profile");
  const [monthDate, setMonthDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d;
  });
  const month = monthKey(monthDate);
  const [leaveOpen, setLeaveOpen] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["my-hr-bundle", month],
    queryFn: () => getMyHrBundle({ data: { month } }),
  });

  const [leaveType, setLeaveType] = useState<LeaveType>("CL");
  const [fromDate, setFromDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");

  const [bankAcct, setBankAcct] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [upiId, setUpiId] = useState("");

  const staffRecord = data?.linked ? data.staff : null;

  useEffect(() => {
    if (!staffRecord) return;
    setBankAcct(staffRecord.bank_account_number ?? "");
    setBankIfsc(staffRecord.ifsc_code ?? "");
    setUpiId(staffRecord.upi_id ?? "");
  }, [staffRecord?.id, staffRecord?.bank_account_number, staffRecord?.ifsc_code, staffRecord?.upi_id]);

  const saveBank = useMutation({
    mutationFn: () =>
      updateMyHrProfileFn({
        data: {
          bank_account_no: bankAcct,
          bank_ifsc: bankIfsc,
          upi_id: upiId,
        },
      }),
    onSuccess: () => {
      toast.success("Bank & UPI details saved");
      qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save bank details"),
  });

  const applyLeave = useMutation({
    mutationFn: () =>
      submitMyLeaveRequest({
        data: { leave_type: leaveType, from_date: fromDate, to_date: toDate, reason },
      }),
    onSuccess: () => {
      toast.success("Leave request submitted");
      setLeaveOpen(false);
      setReason("");
      qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to submit leave request"),
  });

  const cancelLeave = useMutation({
    mutationFn: (id: string) => cancelMyLeaveRequest({ data: { id } }),
    onSuccess: () => {
      toast.success("Leave request cancelled");
      qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to cancel"),
  });

  const todayYmd = toLocalYMD();

  const selfPunch = useMutation({
    mutationFn: async () => {
      if (!staffRecord) throw new Error("Profile not linked");
      const hrSettings = data?.hrSettings ?? DEFAULT_HR_SETTINGS;
      const needsGeofence = staffRecord.geofence_required ?? true;
      let gps: { lat: number; lng: number; distanceMeters: number | null; verified: boolean } | null = null;

      if (needsGeofence) {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
          throw new Error("GPS location required for geo-fenced attendance");
        }
        const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 10000,
          });
        }).catch(() => {
          throw new Error("Unable to read GPS location — allow location access to clock in/out");
        });

        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        let dist: number | null = null;
        let verified = true;
        if (hrSettings.geo_fence_enabled && hrSettings.property_lat != null && hrSettings.property_lng != null) {
          dist = Math.round(haversineDistanceMeters(lat, lng, hrSettings.property_lat, hrSettings.property_lng));
          verified = dist <= (hrSettings.geo_radius_meters || 150);
        }
        gps = { lat, lng, distanceMeters: dist, verified };
      }

      assertStaffKioskGeofence({
        geoFenceEnabled: hrSettings.geo_fence_enabled,
        geoRadiusMeters: hrSettings.geo_radius_meters,
        staffGeofenceRequired: needsGeofence,
        gps,
        method: "self_kiosk",
      });

      const now = new Date();
      const timeNow = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:00`;
      const todayAtt = (data?.attendance ?? []).find((a: any) => a.date === todayYmd);
      const action: "in" | "out" = todayAtt?.check_in_time && !todayAtt?.check_out_time ? "out" : "in";

      const res = await recordUniversalKioskPunchFn({
        data: {
          staffId: staffRecord.id,
          dateYmd: todayYmd,
          timeHHMM: timeNow,
          method: "self_kiosk",
          action,
          lat: gps?.lat ?? null,
          lng: gps?.lng ?? null,
          gpsVerified: needsGeofence ? (gps?.verified ?? false) : true,
          distanceMeters: gps?.distanceMeters ?? null,
        },
      });
      return { ...res, time: timeNow.slice(0, 5) };
    },
    onSuccess: (res) => {
      toast.success(`Clocked ${res.direction.toUpperCase()} at ${res.time}`);
      qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
      qc.invalidateQueries({ queryKey: ["universal-kiosk-data"] });
      qc.invalidateQueries({ queryKey: ["attendance"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Clock punch failed"),
  });

  function shiftMonth(delta: number) {
    const d = new Date(monthDate);
    d.setMonth(d.getMonth() + delta);
    d.setDate(1);
    setMonthDate(d);
  }

  if (isLoading) {
    return (
      <div className="min-h-screen">
        <Topbar title="My HR & Payslips" subtitle="Self-service profile, KYC, attendance, leaves & salary slips" />
        <div className="p-20 flex justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-gold" />
        </div>
      </div>
    );
  }

  if (!data?.linked || !data.staff) {
    return (
      <div className="min-h-screen">
        <Topbar title="My HR & Payslips" subtitle="Self-service profile, KYC, attendance, leaves & salary slips" />
        <main className="p-6 max-w-2xl mx-auto">
          <div className="luxe-card rounded-xl p-6 text-center space-y-2">
            <UserCheck className="h-8 w-8 text-gold mx-auto" />
            <h2 className="font-display text-xl">Profile Not Linked Yet</h2>
            <p className="text-sm text-muted-foreground">
              Ask your Property Admin to link your login under{" "}
              <b>Staff Management → Staff Master → Edit Staff → Link HEOS Login</b>.
            </p>
          </div>
        </main>
      </div>
    );
  }

  const st = data.staff;
  const assignedShift = (data.shifts ?? []).find((sh: any) => sh.id === st.default_shift_id);
  const shiftLabel = assignedShift
    ? `${assignedShift.name} (${assignedShift.start_time?.slice(0, 5)} – ${assignedShift.end_time?.slice(0, 5)})`
    : "Standard / Unassigned";
  const weekOffLabel = formatWeekOffDays(st.weekly_off_days);

  const todayAtt = (data.attendance ?? []).find((a: any) => a.date === todayYmd);
  const isClockedInOnly = Boolean(todayAtt?.check_in_time && !todayAtt?.check_out_time);

  const tabs: Array<{ id: MyHrTab; label: string; icon: any }> = [
    { id: "profile", label: "My Profile & KYC", icon: UserCheck },
    { id: "attendance", label: "Attendance & Leaves", icon: CalendarDays },
    { id: "slips", label: "My Salary Slips", icon: Receipt },
  ];

  return (
    <div className="min-h-screen">
      <Topbar
        title={`${st.name} · My HR`}
        subtitle={`${st.designation ?? "Staff"} · ${data.property?.name ?? "HEOS"}`}
      />
      <main className="p-4 md:p-6 max-w-6xl mx-auto space-y-6">
        {/* Top Bar: Tabs + Quick Leave Action */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5 rounded-lg border border-border bg-card/60 p-1">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium transition",
                    active
                      ? "bg-gold/20 text-gold border border-gold/40"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/40 border border-transparent",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <Button onClick={() => setLeaveOpen(true)}>
            <CalendarPlus className="h-4 w-4" /> Apply for Leave
          </Button>
        </div>

        {/* Tab 1: My Profile & KYC */}
        {activeTab === "profile" && (
          <div className="space-y-6">
            {/* Protected / Read-Only Employment Details */}
            <div className="luxe-card rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base flex items-center gap-2">
                    <Shield className="h-4 w-4 text-gold" /> Employment Profile
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Managed by Property Admin. Contact HR or Reception for corrections.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground">
                  <Lock className="h-3 w-3" /> Read-Only
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
                <ReadOnlyField label="Full Name" value={st.name} />
                <ReadOnlyField label="Mobile" value={st.mobile ?? "—"} />
                <ReadOnlyField label="Designation" value={st.designation ?? "—"} />
                <ReadOnlyField label="Department" value={st.department ?? "—"} />
                <ReadOnlyField label="Date of Joining" value={st.date_of_joining ?? "—"} />
                <ReadOnlyField
                  label="Property"
                  value={data.property?.name ?? st.property_id ?? "—"}
                  icon={<Building2 className="h-3.5 w-3.5 text-gold" />}
                />
                <ReadOnlyField
                  label="Assigned Shift"
                  value={shiftLabel}
                  icon={<Clock className="h-3.5 w-3.5 text-gold" />}
                />
                <ReadOnlyField
                  label="Weekly Off"
                  value={st.alternate_week_off ? `${weekOffLabel} + Alt Sat` : weekOffLabel}
                />
              </div>
            </div>

            {/* Editable Bank & UPI Details */}
            <div className="luxe-card rounded-xl p-5 space-y-4">
              <div>
                <h3 className="font-display text-base flex items-center gap-2">
                  <Landmark className="h-4 w-4 text-gold" /> Bank & UPI Payout Details
                </h3>
                <p className="text-xs text-muted-foreground">
                  Used for monthly NEFT/RTGS salary transfers and UPI payouts.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">
                    Bank Account Number
                  </div>
                  <input
                    className={inputCls}
                    value={bankAcct}
                    maxLength={40}
                    onChange={(e) => setBankAcct(e.target.value)}
                    placeholder="e.g. 123456789012"
                  />
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">
                    Bank IFSC Code
                  </div>
                  <input
                    className={inputCls}
                    value={bankIfsc}
                    maxLength={20}
                    onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                    placeholder="e.g. SBIN0001234"
                  />
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">
                    UPI ID
                  </div>
                  <input
                    className={inputCls}
                    value={upiId}
                    maxLength={60}
                    onChange={(e) => setUpiId(e.target.value)}
                    placeholder="e.g. name@okaxis"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => saveBank.mutate()} disabled={saveBank.isPending}>
                  <Save className="h-4 w-4" />
                  {saveBank.isPending ? "Saving..." : "Save Bank Details"}
                </Button>
              </div>
            </div>

            {/* Face ID Enrollment Card */}
            <div className="luxe-card rounded-xl p-5 space-y-3">
              <div>
                <h3 className="font-display text-base flex items-center gap-2">
                  <ScanFace className="h-4 w-4 text-gold" /> Face ID Attendance Enrollment
                </h3>
                <p className="text-xs text-muted-foreground">
                  Take a quick selfie or upload a front-facing portrait for contactless kiosk check-in.
                </p>
              </div>
              <FaceEnrollmentPanel
                staff={st}
                selfService
                onChanged={() => {
                  qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
                }}
              />
            </div>

            {/* KYC Documents Upload */}
            <div className="luxe-card rounded-xl p-5 space-y-3">
              <div>
                <h3 className="font-display text-base flex items-center gap-2">
                  <FileText className="h-4 w-4 text-gold" /> My KYC & Personal Documents
                </h3>
                <p className="text-xs text-muted-foreground">
                  Upload Aadhaar, PAN, Driving License, or other verification documents (PDF, JPG, PNG).
                </p>
              </div>
              <StaffDocumentsSection
                staffId={st.id}
                selfService
                initialDocs={data.documents ?? []}
              />
            </div>
          </div>
        )}

        {/* Tab 2: My Salary Slips */}
        {activeTab === "slips" && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <StatCard
                label="Unrecovered Advance Balance"
                value={inr(data.unrecoveredAdvanceBalance)}
                highlight={data.unrecoveredAdvanceBalance > 0}
              />
            </div>

            <div className="luxe-card rounded-xl p-4 space-y-3">
              <h3 className="font-display text-base">My Salary Slips</h3>
              <div className="rounded-md border border-border overflow-x-auto bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Month</TableHead>
                      <TableHead className="text-center">P/H/A/L/WO</TableHead>
                      <TableHead className="text-right">Gross</TableHead>
                      <TableHead className="text-right">Net</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.payments.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                          No salary slips generated yet.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.payments.map((p: any) => {
                      const r = monthRange(p.month);
                      const computed = computeSalaryV2({
                        staff: st,
                        month: p.month,
                        basis: p.working_days_basis === "calendar" ? "calendar" : "30",
                        attendance: [],
                        unrecoveredAdvanceTotal: data.unrecoveredAdvanceBalance,
                        existing: p,
                      });
                      const slipModel = {
                        ...computed,
                        present_days: Number(p.present_days),
                        halfday_count: Number(p.halfday_count),
                        absent_days: Number(p.absent_days),
                        paid_leave_days: Number(p.paid_leave_days ?? p.leave_days ?? 0),
                        week_off_days: Number(p.week_off_days ?? 0),
                        overtime_hours: Number(p.overtime_hours ?? 0),
                        overtime_pay: Number(p.overtime_pay ?? 0),
                        gross: Number(p.gross),
                        absent_deduction: Number(p.absent_deduction),
                        halfday_deduction: Number(p.halfday_deduction),
                        late_fine_deduction: Number(p.late_fine_deduction ?? 0),
                        pf_deduction: Number(p.pf_deduction ?? 0),
                        esi_deduction: Number(p.esi_deduction ?? 0),
                        pt_deduction: Number(p.pt_deduction ?? 0),
                        tds_deduction: Number(p.tds_deduction ?? 0),
                        advance_recovery: Number(p.advance_recovery ?? 0),
                        other_deductions: Number(p.other_deductions ?? 0),
                        net: Number(p.net),
                        total_deductions: Math.max(0, Number(p.gross) - Number(p.net)),
                      };
                      return (
                        <TableRow key={p.id}>
                          <TableCell className="font-medium">{p.month}</TableCell>
                          <TableCell className="text-center text-xs font-mono">
                            {p.present_days}/{p.halfday_count}/{p.absent_days}/
                            {p.paid_leave_days ?? p.leave_days}/{p.week_off_days ?? 0}
                          </TableCell>
                          <TableCell className="text-right">{inr(p.gross)}</TableCell>
                          <TableCell className="text-right font-semibold text-gold">{inr(p.net)}</TableCell>
                          <TableCell className="text-right">{inr(p.paid_amount)}</TableCell>
                          <TableCell className="text-xs">{p.status}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                downloadSalarySlipPdf({
                                  computed: slipModel,
                                  staff: st,
                                  payment: p,
                                  month: p.month,
                                  periodFrom: p.salary_period_from || r.from,
                                  periodTo: p.salary_period_to || r.to,
                                  branding: {
                                    name: data.property?.name || "Hotel Excella",
                                    legal_name: data.property?.legal_name,
                                    address: data.property?.address,
                                    phone: data.property?.phone,
                                    email: data.property?.email,
                                  },
                                })
                              }
                            >
                              <FileDown className="h-3.5 w-3.5" /> PDF
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Attendance & Leaves */}
        {activeTab === "attendance" && (
          <div className="space-y-4">
            {/* Self Clock-In / Clock-Out Card */}
            <div className="luxe-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 border border-gold/30">
              <div className="space-y-1">
                <div className="font-display text-base flex items-center gap-2">
                  <Clock className="h-4 w-4 text-gold" />
                  Today's Self Attendance ({todayYmd})
                </div>
                <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2">
                  <span>
                    In: <b className="text-foreground">{todayAtt?.check_in_time?.slice(0, 5) ?? "—"}</b>
                    {" · "}
                    Out: <b className="text-foreground">{todayAtt?.check_out_time?.slice(0, 5) ?? "—"}</b>
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border text-[11px]">
                    <MapPin className="h-3 w-3 text-gold" />
                    {(st.geofence_required ?? true)
                      ? "GPS Geo-Fence Required"
                      : "GPS Optional (Remote Enabled)"}
                  </span>
                </div>
              </div>
              <Button
                onClick={() => selfPunch.mutate()}
                disabled={selfPunch.isPending}
                className={isClockedInOnly ? "bg-amber-500 hover:bg-amber-600 text-charcoal" : "gold-gradient text-charcoal"}
              >
                {selfPunch.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isClockedInOnly ? (
                  <LogOut className="h-4 w-4" />
                ) : (
                  <LogIn className="h-4 w-4" />
                )}
                {selfPunch.isPending
                  ? "Recording..."
                  : isClockedInOnly
                    ? "Clock Out"
                    : "Clock In"}
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="font-display text-lg">
                  {monthDate.toLocaleString(undefined, { month: "long", year: "numeric" })}
                </span>
                <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="luxe-card rounded-xl p-4 space-y-3">
                <h3 className="font-display text-base">Attendance Logs ({month})</h3>
                <div className="space-y-2 max-h-96 overflow-y-auto text-xs">
                  {data.attendance.length === 0 && (
                    <div className="text-muted-foreground py-6 text-center">
                      No attendance entries for {month}.
                    </div>
                  )}
                  {data.attendance.map((a: any) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between border border-border/50 rounded-md px-3 py-2"
                    >
                      <div>
                        <div className="font-medium">{a.date}</div>
                        <div className="text-muted-foreground">
                          In: {a.check_in_time?.slice(0, 5) ?? "—"} · Out: {a.check_out_time?.slice(0, 5) ?? "—"}
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="font-semibold text-gold">{a.status}</span>
                        {a.late_minutes > 0 && <div className="text-amber-400">Late {a.late_minutes}m</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="luxe-card rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-base">My Leave Requests</h3>
                  <Button size="sm" variant="outline" onClick={() => setLeaveOpen(true)}>
                    <CalendarPlus className="h-3.5 w-3.5" /> New Request
                  </Button>
                </div>
                <div className="space-y-2 max-h-96 overflow-y-auto text-xs">
                  {data.leaveRequests.length === 0 && (
                    <div className="text-muted-foreground py-6 text-center">No leave requests yet.</div>
                  )}
                  {data.leaveRequests.map((l: any) => (
                    <div
                      key={l.id}
                      className="flex items-center justify-between border border-border/50 rounded-md px-3 py-2"
                    >
                      <div>
                        <div className="font-medium">
                          {l.leave_type} · {l.from_date} → {l.to_date} ({l.days_count}d)
                        </div>
                        {l.reason && <div className="text-muted-foreground">{l.reason}</div>}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded border border-border">{l.status}</span>
                        {l.status === "Pending" && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => cancelLeave.mutate(l.id)}
                            title="Cancel request"
                          >
                            <X className="h-3.5 w-3.5 text-red-400" />
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Apply for Leave</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Leave Type</div>
              <select
                className={inputCls}
                value={leaveType}
                onChange={(e) => setLeaveType(e.target.value as LeaveType)}
              >
                <option value="CL">Casual Leave (CL)</option>
                <option value="SL">Sick Leave (SL)</option>
                <option value="EL">Earned Leave (EL)</option>
                <option value="LWP">Leave Without Pay (LWP)</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">From</div>
                <input
                  type="date"
                  className={inputCls}
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">To</div>
                <input
                  type="date"
                  className={inputCls}
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Reason</div>
              <textarea
                className={inputCls}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Optional note for manager..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLeaveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => applyLeave.mutate()} disabled={applyLeave.isPending}>
              {applyLeave.isPending ? "Submitting..." : "Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReadOnlyField({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/25 px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-medium text-foreground flex items-center gap-1.5 truncate">
        {icon}
        <span className="truncate">{value}</span>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className="luxe-card rounded-xl p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-display text-lg mt-0.5 ${highlight ? "text-amber-400" : "text-foreground"}`}>
        {value}
      </div>
    </div>
  );
}
