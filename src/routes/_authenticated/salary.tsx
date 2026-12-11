import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import {
  IndianRupee, Calculator, ChevronLeft, ChevronRight, FileDown, MessageCircle, Plus, Trash2, CheckCheck, FileSpreadsheet, Lock, Unlock, Building2, ShieldCheck,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import {
  listStaffHr, listStaffShifts, listAttendance, listAdvances, listSalaryPayments,
  listLeaveRequests, upsertSalaryPayment, getSalaryBasis, setSalaryBasis,
  createAdvance, updateAdvanceCashTx, deleteAdvance, applyPartialAdvanceRecovery,
  getPayrollMonthLock, finalizePayrollMonth, reopenPayrollMonth, markPayslipSharedAt,
  remainingAdvanceBalance, buildMusterRollMap, monthKey, monthRange, daysInMonth, computeSalary,
  type ComputedSalary, type SalaryStatus, type StaffHrRow, type SalaryPaymentRow,
} from "@/lib/staff-hr-api";
import { BankExportDialog } from "@/components/bank-export-dialog";
import { BulkWhatsAppSlipsDialog } from "@/components/bulk-whatsapp-slips-dialog";
import { getHrSettings, DEFAULT_HR_SETTINGS } from "@/lib/app-settings-api";
import { syncStaffPayoutToCashbook } from "@/lib/staff-cashbook-sync";
import {
  downloadSalarySlipPdf, shareSalarySlipWhatsApp, downloadWageRegisterPdf, downloadMusterRollPdf,
} from "@/lib/salary-slip-pdf";
import { downloadCSV } from "@/lib/csv";
import { buildEsiStatementRows, buildPfEcrRows } from "@/lib/hrms-analytics-and-statutory";
import { useUserRole } from "@/hooks/use-role";
import { PermissionGate } from "@/components/permission-gate";
import { usePropertyBranding } from "@/hooks/use-property-branding";
import { resolveConcretePropertyId, useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { logActivity } from "@/lib/activity-log";

export const Route = createFileRoute("/_authenticated/salary")({
  component: () => <PermissionGate permission="staff.salary"><SalaryPage /></PermissionGate>,
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
function inr(n: number) { return `₹${(Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`; }

export function SalaryPage() {
  const { isAdmin } = useUserRole();
  const [monthDate, setMonthDate] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const month = monthKey(monthDate);

  function shiftMonth(delta: number) {
    const d = new Date(monthDate); d.setMonth(d.getMonth() + delta); d.setDate(1); setMonthDate(d);
  }

  return (
    <div className="min-h-screen">
      <Topbar title="Salary & Payroll" subtitle="Compute wages, statutory PF/ESI, partial advances, PDF/WhatsApp slips & Cashbook sync" />
      <main className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <div className="flex items-center gap-2">
              <IndianRupee className="h-5 w-5 text-gold" />
              <span className="font-display text-xl">
                {monthDate.toLocaleString(undefined, { month: "long", year: "numeric" })}
              </span>
            </div>
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <BasisSwitcher disabled={!isAdmin} />
        </div>

        <Tabs defaultValue="payroll">
          <TabsList>
            <TabsTrigger value="payroll">Payroll</TabsTrigger>
            <TabsTrigger value="advances">Advances</TabsTrigger>
            <TabsTrigger value="reports">Reports & Registers</TabsTrigger>
          </TabsList>
          <TabsContent value="payroll">
            <PayrollTab month={month} canEdit={isAdmin} />
          </TabsContent>
          <TabsContent value="advances">
            <AdvancesTab month={month} canEdit={isAdmin} />
          </TabsContent>
          <TabsContent value="reports">
            <ReportsTab month={month} />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function BasisSwitcher({ disabled }: { disabled: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["salary-basis"], queryFn: getSalaryBasis });
  const basis = data?.basis ?? "30";
  const m = useMutation({
    mutationFn: (v: "30" | "calendar") => setSalaryBasis(v),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["salary-basis"] }); toast.success("Basis updated"); },
  });
  return (
    <div className="flex items-center gap-1 text-xs bg-card border border-border rounded-md p-1">
      <button disabled={disabled} onClick={() => m.mutate("30")}
        className={`px-3 py-1.5 rounded ${basis === "30" ? "bg-gold/20 text-gold" : "text-muted-foreground"}`}>30 Days</button>
      <button disabled={disabled} onClick={() => m.mutate("calendar")}
        className={`px-3 py-1.5 rounded ${basis === "calendar" ? "bg-gold/20 text-gold" : "text-muted-foreground"}`}>Calendar Days</button>
    </div>
  );
}

function PayrollTab({ month, canEdit }: { month: string; canEdit: boolean }) {
  const { activePropertyId, isAllPropertiesMode } = useProperty();
  const concreteProp = resolveConcretePropertyId(activePropertyId);
  const branding = usePropertyBranding(isAllPropertiesMode ? undefined : activePropertyId);
  const qc = useQueryClient();
  const range = monthRange(month);

  const { data: hrSettings = DEFAULT_HR_SETTINGS } = useQuery({
    queryKey: ["hr-settings", concreteProp],
    queryFn: () => getHrSettings(concreteProp),
  });
  const { data: staff = [] } = useQuery({
    queryKey: ["staff-hr-active", activePropertyId],
    queryFn: () => listStaffHr(true, activePropertyId),
  });
  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ propertyId: activePropertyId }),
  });
  const { data: attendance = [] } = useQuery({
    queryKey: ["attendance", activePropertyId, range.from, range.to],
    queryFn: () => listAttendance({ from: range.from, to: range.to, propertyId: activePropertyId }),
  });
  const { data: approvedLeaves = [] } = useQuery({
    queryKey: ["staff-leave-requests", activePropertyId, "Approved"],
    queryFn: () => listLeaveRequests({ propertyId: activePropertyId, status: "Approved" }),
  });
  const { data: advances = [] } = useQuery({
    queryKey: ["advances", "unrecovered", activePropertyId],
    queryFn: () => listAdvances({ unrecovered: true, propertyId: activePropertyId }),
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["salary-payments", activePropertyId, month],
    queryFn: () => listSalaryPayments({ month, propertyId: activePropertyId }),
  });
  const { data: basisData } = useQuery({ queryKey: ["salary-basis"], queryFn: getSalaryBasis });
  const basis = basisData?.basis ?? "30";

  const { data: monthLock } = useQuery({
    queryKey: ["payroll-month-lock", activePropertyId, month],
    enabled: !isAllPropertiesMode,
    queryFn: () => getPayrollMonthLock(activePropertyId, month),
  });
  const isMonthLocked = !isAllPropertiesMode && monthLock?.status === "locked";

  const staffById = useMemo(() => new Map(staff.map((s) => [s.id, s])), [staff]);
  const shiftById = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);

  const rows: ComputedSalary[] = useMemo(() => {
    return staff.map((s) => {
      const existing = payments.find((p) => p.staff_id === s.id) ?? null;
      const unrec = advances
        .filter((a) => a.staff_id === s.id)
        .reduce((sum, a) => sum + remainingAdvanceBalance(a), 0);
      return computeSalary({
        staff: s,
        month,
        basis,
        attendance,
        shiftsById: shiftById,
        approvedLeaves,
        unrecoveredAdvanceTotal: unrec,
        existing,
      });
    });
  }, [staff, attendance, advances, payments, approvedLeaves, shiftById, month, basis]);

  const totalGroupNet = useMemo(() => rows.reduce((s, r) => s + Number(r.net || 0), 0), [rows]);
  const totalGroupPaid = useMemo(() => rows.reduce((s, r) => s + Number(r.payment?.paid_amount || 0), 0), [rows]);

  const [editing, setEditing] = useState<ComputedSalary | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bankExportOpen, setBankExportOpen] = useState(false);
  const [bulkWaOpen, setBulkWaOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");

  const paymentsByStaffId = useMemo(() => new Map(payments.map((p) => [p.staff_id, p])), [payments]);

  const lockMonth = useMutation({
    mutationFn: () =>
      finalizePayrollMonth({
        propertyId: concreteProp,
        month,
        snapshotTotals: {
          staff_count: rows.length,
          total_net: totalGroupNet,
          total_paid: totalGroupPaid,
        },
      }),
    onSuccess: () => {
      toast.success(`Payroll finalized and locked for ${month}`);
      qc.invalidateQueries({ queryKey: ["payroll-month-lock"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to lock month"),
  });

  const unlockMonth = useMutation({
    mutationFn: () => {
      if (!monthLock?.id) throw new Error("Lock record not found");
      return reopenPayrollMonth({
        lockId: monthLock.id,
        propertyId: concreteProp,
        month,
        reason: reopenReason,
      });
    },
    onSuccess: () => {
      toast.success(`Payroll reopened for ${month}`);
      setReopenOpen(false);
      setReopenReason("");
      qc.invalidateQueries({ queryKey: ["payroll-month-lock"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to reopen month"),
  });

  async function handleShareWhatsApp(r: ComputedSalary) {
    const staffRow = staffById.get(r.staff_id);
    const res = await shareSalarySlipWhatsApp({
      computed: r,
      staff: staffRow,
      payment: r.payment,
      month,
      periodFrom: range.from,
      periodTo: range.to,
      branding,
    });
    if (r.payment) {
      await markPayslipSharedAt(r.staff_id, month).catch(() => {});
      qc.invalidateQueries({ queryKey: ["salary-payments"] });
    }
    toast.success(res === "shared_file" ? "Payslip shared" : "Opened WhatsApp with salary slip summary");
  }

  return (
    <div className="space-y-3">
      {isMonthLocked && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
          <span className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-amber-400" />
            <span>
              <b>Month {month} Finalized & Locked</b>
              {monthLock?.locked_by_name ? ` by ${monthLock.locked_by_name}` : ""}
              {monthLock?.locked_at ? ` on ${new Date(monthLock.locked_at).toLocaleDateString()}` : ""}. Attendance and salary edits are frozen.
            </span>
          </span>
          {canEdit && (
            <Button size="sm" variant="outline" onClick={() => setReopenOpen(true)}>
              <Unlock className="h-3.5 w-3.5" /> Reopen Month
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="rounded-md border border-gold/30 bg-gold-soft/20 px-3 py-2 flex flex-wrap items-center gap-4 text-xs">
          <span className="font-medium text-gold">
            {isAllPropertiesMode ? "Consolidated Group Payroll" : "Monthly Payroll"} ({rows.length} staff)
          </span>
          <span className="tabular-nums">
            Total Net: <b className="text-foreground">{inr(totalGroupNet)}</b> · Paid: <b className="text-emerald-400">{inr(totalGroupPaid)}</b>
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setBankExportOpen(true)} disabled={rows.length === 0}>
            <Building2 className="h-4 w-4" /> Bank NEFT/RTGS
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={rows.length === 0}>
                <ShieldCheck className="h-4 w-4 text-gold" /> Compliance Exports
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => {
                  const ecr = buildPfEcrRows({ computedRows: rows, staffById });
                  if (ecr.length === 0) {
                    toast.info("No PF-enabled staff found for this month");
                    return;
                  }
                  downloadCSV(`PF_ECR_Summary_${month}.csv`, ecr);
                  toast.success(`Exported PF ECR CSV (${ecr.length} members)`);
                }}
              >
                <FileSpreadsheet className="h-4 w-4 mr-2 text-gold" /> PF ECR Summary CSV
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  const esi = buildEsiStatementRows({ computedRows: rows, staffById });
                  if (esi.length === 0) {
                    toast.info("No ESI-enabled staff found for this month");
                    return;
                  }
                  downloadCSV(`ESI_Statement_${month}.csv`, esi);
                  toast.success(`Exported ESI Statement CSV (${esi.length} IPs)`);
                }}
              >
                <FileSpreadsheet className="h-4 w-4 mr-2 text-gold" /> ESI Statement CSV
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="outline" onClick={() => setBulkWaOpen(true)} disabled={rows.length === 0}>
            <MessageCircle className="h-4 w-4 text-emerald-400" /> Bulk WhatsApp Slips
          </Button>
          {canEdit && !isMonthLocked && rows.some((r) => (r.payment?.status ?? "Pending") !== "Paid" && r.net > 0) && (
            <Button size="sm" onClick={() => setBulkOpen(true)}>
              <CheckCheck className="h-4 w-4" /> Bulk Mark Paid
            </Button>
          )}
          {canEdit && !isAllPropertiesMode && !isMonthLocked && (
            <Button size="sm" variant="outline" onClick={() => lockMonth.mutate()} disabled={lockMonth.isPending || rows.length === 0}>
              <Lock className="h-3.5 w-3.5" /> {lockMonth.isPending ? "Locking..." : "Finalize & Lock Month"}
            </Button>
          )}
        </div>
      </div>

      <div className="rounded-md border border-border overflow-x-auto bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              <TableHead className="text-right">Base</TableHead>
              <TableHead className="text-center">P/H/A/L/WO</TableHead>
              <TableHead className="text-right">OT</TableHead>
              <TableHead className="text-right">Abs/Late</TableHead>
              <TableHead className="text-right">PF/ESI/PT/TDS</TableHead>
              <TableHead className="text-right">Adv. Rec.</TableHead>
              <TableHead className="text-right">Net</TableHead>
              <TableHead>Status</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-8">No active staff</TableCell></TableRow>
            )}
            {rows.map((r) => {
              const st = staffById.get(r.staff_id);
              const statDed = r.pf_deduction + r.esi_deduction + r.pt_deduction + r.tds_deduction;
              const attDed = r.absent_deduction + r.halfday_deduction + r.late_fine_deduction + r.other_deductions;
              return (
                <TableRow key={r.staff_id}>
                  <TableCell className="font-medium">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{r.name}</span>
                      <span className="text-[10px] uppercase px-1 rounded border border-border text-muted-foreground">
                        {r.pay_type}
                      </span>
                      {isAllPropertiesMode && st?.property_id && (
                        <span className="inline-flex items-center rounded border border-gold/30 bg-gold-soft/30 px-1.5 py-0.5 text-[10px] font-medium text-gold">
                          {getPropertyDisplayName(st.property_id)}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{inr(r.base_pay)}</TableCell>
                  <TableCell className="text-center text-xs font-mono whitespace-nowrap">
                    {r.present_days}/{r.halfday_count}/{r.absent_days}/{r.paid_leave_days}/{r.week_off_days}
                  </TableCell>
                  <TableCell className="text-right text-xs text-emerald-400">
                    {r.overtime_pay > 0 ? `+${inr(r.overtime_pay)}` : "—"}
                    {r.overtime_hours > 0 && <div className="text-[10px] text-muted-foreground">{r.overtime_hours}h</div>}
                  </TableCell>
                  <TableCell className="text-right text-red-400">
                    {attDed > 0 ? `−${inr(attDed)}` : "—"}
                  </TableCell>
                  <TableCell className="text-right text-red-400">
                    {statDed > 0 ? `−${inr(statDed)}` : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <div>{inr(r.advance_recovery)}</div>
                    {r.unrecovered_advance_total > 0 && (
                      <div className="text-[10px] text-amber-400">unrec: {inr(r.unrecovered_advance_total)}</div>
                    )}
                  </TableCell>
                  <TableCell className="text-right font-semibold text-gold tabular-nums">{inr(r.net)}</TableCell>
                  <TableCell>
                    <StatusPill s={r.payment?.status ?? "Pending"} />
                    {r.payment?.cash_tx_id && <div className="text-[10px] text-emerald-400 mt-0.5">Cashbook ✓</div>}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex gap-1 justify-end">
                      {canEdit && !isMonthLocked && (
                        <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                          <Calculator className="h-3.5 w-3.5" /> Process
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Download PDF Payslip"
                        onClick={() => downloadSalarySlipPdf({
                          computed: r,
                          staff: st,
                          payment: r.payment,
                          month,
                          periodFrom: range.from,
                          periodTo: range.to,
                          branding,
                        })}
                      >
                        <FileDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Share on WhatsApp"
                        onClick={() => void handleShareWhatsApp(r)}
                      >
                        <MessageCircle className="h-3.5 w-3.5 text-emerald-400" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {editing && (
        <ProcessSalaryDialog
          row={editing}
          staff={staffById.get(editing.staff_id)}
          month={month}
          basis={basis}
          defaultPostCashbook={hrSettings.auto_post_cashbook_default}
          onClose={() => setEditing(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["salary-payments"] });
            qc.invalidateQueries({ queryKey: ["advances"] });
            qc.invalidateQueries({ queryKey: ["cash-tx"] });
            setEditing(null);
          }}
        />
      )}

      {bulkOpen && (
        <BulkPayDialog
          rows={rows}
          staffById={staffById}
          month={month}
          basis={basis}
          defaultPostCashbook={hrSettings.auto_post_cashbook_default}
          onClose={() => setBulkOpen(false)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["salary-payments"] });
            qc.invalidateQueries({ queryKey: ["advances"] });
            qc.invalidateQueries({ queryKey: ["cash-tx"] });
            setBulkOpen(false);
          }}
        />
      )}

      {bankExportOpen && (
        <BankExportDialog
          month={month}
          hotelName={branding.name}
          computedRows={rows}
          staffById={staffById}
          paymentsByStaffId={paymentsByStaffId}
          onClose={() => setBankExportOpen(false)}
        />
      )}

      {bulkWaOpen && (
        <BulkWhatsAppSlipsDialog
          month={month}
          rows={rows}
          staffById={staffById}
          branding={branding}
          onClose={() => setBulkWaOpen(false)}
          onShared={() => qc.invalidateQueries({ queryKey: ["salary-payments"] })}
        />
      )}

      {reopenOpen && (
        <Dialog open onOpenChange={setReopenOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Reopen Locked Payroll — {month}</DialogTitle></DialogHeader>
            <div className="space-y-3 text-sm">
              <p className="text-xs text-muted-foreground">
                Provide an audit reason for unlocking {month} attendance and salary records.
              </p>
              <textarea
                className={inputCls}
                rows={3}
                placeholder="Reason for reopening payroll..."
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setReopenOpen(false)}>Cancel</Button>
              <Button onClick={() => unlockMonth.mutate()} disabled={!reopenReason.trim() || unlockMonth.isPending}>
                {unlockMonth.isPending ? "Reopening..." : "Reopen Month"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function StatusPill({ s }: { s: SalaryStatus }) {
  const cls: Record<SalaryStatus, string> = {
    Pending: "bg-amber-500/20 text-amber-300 border-amber-500/40",
    Partial: "bg-sky-500/20 text-sky-300 border-sky-500/40",
    Paid: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  };
  return <span className={`text-[10px] px-2 py-0.5 rounded border ${cls[s]}`}>{s}</span>;
}

function ProcessSalaryDialog({
  row,
  staff,
  month,
  basis,
  defaultPostCashbook,
  onClose,
  onSaved,
}: {
  row: ComputedSalary;
  staff?: StaffHrRow;
  month: string;
  basis: "30" | "calendar";
  defaultPostCashbook: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const range = monthRange(month);
  const [bonus, setBonus] = useState(row.bonus);
  const [incentives, setIncentives] = useState(row.incentives);
  const [otherDed, setOtherDed] = useState(row.other_deductions);
  const alreadyRecoveredInRow = Number(row.payment?.advance_recovery ?? 0);
  const maxRecoverable = Math.round((alreadyRecoveredInRow + row.unrecovered_advance_total) * 100) / 100;
  const [advRec, setAdvRec] = useState(
    row.advance_recovery || Math.min(row.unrecovered_advance_total, Math.max(0, row.net)),
  );
  const [paidAmount, setPaidAmount] = useState<number>(row.payment?.paid_amount ?? 0);
  const [paymentMode, setPaymentMode] = useState<string>(row.payment?.payment_mode ?? "Cash");
  const [postToCashbook, setPostToCashbook] = useState<boolean>(
    defaultPostCashbook && !row.payment?.cash_tx_id,
  );
  const [notes, setNotes] = useState(row.payment?.notes ?? "");

  const gross = Math.round((row.base_pay + row.overtime_pay + bonus + incentives) * 100) / 100;
  const statDed = row.pf_deduction + row.esi_deduction + row.pt_deduction + row.tds_deduction;
  const totalDed = Math.round(
    (row.absent_deduction + row.halfday_deduction + row.late_fine_deduction + statDed + advRec + otherDed) * 100,
  ) / 100;
  const net = Math.round((gross - totalDed) * 100) / 100;
  const status: SalaryStatus = paidAmount <= 0 ? "Pending" : paidAmount >= net ? "Paid" : "Partial";

  const save = useMutation({
    mutationFn: async () => {
      let cashTxId = row.payment?.cash_tx_id ?? null;
      if (postToCashbook && paidAmount > 0 && !cashTxId) {
        const res = await syncStaffPayoutToCashbook({
          propertyId: staff?.property_id || "hotel-excella",
          staffId: row.staff_id,
          staffName: row.name,
          amount: paidAmount,
          occurredAt: new Date().toISOString(),
          kind: "salary",
          existingCashTxId: cashTxId,
          description: `Salary ${month} (${paymentMode}) · ${row.name}`,
          notes: notes.trim() || null,
        });
        cashTxId = res.cashTxId;
      }

      const saved = await upsertSalaryPayment({
        staff_id: row.staff_id,
        month,
        salary_period_from: range.from,
        salary_period_to: range.to,
        working_days_basis: basis,
        pay_type: row.pay_type,
        basic_component: row.basic_component,
        hra_component: row.hra_component,
        allowance_component: row.allowance_component,
        overtime_hours: row.overtime_hours,
        overtime_pay: row.overtime_pay,
        gross,
        bonus,
        incentives,
        present_days: row.present_days,
        absent_days: row.absent_days,
        halfday_count: row.halfday_count,
        leave_days: row.leave_days,
        paid_leave_days: row.paid_leave_days,
        week_off_days: row.week_off_days,
        absent_deduction: row.absent_deduction,
        halfday_deduction: row.halfday_deduction,
        late_fine_deduction: row.late_fine_deduction,
        pf_deduction: row.pf_deduction,
        esi_deduction: row.esi_deduction,
        pt_deduction: row.pt_deduction,
        tds_deduction: row.tds_deduction,
        advance_recovery: advRec,
        other_deductions: otherDed,
        net,
        paid_amount: paidAmount,
        status,
        payment_mode: paidAmount > 0 ? paymentMode : null,
        cash_tx_id: cashTxId,
        paid_at: paidAmount > 0 ? (row.payment?.paid_at ?? new Date().toISOString()) : null,
        notes: notes.trim() || null,
      });

      const incrementalRecovery = Math.max(0, Math.round((advRec - alreadyRecoveredInRow) * 100) / 100);
      if (incrementalRecovery > 0) {
        await applyPartialAdvanceRecovery({
          staffId: row.staff_id,
          recoverAmount: incrementalRecovery,
          month,
          paymentId: saved.id,
        });
      }

      await logActivity({
        page: "/staff-management/salary",
        action: "staff_salary_processed",
        entity_type: "salary_payment",
        entity_id: saved.id,
        summary: `Processed ${month} salary for ${row.name}: Net ${inr(net)}, Paid ${inr(paidAmount)}`,
        property_id: staff?.property_id ?? undefined,
      });
    },
    onSuccess: () => { toast.success("Salary processed"); onSaved(); },
    onError: (e: any) => toast.error(e.message ?? "Failed"),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Process Salary — {row.name} ({month})</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <Line label="Period">{range.from} → {range.to}</Line>
            <Line label={`Base Pay (${row.pay_type})`}>{inr(row.base_pay)}</Line>
            <Line label="P/H/A/L/WO">{row.present_days}/{row.halfday_count}/{row.absent_days}/{row.paid_leave_days}/{row.week_off_days}</Line>
            <Line label={`Overtime (${row.overtime_hours}h)`}>+{inr(row.overtime_pay)}</Line>
            <Line label="Abs + Half + Late">−{inr(row.absent_deduction + row.halfday_deduction + row.late_fine_deduction)}</Line>
            <Line label="PF + ESI + PT + TDS">−{inr(statDed)}</Line>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Field label="Bonus (₹)"><input type="number" className={inputCls} value={bonus} onChange={(e) => setBonus(Number(e.target.value) || 0)} /></Field>
            <Field label="Incentives (₹)"><input type="number" className={inputCls} value={incentives} onChange={(e) => setIncentives(Number(e.target.value) || 0)} /></Field>
            <Field label={`Advance Recovery (₹) — unrec ${inr(row.unrecovered_advance_total)}`}>
              <input
                type="number"
                max={maxRecoverable}
                min={0}
                className={inputCls}
                value={advRec}
                onChange={(e) => setAdvRec(Math.min(maxRecoverable, Math.max(0, Number(e.target.value) || 0)))}
              />
            </Field>
            <Field label="Other Deductions (₹)"><input type="number" className={inputCls} value={otherDed} onChange={(e) => setOtherDed(Number(e.target.value) || 0)} /></Field>
          </div>

          <div className="rounded-md bg-card/50 border border-border p-3 grid grid-cols-2 gap-y-1 text-xs">
            <span>Gross Earnings</span><span className="text-right">{inr(gross)}</span>
            <span>Total Deductions</span><span className="text-right text-red-400">−{inr(totalDed)}</span>
            <span className="font-semibold pt-1 border-t border-border/40">Net Payable</span>
            <span className="text-right font-semibold text-gold pt-1 border-t border-border/40">{inr(net)}</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Field label="Paid Amount (₹)">
              <div className="flex gap-1">
                <input type="number" className={inputCls} value={paidAmount} onChange={(e) => setPaidAmount(Number(e.target.value) || 0)} />
                <Button type="button" size="sm" variant="outline" onClick={() => setPaidAmount(Math.max(0, net))}>Full</Button>
              </div>
            </Field>
            <Field label="Payment Mode">
              <select className={inputCls} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
                <option>Cash</option><option>UPI</option><option>Bank Transfer</option><option>Cheque</option>
              </select>
            </Field>
          </div>

          {row.payment?.cash_tx_id ? (
            <div className="text-xs text-emerald-400">Already posted to Cashbook (idempotent link preserved)</div>
          ) : (
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={postToCashbook} onCheckedChange={setPostToCashbook} />
              Post payout as expense to hotel Cashbook
            </label>
          )}

          <Field label="Notes">
            <textarea className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Status</span>
            <StatusPill s={status} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkPayDialog({
  rows,
  staffById,
  month,
  basis,
  defaultPostCashbook,
  onClose,
  onSaved,
}: {
  rows: ComputedSalary[];
  staffById: Map<string, StaffHrRow>;
  month: string;
  basis: "30" | "calendar";
  defaultPostCashbook: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const range = monthRange(month);
  const payableRows = rows.filter((r) => (r.payment?.status ?? "Pending") !== "Paid" && r.net > 0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(payableRows.map((r) => r.staff_id)));
  const [mode, setMode] = useState("Cash");
  const [postCashbook, setPostCashbook] = useState(defaultPostCashbook);

  const selectedTotal = payableRows
    .filter((r) => selected.has(r.staff_id))
    .reduce((sum, r) => sum + Math.max(0, r.net - Number(r.payment?.paid_amount ?? 0)), 0);

  const runBulk = useMutation({
    mutationFn: async () => {
      const targets = payableRows.filter((r) => selected.has(r.staff_id));
      if (targets.length === 0) throw new Error("Select at least one employee");
      const nowIso = new Date().toISOString();

      for (const r of targets) {
        const st = staffById.get(r.staff_id);
        const alreadyPaid = Number(r.payment?.paid_amount ?? 0);
        const deltaPay = Math.max(0, Math.round((r.net - alreadyPaid) * 100) / 100);
        let cashTxId = r.payment?.cash_tx_id ?? null;

        if (postCashbook && deltaPay > 0 && !cashTxId) {
          const res = await syncStaffPayoutToCashbook({
            propertyId: st?.property_id || "hotel-excella",
            staffId: r.staff_id,
            staffName: r.name,
            amount: r.net,
            occurredAt: nowIso,
            kind: "salary",
            existingCashTxId: cashTxId,
            description: `Bulk Salary ${month} (${mode}) · ${r.name}`,
          });
          cashTxId = res.cashTxId;
        }

        await upsertSalaryPayment({
          staff_id: r.staff_id,
          month,
          salary_period_from: range.from,
          salary_period_to: range.to,
          working_days_basis: basis,
          pay_type: r.pay_type,
          basic_component: r.basic_component,
          hra_component: r.hra_component,
          allowance_component: r.allowance_component,
          overtime_hours: r.overtime_hours,
          overtime_pay: r.overtime_pay,
          gross: r.gross,
          bonus: r.bonus,
          incentives: r.incentives,
          present_days: r.present_days,
          absent_days: r.absent_days,
          halfday_count: r.halfday_count,
          leave_days: r.leave_days,
          paid_leave_days: r.paid_leave_days,
          week_off_days: r.week_off_days,
          absent_deduction: r.absent_deduction,
          halfday_deduction: r.halfday_deduction,
          late_fine_deduction: r.late_fine_deduction,
          pf_deduction: r.pf_deduction,
          esi_deduction: r.esi_deduction,
          pt_deduction: r.pt_deduction,
          tds_deduction: r.tds_deduction,
          advance_recovery: r.advance_recovery,
          other_deductions: r.other_deductions,
          net: r.net,
          paid_amount: r.net,
          status: "Paid",
          payment_mode: mode,
          cash_tx_id: cashTxId,
          paid_at: nowIso,
        });
      }

      await logActivity({
        page: "/staff-management/salary",
        action: "staff_bulk_salary_paid",
        entity_type: "salary_payment",
        summary: `Bulk marked ${targets.length} salaries Paid for ${month} (${mode}, total ${inr(selectedTotal)})`,
      });
    },
    onSuccess: () => { toast.success("Bulk salary payout completed"); onSaved(); },
    onError: (e: any) => toast.error(e.message ?? "Bulk payout failed"),
  });

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Bulk Mark Salaries Paid — {month}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 flex-1 overflow-y-auto text-sm">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Payment Mode">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>
                <option>Cash</option><option>UPI</option><option>Bank Transfer</option>
              </select>
            </Field>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={postCashbook} onCheckedChange={setPostCashbook} /> Post to Cashbook
              </label>
            </div>
          </div>

          <div className="rounded-md border border-border divide-y divide-border/50 max-h-64 overflow-y-auto">
            {payableRows.map((r) => (
              <label key={r.staff_id} className="flex items-center justify-between px-3 py-2 text-xs cursor-pointer hover:bg-muted/30">
                <span className="flex items-center gap-2">
                  <input type="checkbox" checked={selected.has(r.staff_id)} onChange={() => toggle(r.staff_id)} />
                  <span>{r.name}</span>
                </span>
                <span className="font-mono text-gold">{inr(r.net)}</span>
              </label>
            ))}
          </div>

          <div className="flex justify-between text-xs font-semibold pt-1">
            <span>Selected ({selected.size} staff)</span>
            <span className="text-gold">{inr(selectedTotal)}</span>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => runBulk.mutate()} disabled={runBulk.isPending || selected.size === 0}>
            {runBulk.isPending ? "Processing..." : `Pay ${selected.size} Staff`}
          </Button>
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
function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-2 px-2 py-1.5 bg-card/40 rounded border border-border/40">
      <span className="text-muted-foreground">{label}</span><span className="font-medium">{children}</span>
    </div>
  );
}

// ---------- Advances tab ----------
function AdvancesTab({ month: _month, canEdit }: { month: string; canEdit: boolean }) {
  const { activePropertyId } = useProperty();
  const concreteProp = resolveConcretePropertyId(activePropertyId);
  const qc = useQueryClient();

  const { data: hrSettings = DEFAULT_HR_SETTINGS } = useQuery({
    queryKey: ["hr-settings", concreteProp],
    queryFn: () => getHrSettings(concreteProp),
  });
  const { data: staff = [] } = useQuery({
    queryKey: ["staff-hr-active", activePropertyId],
    queryFn: () => listStaffHr(true, activePropertyId),
  });
  const { data: advances = [] } = useQuery({
    queryKey: ["advances", "all", activePropertyId],
    queryFn: () => listAdvances({ propertyId: activePropertyId }),
  });

  const [open, setOpen] = useState(false);
  const [staffId, setStaffId] = useState("");
  const [amount, setAmount] = useState<number>(0);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [mode, setMode] = useState("Cash");
  const [postCashbook, setPostCashbook] = useState(true);
  const [notes, setNotes] = useState("");

  const staffById = new Map(staff.map((s) => [s.id, s]));

  const create = useMutation({
    mutationFn: async () => {
      if (!staffId) throw new Error("Select staff");
      if (!(amount > 0)) throw new Error("Amount must be > 0");
      const st = staffById.get(staffId);
      const adv = await createAdvance({
        staff_id: staffId,
        amount,
        advance_date: date,
        payment_mode: mode,
        notes: notes || null,
      });

      if (postCashbook) {
        try {
          const res = await syncStaffPayoutToCashbook({
            propertyId: st?.property_id || concreteProp,
            staffId,
            staffName: st?.name || "Staff",
            amount,
            occurredAt: date,
            kind: "advance",
            description: `Staff Advance (${mode}) · ${st?.name || "Staff"}`,
            notes: notes || null,
          });
          if (res.cashTxId) await updateAdvanceCashTx(adv.id, res.cashTxId);
        } catch (err: any) {
          await deleteAdvance(adv.id).catch(() => {});
          throw err;
        }
      }
    },
    onSuccess: () => {
      toast.success("Advance recorded");
      setOpen(false);
      setStaffId("");
      setAmount(0);
      setNotes("");
      qc.invalidateQueries({ queryKey: ["advances"] });
      qc.invalidateQueries({ queryKey: ["cash-tx"] });
    },
    onError: (e: any) => toast.error(e.message ?? "Failed"),
  });

  const del = useMutation({
    mutationFn: deleteAdvance,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["advances"] }); toast.success("Deleted"); },
  });

  const totalOutstanding = advances.reduce((s, a) => s + remainingAdvanceBalance(a), 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="text-sm text-muted-foreground">
          Total unrecovered balance: <span className="text-amber-400 font-semibold">{inr(totalOutstanding)}</span>
        </div>
        {canEdit && (
          <Button onClick={() => { setPostCashbook(hrSettings.auto_post_cashbook_default); setOpen(true); }}>
            <Plus className="h-4 w-4" /> Record Advance
          </Button>
        )}
      </div>
      <div className="rounded-md border border-border overflow-x-auto bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Employee</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Recovered</TableHead>
              <TableHead className="text-right">Remaining</TableHead>
              <TableHead>Status / Mode</TableHead>
              <TableHead>Notes</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {advances.length === 0 && (
              <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">No advances</TableCell></TableRow>
            )}
            {advances.map((a) => {
              const rem = remainingAdvanceBalance(a);
              const rec = Math.round((Number(a.amount) - rem) * 100) / 100;
              return (
                <TableRow key={a.id}>
                  <TableCell className="text-xs">{a.advance_date}</TableCell>
                  <TableCell>{staffById.get(a.staff_id)?.name ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{inr(Number(a.amount))}</TableCell>
                  <TableCell className="text-right text-emerald-400 tabular-nums">{inr(rec)}</TableCell>
                  <TableCell className="text-right text-amber-400 font-medium tabular-nums">{inr(rem)}</TableCell>
                  <TableCell className="text-xs">
                    {rem <= 0
                      ? <span className="text-emerald-400">Recovered ({a.recovered_in_month ?? "Full"})</span>
                      : rec > 0
                        ? <span className="text-sky-400">Partial</span>
                        : <span className="text-amber-400">Pending</span>}
                    {a.cash_tx_id && <div className="text-[10px] text-muted-foreground">Cashbook ✓</div>}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{a.notes ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    {canEdit && rem >= Number(a.amount) && !a.cash_tx_id && (
                      <Button variant="ghost" size="icon" onClick={() => del.mutate(a.id)}>
                        <Trash2 className="h-4 w-4 text-red-400" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Salary Advance</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <Field label="Employee *">
              <select className={inputCls} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                <option value="">Select...</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Date"><input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
              <Field label="Payment Mode">
                <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option>Cash</option><option>UPI</option><option>Bank Transfer</option>
                </select>
              </Field>
            </div>
            <Field label="Amount (₹) *">
              <input type="number" className={inputCls} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} />
            </Field>
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={postCashbook} onCheckedChange={setPostCashbook} />
              Post advance as expense in hotel Cashbook
            </label>
            <Field label="Notes">
              <textarea className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------- Reports tab ----------
function ReportsTab({ month }: { month: string }) {
  const { activePropertyId, isAllPropertiesMode } = useProperty();
  const branding = usePropertyBranding(isAllPropertiesMode ? undefined : activePropertyId);
  const range = monthRange(month);
  const numDays = daysInMonth(month);
  const days = Array.from({ length: numDays }, (_, i) => i + 1);

  const { data: staff = [] } = useQuery({
    queryKey: ["staff-hr", activePropertyId],
    queryFn: () => listStaffHr(false, activePropertyId),
  });
  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ propertyId: activePropertyId }),
  });
  const { data: attendance = [] } = useQuery({
    queryKey: ["attendance", activePropertyId, range.from, range.to],
    queryFn: () => listAttendance({ from: range.from, to: range.to, propertyId: activePropertyId }),
  });
  const { data: approvedLeaves = [] } = useQuery({
    queryKey: ["staff-leave-requests", activePropertyId, "Approved"],
    queryFn: () => listLeaveRequests({ propertyId: activePropertyId, status: "Approved" }),
  });
  const { data: advances = [] } = useQuery({
    queryKey: ["advances", "all", activePropertyId],
    queryFn: () => listAdvances({ propertyId: activePropertyId }),
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["salary-payments", activePropertyId, month],
    queryFn: () => listSalaryPayments({ month, propertyId: activePropertyId }),
  });
  const { data: basisData } = useQuery({ queryKey: ["salary-basis"], queryFn: getSalaryBasis });
  const basis = basisData?.basis ?? "30";

  const activeStaff = useMemo(() => staff.filter((s) => s.active), [staff]);
  const shiftById = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);
  const reportStaffById = useMemo(() => new Map(staff.map((s) => [s.id, s])), [staff]);
  const paymentsByStaffId = useMemo(() => new Map(payments.map((p) => [p.staff_id, p])), [payments]);
  const nameById = new Map(staff.map((s) => [s.id, s.name]));
  const staffPropertyMap = useMemo(() => new Map(staff.map((s) => [s.id, s.property_id ?? null])), [staff]);

  const computedRows = useMemo(() => {
    return activeStaff.map((s) => {
      const unrec = advances.filter((a) => a.staff_id === s.id).reduce((sum, a) => sum + remainingAdvanceBalance(a), 0);
      return computeSalary({
        staff: s,
        month,
        basis,
        attendance,
        shiftsById: shiftById,
        approvedLeaves,
        unrecoveredAdvanceTotal: unrec,
        existing: paymentsByStaffId.get(s.id) ?? null,
      });
    });
  }, [activeStaff, advances, month, basis, attendance, shiftById, approvedLeaves, paymentsByStaffId]);

  const musterMap = useMemo(
    () => buildMusterRollMap({ staff: activeStaff, attendance, month }),
    [activeStaff, attendance, month],
  );

  function exportMusterCsv() {
    const csvRows = activeStaff.map((s) => {
      const rec: Record<string, any> = { Employee: s.name, Code: s.employee_code ?? "", Designation: s.designation ?? "" };
      for (const d of days) {
        const dstr = `${month}-${String(d).padStart(2, "0")}`;
        rec[String(d)] = musterMap.get(`${s.id}|${dstr}`) ?? "-";
      }
      return rec;
    });
    downloadCSV(`Muster_Roll_${month}.csv`, csvRows);
  }

  function exportWageRegisterCsv() {
    const csvRows = computedRows.map((r) => {
      const p = paymentsByStaffId.get(r.staff_id);
      return {
        Employee: r.name,
        PayType: r.pay_type,
        Present: r.present_days,
        HalfDay: r.halfday_count,
        Absent: r.absent_days,
        PaidLeave: r.paid_leave_days,
        WeekOff: r.week_off_days,
        BasePay: r.base_pay,
        OTHours: r.overtime_hours,
        OTPay: r.overtime_pay,
        Bonus: r.bonus,
        Incentives: r.incentives,
        Gross: r.gross,
        AbsentDed: r.absent_deduction,
        HalfDed: r.halfday_deduction,
        LateFine: r.late_fine_deduction,
        PF: r.pf_deduction,
        ESI: r.esi_deduction,
        PT: r.pt_deduction,
        TDS: r.tds_deduction,
        AdvanceRecovery: r.advance_recovery,
        NetPayable: r.net,
        PaidAmount: p?.paid_amount ?? 0,
        Status: p?.status ?? "Pending",
        Mode: p?.payment_mode ?? "",
      };
    });
    downloadCSV(`Wage_Register_${month}.csv`, csvRows);
  }

  function exportStatutoryCsv() {
    const csvRows = computedRows
      .filter((r) => r.pf_deduction > 0 || r.esi_deduction > 0 || r.pt_deduction > 0 || r.tds_deduction > 0)
      .map((r) => ({
        Employee: r.name,
        Gross: r.gross,
        PF_Employee: r.pf_deduction,
        ESI_Employee: r.esi_deduction,
        ProfessionalTax: r.pt_deduction,
        TDS: r.tds_deduction,
      }));
    downloadCSV(`Statutory_PF_ESI_${month}.csv`, csvRows);
  }

  const advRows = useMemo(() => {
    return advances.map((a) => {
      const rem = remainingAdvanceBalance(a);
      return {
        staff_id: a.staff_id,
        date: a.advance_date,
        name: nameById.get(a.staff_id) ?? "—",
        amount: Number(a.amount),
        recovered: Math.round((Number(a.amount) - rem) * 100) / 100,
        remaining: rem,
        status: rem <= 0 ? `Recovered (${a.recovered_in_month ?? "Full"})` : rem < Number(a.amount) ? "Partial" : "Outstanding",
      };
    });
  }, [advances, nameById]);

  return (
    <div className="space-y-6">
      <div className="luxe-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-base">Statutory & Compliance Exports ({month})</h3>
          <p className="text-xs text-muted-foreground">Download PagarBook-ready Muster Rolls, Wage Registers & PF/ESI Summaries.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={exportMusterCsv}><FileSpreadsheet className="h-3.5 w-3.5" /> Muster CSV</Button>
          <Button variant="outline" size="sm" onClick={() => downloadMusterRollPdf({ month, hotelName: branding.name, days, staffNames: activeStaff, cellMap: musterMap })}>
            <FileDown className="h-3.5 w-3.5" /> Muster PDF
          </Button>
          <Button variant="outline" size="sm" onClick={exportWageRegisterCsv}><FileSpreadsheet className="h-3.5 w-3.5" /> Wage Register CSV</Button>
          <Button variant="outline" size="sm" onClick={() => downloadWageRegisterPdf({ month, hotelName: branding.name, rows: computedRows, paymentsByStaffId })}>
            <FileDown className="h-3.5 w-3.5" /> Wage Register PDF
          </Button>
          <Button variant="outline" size="sm" onClick={exportStatutoryCsv}><FileSpreadsheet className="h-3.5 w-3.5" /> PF/ESI/PT CSV</Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const ecr = buildPfEcrRows({ computedRows, staffById: reportStaffById });
              if (ecr.length === 0) {
                toast.info("No PF-enabled staff found for this month");
                return;
              }
              downloadCSV(`PF_ECR_Summary_${month}.csv`, ecr);
            }}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> PF ECR CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const esi = buildEsiStatementRows({ computedRows, staffById: reportStaffById });
              if (esi.length === 0) {
                toast.info("No ESI-enabled staff found for this month");
                return;
              }
              downloadCSV(`ESI_Statement_${month}.csv`, esi);
            }}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> ESI Statement CSV
          </Button>
        </div>
      </div>

      <ReportCard title="Wage Register Summary">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Employee</TableHead>
            <TableHead className="text-right">Gross</TableHead>
            <TableHead className="text-right">Statutory</TableHead>
            <TableHead className="text-right">Other Ded.</TableHead>
            <TableHead className="text-right">Net</TableHead>
            <TableHead className="text-right">Paid</TableHead>
            <TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {computedRows.length === 0 && <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-4">No staff</TableCell></TableRow>}
            {computedRows.map((r) => {
              const p = paymentsByStaffId.get(r.staff_id);
              const stat = r.pf_deduction + r.esi_deduction + r.pt_deduction + r.tds_deduction;
              return (
                <TableRow key={r.staff_id}>
                  <TableCell className="font-medium">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{r.name}</span>
                      {isAllPropertiesMode && staffPropertyMap.get(r.staff_id) && (
                        <span className="inline-flex items-center rounded border border-gold/30 bg-gold-soft/30 px-1.5 py-0.5 text-[10px] font-medium text-gold">
                          {getPropertyDisplayName(staffPropertyMap.get(r.staff_id))}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">{inr(r.gross)}</TableCell>
                  <TableCell className="text-right text-red-400">{inr(stat)}</TableCell>
                  <TableCell className="text-right text-red-400">{inr(r.total_deductions - stat)}</TableCell>
                  <TableCell className="text-right font-semibold text-gold">{inr(r.net)}</TableCell>
                  <TableCell className="text-right">{inr(p?.paid_amount ?? 0)}</TableCell>
                  <TableCell><StatusPill s={(p?.status ?? "Pending") as SalaryStatus} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </ReportCard>

      <ReportCard title="Advance Ledger Register">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Date</TableHead>
            <TableHead>Employee</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead className="text-right">Recovered</TableHead>
            <TableHead className="text-right">Remaining</TableHead>
            <TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {advRows.length === 0 && <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-4">No advances recorded</TableCell></TableRow>}
            {advRows.map((r, i) => (
              <TableRow key={i}>
                <TableCell className="text-xs">{r.date}</TableCell>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell className="text-right">{inr(r.amount)}</TableCell>
                <TableCell className="text-right text-emerald-400">{inr(r.recovered)}</TableCell>
                <TableCell className="text-right text-amber-400">{inr(r.remaining)}</TableCell>
                <TableCell className="text-xs">{r.status}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ReportCard>
    </div>
  );
}

function ReportCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="luxe-card rounded-xl p-4 space-y-2">
      <h3 className="font-display text-base">{title}</h3>
      <div className="rounded-md border border-border overflow-x-auto bg-card">{children}</div>
    </div>
  );
}
