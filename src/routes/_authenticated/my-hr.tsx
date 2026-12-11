import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  CalendarPlus, ChevronLeft, ChevronRight, FileDown, Loader2, UserCheck, X,
} from "lucide-react";
import { toast } from "sonner";
import { PermissionGate } from "@/components/permission-gate";
import { getMyHrBundle, submitMyLeaveRequest, cancelMyLeaveRequest } from "@/lib/my-hr.functions";
import { monthKey, monthRange } from "@/lib/staff-hr-api";
import { computeSalaryV2, type LeaveType } from "@/lib/payroll-engine";
import { downloadSalarySlipPdf } from "@/lib/salary-slip-pdf";

export const Route = createFileRoute("/_authenticated/my-hr")({
  component: () => (
    <PermissionGate permission="staff.self_service">
      <MyHrPage />
    </PermissionGate>
  ),
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
function inr(n: number) { return `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`; }

function MyHrPage() {
  const qc = useQueryClient();
  const [monthDate, setMonthDate] = useState(() => { const d = new Date(); d.setDate(1); return d; });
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

  const applyLeave = useMutation({
    mutationFn: () => submitMyLeaveRequest({ data: { leave_type: leaveType, from_date: fromDate, to_date: toDate, reason } }),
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

  function shiftMonth(delta: number) {
    const d = new Date(monthDate); d.setMonth(d.getMonth() + delta); d.setDate(1); setMonthDate(d);
  }

  if (isLoading) {
    return (
      <div className="min-h-screen">
        <Topbar title="My HR & Payslips" subtitle="Self-service attendance, leaves & salary slips" />
        <div className="p-20 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>
      </div>
    );
  }

  if (!data?.linked || !data.staff) {
    return (
      <div className="min-h-screen">
        <Topbar title="My HR & Payslips" subtitle="Self-service attendance, leaves & salary slips" />
        <main className="p-6 max-w-2xl mx-auto">
          <div className="luxe-card rounded-xl p-6 text-center space-y-2">
            <UserCheck className="h-8 w-8 text-gold mx-auto" />
            <h2 className="font-display text-xl">Profile Not Linked Yet</h2>
            <p className="text-sm text-muted-foreground">
              Ask your Property Admin to link your login under <b>Staff Management → Staff Master → Edit Staff → Link HEOS Login</b>.
            </p>
          </div>
        </main>
      </div>
    );
  }

  const st = data.staff;
  const approvedLeaves = data.leaveRequests.filter((l: any) => l.status === "Approved");
  const usedQuota = (type: string) =>
    approvedLeaves.filter((l: any) => l.leave_type === type).reduce((sum: number, l: any) => sum + Number(l.days_count || 0), 0);

  return (
    <div className="min-h-screen">
      <Topbar
        title={`${st.name} · My HR`}
        subtitle={`${st.designation ?? "Staff"} · ${data.property?.name ?? "HEOS"}`}
      />
      <main className="p-4 md:p-6 max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <span className="font-display text-lg">
              {monthDate.toLocaleString(undefined, { month: "long", year: "numeric" })}
            </span>
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <Button onClick={() => setLeaveOpen(true)}>
            <CalendarPlus className="h-4 w-4" /> Apply for Leave
          </Button>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard label="Casual Leave Left" value={`${Math.max(0, Number(st.leave_quota_cl ?? 6) - usedQuota("CL"))} / ${st.leave_quota_cl ?? 6}`} />
          <StatCard label="Sick Leave Left" value={`${Math.max(0, Number(st.leave_quota_sl ?? 6) - usedQuota("SL"))} / ${st.leave_quota_sl ?? 6}`} />
          <StatCard label="Earned Leave Left" value={`${Math.max(0, Number(st.leave_quota_el ?? 12) - usedQuota("EL"))} / ${st.leave_quota_el ?? 12}`} />
          <StatCard label="Advance Balance" value={inr(data.unrecoveredAdvanceBalance)} highlight={data.unrecoveredAdvanceBalance > 0} />
        </div>

        {/* My Salary Slips */}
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
                  <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-6">No salary slips generated yet.</TableCell></TableRow>
                )}
                {data.payments.map((p: any) => {
                  const r = monthRange(p.month);
                  const computed = computeSalaryV2({
                    staff: st,
                    month: p.month,
                    basis: (p.working_days_basis === "calendar" ? "calendar" : "30"),
                    attendance: [],
                    unrecoveredAdvanceTotal: data.unrecoveredAdvanceBalance,
                    existing: p,
                  });
                  // Preserve persisted snapshot numbers on the PDF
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
                        {p.present_days}/{p.halfday_count}/{p.absent_days}/{p.paid_leave_days ?? p.leave_days}/{p.week_off_days ?? 0}
                      </TableCell>
                      <TableCell className="text-right">{inr(p.gross)}</TableCell>
                      <TableCell className="text-right font-semibold text-gold">{inr(p.net)}</TableCell>
                      <TableCell className="text-right">{inr(p.paid_amount)}</TableCell>
                      <TableCell className="text-xs">{p.status}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => downloadSalarySlipPdf({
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
                          })}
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

        {/* My Attendance & Leave Requests */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="luxe-card rounded-xl p-4 space-y-3">
            <h3 className="font-display text-base">Attendance Logs ({month})</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto text-xs">
              {data.attendance.length === 0 && <div className="text-muted-foreground py-6 text-center">No attendance entries for {month}.</div>}
              {data.attendance.map((a: any) => (
                <div key={a.id} className="flex items-center justify-between border border-border/50 rounded-md px-3 py-2">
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
            <h3 className="font-display text-base">My Leave Requests</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto text-xs">
              {data.leaveRequests.length === 0 && <div className="text-muted-foreground py-6 text-center">No leave requests yet.</div>}
              {data.leaveRequests.map((l: any) => (
                <div key={l.id} className="flex items-center justify-between border border-border/50 rounded-md px-3 py-2">
                  <div>
                    <div className="font-medium">{l.leave_type} · {l.from_date} → {l.to_date} ({l.days_count}d)</div>
                    {l.reason && <div className="text-muted-foreground">{l.reason}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded border border-border">{l.status}</span>
                    {l.status === "Pending" && (
                      <Button size="icon" variant="ghost" onClick={() => cancelLeave.mutate(l.id)} title="Cancel request">
                        <X className="h-3.5 w-3.5 text-red-400" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </main>

      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Apply for Leave</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Leave Type</div>
              <select className={inputCls} value={leaveType} onChange={(e) => setLeaveType(e.target.value as LeaveType)}>
                <option value="CL">Casual Leave (CL)</option>
                <option value="SL">Sick Leave (SL)</option>
                <option value="EL">Earned Leave (EL)</option>
                <option value="LWP">Leave Without Pay (LWP)</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">From</div>
                <input type="date" className={inputCls} value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">To</div>
                <input type="date" className={inputCls} value={toDate} onChange={(e) => setToDate(e.target.value)} />
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Reason</div>
              <textarea className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional note for manager..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLeaveOpen(false)}>Cancel</Button>
            <Button onClick={() => applyLeave.mutate()} disabled={applyLeave.isPending}>
              {applyLeave.isPending ? "Submitting..." : "Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatCard({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="luxe-card rounded-xl p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-display text-lg mt-0.5 ${highlight ? "text-amber-400" : "text-foreground"}`}>{value}</div>
    </div>
  );
}
