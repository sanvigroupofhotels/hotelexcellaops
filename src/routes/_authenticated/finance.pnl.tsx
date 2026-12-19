import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Building2, Download, Layers, Loader2 } from "lucide-react";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { MetricCard } from "@/components/money";
import { Button } from "@/components/ui/button";
import { ALL_PROPERTIES_ID, resolveConcretePropertyId, useProperty } from "@/context/property-context";
import { downloadCSV } from "@/lib/csv";
import { cn } from "@/lib/utils";
import {
  buildItrPnlExportRows,
  getFinancialYearRange,
  loadItrFinancialYearReport,
  type ItrReportScope,
} from "@/lib/finance";

export const Route = createFileRoute("/_authenticated/finance/pnl")({
  component: () => <AdminOnly><FinancePnlPage /></AdminOnly>,
});

const inr = (n: number) =>
  "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function defaultFyStartYear(): number {
  const now = new Date();
  return now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
}

function FinancePnlPage() {
  const { properties, activePropertyId, canSwitchProperty } = useProperty();
  const [fyStartYear, setFyStartYear] = useState<number>(defaultFyStartYear);
  const [scope, setScope] = useState<ItrReportScope>(() =>
    activePropertyId === ALL_PROPERTIES_ID ? "consolidated" : "single",
  );
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(() =>
    resolveConcretePropertyId(activePropertyId),
  );

  useEffect(() => {
    if (activePropertyId === ALL_PROPERTIES_ID) {
      setScope("consolidated");
    } else if (activePropertyId) {
      setSelectedPropertyId(activePropertyId);
    }
  }, [activePropertyId]);

  const fyOptions = useMemo(() => {
    const cur = defaultFyStartYear();
    return [cur - 1, cur, cur + 1].map((y) => ({
      year: y,
      ...getFinancialYearRange(y),
    }));
  }, []);

  const reportQuery = useQuery({
    queryKey: ["finance-itr-report", scope, selectedPropertyId, fyStartYear],
    queryFn: () =>
      loadItrFinancialYearReport({
        scope,
        propertyId: scope === "single" ? selectedPropertyId : undefined,
        fyStartYear,
      }),
  });

  const report = reportQuery.data;

  const handleExportCsv = () => {
    if (!report) return;
    try {
      const rows = buildItrPnlExportRows(report);
      const suffix = scope === "consolidated" ? "sanvi-group" : selectedPropertyId;
      downloadCSV(`ITR-PnL-${report.fyLabel.replace(/\s+/g, "")}-${suffix}.csv`, rows);
      toast.success(`Exported ${report.fyLabel} CA P&L schedule`);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  const marginPct = useMemo(() => {
    if (!report || report.totals.grossRevenueNetOfGst <= 0) return 0;
    return Math.round(
      (report.totals.netOperatingProfit / report.totals.grossRevenueNetOfGst) * 1000,
    ) / 10;
  }, [report]);

  return (
    <>
      <Topbar
        title="Annual P&L & ITR Schedule"
        subtitle="CA-ready Profit & Loss, Capex, and Sec 40A(3) compliance by property PAN or Consolidated Group"
      />
      <div className="px-3 sm:px-4 md:px-8 py-4 md:py-6 pb-28 md:pb-8 space-y-4 md:space-y-5 max-w-[1600px]">
        {/* Controls */}
        <div className="luxe-card rounded-xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-end gap-3">
            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                Financial Year
              </span>
              <select
                aria-label="Financial Year"
                value={fyStartYear}
                onChange={(e) => setFyStartYear(Number(e.target.value))}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-3 py-2 text-sm min-h-10"
              >
                {fyOptions.map((opt) => (
                  <option key={opt.year} value={opt.year}>
                    {opt.fyLabel} ({opt.fyStart} to {opt.fyEnd})
                  </option>
                ))}
              </select>
            </label>

            {canSwitchProperty && (
              <div className="space-y-1">
                <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                  Entity PAN Mode
                </span>
                <div className="grid grid-cols-2 sm:inline-flex rounded-md border border-border overflow-hidden w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setScope("single")}
                    className={cn(
                      "inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-10 text-xs transition",
                      scope === "single"
                        ? "bg-gold text-charcoal font-medium"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Building2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="sm:hidden">Per-PAN</span>
                    <span className="hidden sm:inline">Per-Property / Per-PAN</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope("consolidated")}
                    className={cn(
                      "inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-10 text-xs transition",
                      scope === "consolidated"
                        ? "bg-gold text-charcoal font-medium"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0" />
                    <span className="sm:hidden">Group View</span>
                    <span className="hidden sm:inline">Consolidated Group View</span>
                  </button>
                </div>
              </div>
            )}

            {scope === "single" && (
              <label className="block space-y-1">
                <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                  Property &amp; PAN
                </span>
                <select
                  aria-label="Property"
                  value={selectedPropertyId}
                  disabled={!canSwitchProperty}
                  onChange={(e) => setSelectedPropertyId(e.target.value)}
                  className="w-full sm:w-auto sm:min-w-[220px] bg-input/60 border border-border rounded-md px-3 py-2 text-sm min-h-10"
                >
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.pan ? `· PAN ${p.pan}` : "· PAN Unassigned"}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={!report}
            className="w-full sm:w-auto min-h-9"
          >
            <Download className="h-3.5 w-3.5 mr-1.5" /> Export CA P&amp;L CSV
          </Button>
        </div>

        {reportQuery.isLoading ? (
          <div className="luxe-card rounded-xl p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : !report ? null : (
          <>
            {/* Top P&L Metrics */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <MetricCard
                label="Gross Revenue (Net of GST)"
                value={report.totals.grossRevenueNetOfGst}
                tone="gold"
                sublabel={`Accomm ${inr(report.totals.accommodationRevenueNet)} · Food/Charges ${inr(report.totals.foodAndChargesRevenueNet)}`}
              />
              <MetricCard
                label="Operating Expenses"
                value={report.totals.operatingExpenses}
                sublabel={`Payroll included: ${inr(report.totals.payrollExpenses)}`}
              />
              <MetricCard
                label="Operating Profit (EBITDA)"
                value={report.totals.netOperatingProfit}
                tone={report.totals.netOperatingProfit >= 0 ? "success" : "warning"}
                sublabel={`Operating margin: ${marginPct}%`}
              />
              <MetricCard
                label="Capital Expenditure (Capex)"
                value={report.totals.capexTotal}
                sublabel="Tracked separately (ex-GST where ITC claimed)"
              />
            </div>

            {/* Dual-PAN & Consolidated Property Breakdown */}
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
                <h3 className="font-display text-lg">
                  {scope === "consolidated" ? "Per-PAN Tax Grouping" : "Active Entity PAN Schedule"}
                </h3>
                <div className="md:hidden space-y-2 tabular-nums">
                  {report.byPan.map((pg) => (
                    <div key={pg.pan} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-semibold">
                            {pg.pan === "UNASSIGNED_PAN" ? "Not Configured" : pg.pan}
                          </div>
                          <div className="text-[11px] text-muted-foreground">{pg.propertyNames.join(", ")}</div>
                        </div>
                        <div className="font-semibold text-gold shrink-0">{inr(pg.netOperatingProfit)}</div>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
                        <div>Revenue: <span className="text-foreground">{inr(pg.grossRevenueNetOfGst)}</span></div>
                        <div>Opex: <span className="text-foreground">{inr(pg.operatingExpenses)}</span></div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground text-left">
                        <th className="py-2 pr-3">PAN</th>
                        <th className="py-2 pr-3">Entities</th>
                        <th className="py-2 px-2 text-right">Revenue</th>
                        <th className="py-2 px-2 text-right">Opex</th>
                        <th className="py-2 pl-2 text-right">Profit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50 tabular-nums">
                      {report.byPan.map((pg) => (
                        <tr key={pg.pan}>
                          <td className="py-2 pr-3 font-mono font-medium">
                            {pg.pan === "UNASSIGNED_PAN" ? "Not Configured" : pg.pan}
                          </td>
                          <td className="py-2 pr-3">{pg.propertyNames.join(", ")}</td>
                          <td className="py-2 px-2 text-right">{inr(pg.grossRevenueNetOfGst)}</td>
                          <td className="py-2 px-2 text-right">{inr(pg.operatingExpenses)}</td>
                          <td className="py-2 pl-2 text-right font-semibold text-gold">
                            {inr(pg.netOperatingProfit)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
                <h3 className="font-display text-lg">Year-End Tax &amp; Balance Sheet Schedules</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-nums">
                  <div className="rounded-lg border border-border/60 p-3">
                    <div className="text-muted-foreground">Output GST Collected</div>
                    <div className="text-base font-semibold mt-0.5">
                      {inr(report.totals.outputGstCollected)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 p-3">
                    <div className="text-muted-foreground">Input ITC Claimed</div>
                    <div className="text-base font-semibold text-emerald-400 mt-0.5">
                      {inr(report.totals.inputItcClaimed)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 p-3">
                    <div className="text-muted-foreground">Security Deposits Held (Liability)</div>
                    <div className="text-base font-semibold mt-0.5">
                      {inr(report.totals.securityDepositsHeldLiability)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 p-3">
                    <div className="text-muted-foreground">Pending Guest Receivables</div>
                    <div className="text-base font-semibold text-amber-400 mt-0.5">
                      {inr(report.totals.pendingGuestReceivables)}
                    </div>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground pt-1">
                  Total TDS Deducted (Expenses + Payroll):{" "}
                  <strong className="text-foreground tabular-nums">
                    {inr(report.totals.tdsDeductedTotal)}
                  </strong>
                </div>
              </section>
            </div>

            {/* Operating Expenses by Standard ITR Head */}
            <section className="luxe-card rounded-xl p-5 space-y-3">
              <div>
                <h3 className="font-display text-lg">Operating Expenses by ITR Head</h3>
                <p className="text-xs text-muted-foreground">
                  Combines Finance Bills, Salaries, and unlinked Cashbook entries (automatically
                  deduplicated).
                </p>
              </div>
              {report.expenseHeads.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  No operating expenses recorded for {report.fyLabel}.
                </p>
              ) : (
                <>
                  <div className="md:hidden space-y-2 tabular-nums">
                    {report.expenseHeads.map((h) => (
                      <div key={h.itrHead} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium">{h.itrHead}</div>
                            <div className="text-[11px] text-muted-foreground">{h.entryCount} entr{h.entryCount === 1 ? "y" : "ies"}</div>
                          </div>
                          <div className="font-semibold text-gold shrink-0">{inr(h.totalAmount)}</div>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
                          <div>Cash: <span className="text-foreground">{inr(h.cashAmount)}</span></div>
                          <div>Bank: <span className="text-foreground">{inr(h.nonCashAmount)}</span></div>
                          <div>ITC: <span className="text-emerald-400">{inr(h.gstClaimedAsItc)}</span></div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground text-left">
                          <th className="py-2 pr-3">ITR Expense Head</th>
                          <th className="py-2 px-2 text-right">Entries</th>
                          <th className="py-2 px-2 text-right">Cash</th>
                          <th className="py-2 px-2 text-right">Non-Cash (Bank/UPI/OTA)</th>
                          <th className="py-2 px-2 text-right">ITC Claimed</th>
                          <th className="py-2 pl-2 text-right">Total P&amp;L Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50 tabular-nums">
                        {report.expenseHeads.map((h) => (
                          <tr key={h.itrHead}>
                            <td className="py-2 pr-3 font-medium">{h.itrHead}</td>
                            <td className="py-2 px-2 text-right">{h.entryCount}</td>
                            <td className="py-2 px-2 text-right">{inr(h.cashAmount)}</td>
                            <td className="py-2 px-2 text-right">{inr(h.nonCashAmount)}</td>
                            <td className="py-2 px-2 text-right text-emerald-400">
                              {inr(h.gstClaimedAsItc)}
                            </td>
                            <td className="py-2 pl-2 text-right font-semibold">{inr(h.totalAmount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>

            {/* Section 40A(3) Cash Risk Alerts */}
            <section className="luxe-card rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={cn(
                    "h-4 w-4",
                    report.cashOver10kAlerts.length > 0 ? "text-amber-400" : "text-emerald-400",
                  )}
                />
                <h3 className="font-display text-lg">
                  Section 40A(3) Cash Risk Alerts (&gt; ₹10,000)
                </h3>
              </div>
              {report.cashOver10kAlerts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No single cash payments exceeding ₹10,000 found in {report.fyLabel}.
                </p>
              ) : (
                <>
                  <div className="md:hidden space-y-2 tabular-nums">
                    {report.cashOver10kAlerts.map((a) => (
                      <div key={a.id} className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-medium truncate">{a.description}</div>
                          <div className="font-semibold text-amber-400 shrink-0">{inr(a.amount)}</div>
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {a.date} · {a.propertyId} · {a.source === "finance_expense" ? "Expense Ledger" : "Cashbook"}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground text-left">
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Property</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3">Description</th>
                          <th className="py-2 pl-2 text-right">Cash Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50 tabular-nums">
                        {report.cashOver10kAlerts.map((a) => (
                          <tr key={a.id} className="bg-amber-500/5">
                            <td className="py-2 pr-3">{a.date}</td>
                            <td className="py-2 pr-3">{a.propertyId}</td>
                            <td className="py-2 pr-3">
                              {a.source === "finance_expense" ? "Expense Ledger" : "Cashbook"}
                            </td>
                            <td className="py-2 pr-3">{a.description}</td>
                            <td className="py-2 pl-2 text-right font-semibold text-amber-400">
                              {inr(a.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
