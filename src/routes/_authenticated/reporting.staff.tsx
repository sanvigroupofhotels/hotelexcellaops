import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronLeft, ChevronRight, Clock, FileSpreadsheet, IndianRupee, Loader2, Timer, TrendingUp, Users, Wallet,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import {
  listAdvances,
  listAttendance,
  listLeaveRequests,
  listSalaryPayments,
  listStaffHr,
  listStaffShifts,
  monthKey,
  monthRange,
} from "@/lib/staff-hr-api";
import { computeHrmsAnalytics } from "@/lib/hrms-analytics-and-statutory";
import { downloadCSV } from "@/lib/csv";

export const Route = createFileRoute("/_authenticated/reporting/staff")({
  component: () => (
    <PermissionGate permission="reporting.staff.view">
      <StaffAnalyticsPage />
    </PermissionGate>
  ),
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function StaffAnalyticsPage() {
  const { activePropertyId, isAllPropertiesMode, properties, setActivePropertyId, canSwitchProperty } = useProperty();
  const [monthDate, setMonthDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d;
  });

  const month = monthKey(monthDate);
  const { from, to } = monthRange(month);

  function shiftMonth(delta: number) {
    const d = new Date(monthDate);
    d.setMonth(d.getMonth() + delta);
    d.setDate(1);
    setMonthDate(d);
  }

  const { data: staff = [], isLoading: loadingStaff } = useQuery({
    queryKey: ["staff-hr", activePropertyId],
    queryFn: () => listStaffHr(true, activePropertyId),
  });

  const { data: attendance = [], isLoading: loadingAtt } = useQuery({
    queryKey: ["attendance", activePropertyId, from, to],
    queryFn: () => listAttendance({ from, to, propertyId: activePropertyId }),
  });

  const { data: payments = [], isLoading: loadingPay } = useQuery({
    queryKey: ["salary-payments", activePropertyId, month],
    queryFn: () => listSalaryPayments({ month, propertyId: activePropertyId }),
  });

  const { data: advances = [] } = useQuery({
    queryKey: ["advances", activePropertyId],
    queryFn: () => listAdvances({ propertyId: activePropertyId }),
  });

  const { data: leaveRequests = [] } = useQuery({
    queryKey: ["leave-requests", activePropertyId, month],
    queryFn: () => listLeaveRequests({ propertyId: activePropertyId }),
  });

  const { data: shifts = [] } = useQuery({
    queryKey: ["staff-shifts", activePropertyId],
    queryFn: () => listStaffShifts({ activeOnly: true, propertyId: activePropertyId }),
  });

  const analytics = useMemo(
    () =>
      computeHrmsAnalytics({
        month,
        staff,
        attendance,
        payments,
        advances,
        leaveRequests,
        shifts,
      }),
    [month, staff, attendance, payments, advances, leaveRequests, shifts],
  );

  function exportDepartmentCsv() {
    downloadCSV(
      `Staff_Department_Analytics_${month}.csv`,
      analytics.departments.map((d) => ({
        Month: month,
        Department: d.department,
        "Staff Count": d.staffCount,
        "Attendance %": d.presentPct,
        "Total Deductions": d.totalDeductions,
        "Net Payout": d.netPayout,
      })),
    );
  }

  const loading = loadingStaff || loadingAtt || loadingPay;
  const propertyLabel = isAllPropertiesMode
    ? "All Properties (Group)"
    : getPropertyDisplayName(activePropertyId);

  return (
    <div className="min-h-screen">
      <Topbar
        title="Staff & HRMS Analytics"
        subtitle={`Attendance rate, late penalties, overtime & payroll cost · ${propertyLabel}`}
      />
      <main className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
        {/* Header Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(-1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="font-display text-lg min-w-[160px] text-center">
              {monthDate.toLocaleString(undefined, { month: "long", year: "numeric" })}
            </span>
            <Button variant="ghost" size="icon" onClick={() => shiftMonth(1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canSwitchProperty && properties.length > 1 && (
              <select
                value={activePropertyId ?? "all"}
                onChange={(e) => setActivePropertyId(e.target.value as any)}
                className="bg-input/60 border border-border rounded-md px-3 py-1.5 text-xs"
              >
                <option value="all">All Properties</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={exportDepartmentCsv}
              disabled={analytics.departments.length === 0}
            >
              <FileSpreadsheet className="h-4 w-4" /> Export Department CSV
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="p-16 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : (
          <>
            {/* KPI Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard
                icon={<Users className="h-4 w-4 text-emerald-400" />}
                label="Attendance Rate"
                value={`${analytics.attendanceRatePct.toFixed(1)}%`}
                sub={`${analytics.activeStaffCount} active staff`}
              />
              <KpiCard
                icon={<Clock className="h-4 w-4 text-amber-400" />}
                label="Total Late Minutes"
                value={`${analytics.totalLateMinutes} mins`}
                sub="Across monthly punches"
              />
              <KpiCard
                icon={<Timer className="h-4 w-4 text-gold" />}
                label="Overtime Hours & Cost"
                value={`${analytics.totalOvertimeHours.toFixed(1)} hrs`}
                sub={`OT Payout: ${inr(analytics.totalOvertimeCost)}`}
              />
              <KpiCard
                icon={<IndianRupee className="h-4 w-4 text-gold" />}
                label="Salary Payout"
                value={inr(analytics.totalNetPayroll)}
                sub={`Gross ${inr(analytics.totalGrossPayroll)} · Paid ${inr(analytics.totalPaidPayroll)}`}
              />
            </div>

            {/* Department Breakdown + Advance & Recovery Progress */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-8 luxe-card rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-base flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-gold" /> Department Breakdown ({month})
                  </h3>
                </div>
                <div className="rounded-md border border-border overflow-x-auto bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Department</TableHead>
                        <TableHead className="text-right">Staff</TableHead>
                        <TableHead className="text-right">Present %</TableHead>
                        <TableHead className="text-right">Deductions</TableHead>
                        <TableHead className="text-right">Net Payout</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {analytics.departments.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                            No active staff data for {month}.
                          </TableCell>
                        </TableRow>
                      )}
                      {analytics.departments.map((d) => (
                        <TableRow key={d.department}>
                          <TableCell className="font-medium">{d.department}</TableCell>
                          <TableCell className="text-right tabular-nums">{d.staffCount}</TableCell>
                          <TableCell className="text-right tabular-nums">{d.presentPct.toFixed(1)}%</TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">
                            {inr(d.totalDeductions)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-semibold text-gold">
                            {inr(d.netPayout)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>

              <div className="lg:col-span-4 luxe-card rounded-xl p-4 space-y-4">
                <h3 className="font-display text-base flex items-center gap-2">
                  <Wallet className="h-4 w-4 text-gold" /> Advance & Recovery Progress
                </h3>
                <div className="space-y-3">
                  <div className="rounded-lg border border-border/60 bg-muted/25 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Advances Issued ({month})
                    </div>
                    <div className="font-display text-xl mt-0.5 text-foreground">
                      {inr(analytics.advancesSummary.issuedThisMonth)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-emerald-300">
                      Recovered via Payroll ({month})
                    </div>
                    <div className="font-display text-xl mt-0.5 text-emerald-300">
                      {inr(analytics.advancesSummary.recoveredInPayroll)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                    <div className="text-[11px] uppercase tracking-wider text-amber-300">
                      Remaining Unrecovered Balance
                    </div>
                    <div className="font-display text-xl mt-0.5 text-amber-300">
                      {inr(analytics.advancesSummary.remainingBalance)}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="luxe-card rounded-xl p-4 space-y-1.5">
      <div className="flex items-center justify-between text-xs text-muted-foreground uppercase tracking-wider">
        <span>{label}</span>
        {icon}
      </div>
      <div className="font-display text-2xl text-foreground tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}
