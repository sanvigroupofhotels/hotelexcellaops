import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { MetricCard } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ALL_PROPERTIES_ID, useProperty } from "@/context/property-context";
import { usePermissions } from "@/hooks/use-permissions";
import { useUserRole } from "@/hooks/use-role";
import { downloadCSV } from "@/lib/csv";
import { cn, toLocalYMD } from "@/lib/utils";
import {
  buildGstr1ExcelSheets,
  buildGstr1UnifiedRows,
  buildGstr3BSummaryRows,
  downloadGstr3BSummaryPdf,
  downloadXlsxWorkbook,
  getGstFilingPeriod,
  loadAllPropertiesMonthlyGstSummaries,
  loadPropertyMonthlyGstSummary,
  upsertGstFilingPeriod,
  type GstPeriodStatus,
  type GstPeriodSummary,
} from "@/lib/finance";

export const Route = createFileRoute("/_authenticated/finance/tax-summary")({
  component: FinanceTaxSummaryPage,
});

const inr = (n: number) =>
  "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STATUS_BADGE: Record<GstPeriodStatus, { label: string; cls: string }> = {
  draft: {
    label: "Draft",
    cls: "border-border bg-muted/40 text-muted-foreground",
  },
  reviewed: {
    label: "Reviewed",
    cls: "border-amber-500/40 bg-amber-500/10 text-amber-400",
  },
  filed: {
    label: "Filed",
    cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
  },
};

function currentPeriodMonth(): string {
  return toLocalYMD().slice(0, 7);
}

function FinanceTaxSummaryPage() {
  const qc = useQueryClient();
  const { properties, activePropertyId, canSwitchProperty } = useProperty();
  const { has } = usePermissions();
  const { isAdmin, isOwner } = useUserRole();
  const canManage = isAdmin || isOwner || has("finance.manage");

  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(
    activePropertyId || properties[0]?.id || "hotel-excella",
  );
  useEffect(() => {
    if (activePropertyId) setSelectedPropertyId(activePropertyId);
  }, [activePropertyId]);

  const [periodMonth, setPeriodMonth] = useState<string>(currentPeriodMonth);
  const [fileDialogOpen, setFileDialogOpen] = useState(false);
  const [arnInput, setArnInput] = useState("");
  const [notesInput, setNotesInput] = useState("");

  // Editable GSTR-3B monthly adjustments
  const [otaTcsCredit, setOtaTcsCredit] = useState("0");
  const [rcmTax, setRcmTax] = useState("0");
  const [itcReversal, setItcReversal] = useState("0");
  const [gstr2bAdj, setGstr2bAdj] = useState("0");

  const isAllMode = selectedPropertyId === ALL_PROPERTIES_ID;

  const singleQuery = useQuery({
    queryKey: ["finance-gst-summary", selectedPropertyId, periodMonth],
    queryFn: () => loadPropertyMonthlyGstSummary(selectedPropertyId, periodMonth),
    enabled: !isAllMode && Boolean(selectedPropertyId),
  });

  const periodMetaQuery = useQuery({
    queryKey: ["finance-gst-period", selectedPropertyId, periodMonth],
    queryFn: () => getGstFilingPeriod(selectedPropertyId, periodMonth),
    enabled: !isAllMode && Boolean(selectedPropertyId),
  });

  const allQuery = useQuery({
    queryKey: ["finance-gst-summary-all", periodMonth],
    queryFn: () => loadAllPropertiesMonthlyGstSummaries(periodMonth),
    enabled: isAllMode,
  });

  useEffect(() => {
    const p = periodMetaQuery.data;
    setOtaTcsCredit(String(p?.ota_tcs_credit ?? 0));
    setRcmTax(String(p?.rcm_tax ?? 0));
    setItcReversal(String(p?.itc_reversal ?? 0));
    setGstr2bAdj(String(p?.gstr2b_adjustment ?? 0));
    setArnInput(p?.arn_number ?? "");
    setNotesInput(p?.notes ?? "");
  }, [periodMetaQuery.data, selectedPropertyId, periodMonth]);

  const summary = singleQuery.data;
  const periodMeta = periodMetaQuery.data;
  const status: GstPeriodStatus = summary?.status ?? periodMeta?.status ?? "draft";

  const saveAdjustmentsMutation = useMutation({
    mutationFn: async (nextStatus?: GstPeriodStatus) => {
      if (!summary) throw new Error("Summary not loaded");
      const targetStatus = nextStatus ?? status;
      return upsertGstFilingPeriod({
        property_id: selectedPropertyId,
        period_month: periodMonth,
        gstin: summary.property.gstin,
        recognition_basis: summary.recognitionBasis,
        status: targetStatus,
        ota_tcs_credit: Number(otaTcsCredit) || 0,
        rcm_tax: Number(rcmTax) || 0,
        itc_reversal: Number(itcReversal) || 0,
        gstr2b_adjustment: Number(gstr2bAdj) || 0,
        arn_number: targetStatus === "filed" ? arnInput : periodMeta?.arn_number ?? null,
        notes: notesInput || null,
        snapshot:
          targetStatus === "filed"
            ? (summary as unknown as Record<string, unknown>)
            : periodMeta?.snapshot ?? null,
      });
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["finance-gst-summary", selectedPropertyId, periodMonth] });
      qc.invalidateQueries({ queryKey: ["finance-gst-period", selectedPropertyId, periodMonth] });
      qc.invalidateQueries({ queryKey: ["finance-gst-summary-all", periodMonth] });
      setFileDialogOpen(false);
      toast.success(`GST period ${periodMonth} updated (${saved.status.toUpperCase()})`);
    },
    onError: (e: unknown) =>
      toast.error(e instanceof Error ? e.message : "Failed to update GST period"),
  });

  const sacSplit = useMemo(() => {
    if (!summary) return { roomTax: 0, foodTax: 0, otherTax: 0 };
    let roomTax = 0;
    let foodTax = 0;
    let otherTax = 0;
    for (const s of summary.sacSummary) {
      const tax = s.cgst + s.sgst + s.igst;
      if (s.sacCode === "996311") roomTax += tax;
      else if (s.sacCode === "996331") foodTax += tax;
      else otherTax += tax;
    }
    return { roomTax, foodTax, otherTax };
  }, [summary]);

  const handleExportGstr1Csv = () => {
    if (!summary) return;
    try {
      const rows = buildGstr1UnifiedRows(summary);
      downloadCSV(
        `GSTR1-${summary.property.propertyId}-${summary.periodMonth}.csv`,
        rows,
      );
      toast.success(`Exported GSTR-1 (${rows.length} rows)`);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "GSTR-1 export failed");
    }
  };

  const handleExportGstr1Excel = () => {
    if (!summary) return;
    try {
      const sheets = buildGstr1ExcelSheets(summary);
      downloadXlsxWorkbook(
        `GSTR1-CA-${summary.property.propertyId}-${summary.periodMonth}.xlsx`,
        sheets,
      );
      toast.success("Exported GSTR-1 Excel (CA Format: Tables 4A, 7, 9B, 12)");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Excel export failed");
    }
  };

  const handleExportGstr3BCsv = () => {
    if (!summary) return;
    try {
      const rows = buildGstr3BSummaryRows(summary);
      downloadCSV(
        `GSTR3B-${summary.property.propertyId}-${summary.periodMonth}.csv`,
        rows,
      );
      toast.success("Exported GSTR-3B summary CSV");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "GSTR-3B export failed");
    }
  };

  const handleExportGstr3BPdf = () => {
    if (!summary) return;
    try {
      downloadGstr3BSummaryPdf(summary);
      toast.success("Downloaded GSTR-3B Summary PDF");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "PDF export failed");
    }
  };

  return (
    <>
      <Topbar
        title="GST & Tax Summary"
        subtitle="Monthly GSTR-1 & GSTR-3B filing workspace per property GSTIN"
      />
      <div className="px-3 sm:px-4 md:px-8 py-4 md:py-6 pb-28 md:pb-8 space-y-4 md:space-y-5 max-w-[1600px]">
        {/* Controls bar */}
        <div className="luxe-card rounded-xl p-3.5 sm:p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(220px,1fr)_auto_auto] gap-3 sm:items-end">
            <label className="block space-y-1 min-w-0">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                Property / GSTIN
              </span>
              <select
                aria-label="Property Filter"
                value={selectedPropertyId}
                disabled={!canSwitchProperty}
                onChange={(e) => setSelectedPropertyId(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm min-h-10"
              >
                {canSwitchProperty && (
                  <option value={ALL_PROPERTIES_ID}>All Properties (Compare GSTINs)</option>
                )}
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.gstin ? `(${p.gstin})` : "(No GSTIN)"}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                Filing Month
              </span>
              <input
                aria-label="Filing Month"
                type="month"
                value={periodMonth}
                onChange={(e) => setPeriodMonth(e.target.value)}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-3 py-2 text-sm min-h-10"
              />
            </label>

            {!isAllMode && summary && (
              <div className="flex flex-wrap items-center gap-2 sm:pb-1.5">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
                    STATUS_BADGE[status].cls,
                  )}
                >
                  {status === "filed" && <Lock className="h-3 w-3" />}
                  {status === "reviewed" && <CheckCircle2 className="h-3 w-3" />}
                  {STATUS_BADGE[status].label}
                </span>
                {periodMeta?.arn_number && (
                  <span className="text-xs text-muted-foreground">
                    ARN: <span className="font-mono text-foreground">{periodMeta.arn_number}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {!isAllMode && summary && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-2 border-t border-border/50">
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportGstr1Excel}
                className="col-span-2 sm:col-span-1 min-h-9 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <span className="sm:hidden">GSTR-1 Excel (CA Format)</span>
                <span className="hidden sm:inline">Export GSTR-1 Excel (CA Format)</span>
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportGstr1Csv} className="min-h-9">
                <Download className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <span className="sm:hidden">GSTR-1 CSV</span>
                <span className="hidden sm:inline">Export GSTR-1 CSV</span>
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportGstr3BCsv} className="min-h-9">
                <Download className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                <span className="sm:hidden">GSTR-3B CSV</span>
                <span className="hidden sm:inline">Export GSTR-3B CSV</span>
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportGstr3BPdf} className="min-h-9">
                <FileText className="h-3.5 w-3.5 mr-1.5 shrink-0" /> GSTR-3B PDF
              </Button>
              {canManage && status === "draft" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-9"
                  disabled={saveAdjustmentsMutation.isPending}
                  onClick={() => saveAdjustmentsMutation.mutate("reviewed")}
                >
                  <ShieldCheck className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Mark Reviewed
                </Button>
              )}
              {canManage && status !== "filed" && (
                <Button
                  size="sm"
                  className="col-span-2 sm:col-span-1 min-h-9 gold-gradient text-charcoal sm:ml-auto"
                  onClick={() => setFileDialogOpen(true)}
                >
                  <Lock className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Mark Filed
                </Button>
              )}
              {canManage && status === "filed" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="col-span-2 sm:col-span-1 min-h-9 sm:ml-auto"
                  disabled={saveAdjustmentsMutation.isPending}
                  onClick={() => saveAdjustmentsMutation.mutate("draft")}
                >
                  Reopen Draft
                </Button>
              )}
            </div>
          )}
        </div>

        {/* All-properties GSTIN comparison view */}
        {isAllMode ? (
          allQuery.isLoading ? (
            <div className="luxe-card rounded-xl p-12 flex justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-gold" />
            </div>
          ) : (
            <AllPropertiesGstView
              summaries={allQuery.data ?? []}
              onSelectProperty={(id) => setSelectedPropertyId(id)}
            />
          )
        ) : singleQuery.isLoading ? (
          <div className="luxe-card rounded-xl p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : !summary ? (
          <div className="luxe-card rounded-xl p-8 text-center text-sm text-muted-foreground">
            Select a property and month to view GST summary.
          </div>
        ) : (
          <>
            {/* Reconciliation Warnings */}
            {summary.warnings.length > 0 && (
              <div className="space-y-2">
                {summary.warnings.map((w, idx) => (
                  <div
                    key={`${w.code}-${idx}`}
                    className={cn(
                      "rounded-xl border px-4 py-3 text-xs flex items-start gap-2.5",
                      w.severity === "warning"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                        : "border-border bg-muted/30 text-muted-foreground",
                    )}
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                    <div>{w.message}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Security Deposit Exclusion Notice */}
            <div className="rounded-xl border border-gold/25 bg-gold-soft/20 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-muted-foreground">
                <Info className="h-4 w-4 text-gold shrink-0" />
                <span>
                  Refundable Security Deposits are liability items and are{" "}
                  <strong className="text-foreground">explicitly excluded from GST turnover</strong>.
                </span>
              </div>
              <div className="flex items-center gap-4 tabular-nums">
                <span>
                  Held: <strong className="text-foreground">{inr(summary.nonGstSecurityDepositsHeld)}</strong>
                </span>
                <span>
                  Refunded:{" "}
                  <strong className="text-foreground">{inr(summary.nonGstSecurityDepositsRefunded)}</strong>
                </span>
              </div>
            </div>

            {/* Top GSTR-3B Metrics */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
              <MetricCard
                label="Total Turnover (Ex-GST)"
                value={summary.gstr3b.totalTurnover}
                sublabel={`${summary.finalizedBookingCount} stay(s) · ${summary.paidDirectFoodCount} walk-in F&B`}
              />
              <MetricCard
                label="Output Tax (5% GST)"
                value={summary.gstr3b.outputTotalTax}
                tone="gold"
                sublabel={`996311: ${inr(sacSplit.roomTax)} · 996331: ${inr(sacSplit.foodTax)}`}
              />
              <MetricCard
                label="Eligible Input ITC"
                value={summary.gstr3b.eligibleItcTotal}
                tone="success"
                sublabel={`Blocked u/s 17: ${inr(summary.gstr3b.blockedItcTotal)}`}
              />
              <MetricCard
                label="OTA TCS Credit (1%)"
                value={summary.gstr3b.otaTcsCredit}
                sublabel="Deducted by MakeMyTrip / Booking / etc."
              />
              <div className="col-span-2 md:col-span-2 lg:col-span-1">
                <MetricCard
                  label="Net Cash Tax Payable"
                  value={summary.gstr3b.netCashTaxPayable}
                  tone={summary.gstr3b.netCashTaxPayable > 0 ? "warning" : "success"}
                  sublabel={`CGST ${inr(summary.gstr3b.netCgstPayable)} · SGST ${inr(summary.gstr3b.netSgstPayable)}`}
                />
              </div>
            </div>

            {/* Cash Section 40A(3) Compliance Alert */}
            {summary.cashOver10kExpenses.length > 0 && (
              <section className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 space-y-2.5">
                <div className="flex items-start gap-2.5 text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                  <div className="text-xs">
                    <div className="font-semibold text-amber-100">
                      Cash Section 40A(3) Compliance Warning ({summary.cashOver10kExpenses.length}{" "}
                      voucher(s) &gt; ₹10,000)
                    </div>
                    <p className="text-amber-200/80 mt-0.5">
                      Cash payments exceeding ₹10,000 in a day are 100% disallowed as business
                      deductions under Income Tax Act Sec 40A(3). Review with your CA.
                    </p>
                  </div>
                </div>
                <div className="md:hidden space-y-2">
                  {summary.cashOver10kExpenses.map((exp) => (
                    <div
                      key={exp.id}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 p-3 text-xs text-amber-100 space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium truncate">{exp.vendor_name || "—"}</div>
                        <div className="font-semibold text-amber-300 tabular-nums shrink-0">
                          {inr(exp.total_amount)}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-amber-200/80">
                        <span>{exp.expense_date}</span>
                        <span>· {exp.itr_head}</span>
                        {exp.invoice_number && <span className="font-mono">· {exp.invoice_number}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-amber-500/30 text-amber-200/80 text-left">
                        <th className="py-1.5 pr-3">Date</th>
                        <th className="py-1.5 pr-3">Vendor</th>
                        <th className="py-1.5 pr-3">ITR Head</th>
                        <th className="py-1.5 pr-3">Invoice #</th>
                        <th className="py-1.5 pl-2 text-right">Cash Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-500/20 tabular-nums">
                      {summary.cashOver10kExpenses.map((exp) => (
                        <tr key={exp.id} className="bg-amber-500/10 text-amber-100">
                          <td className="py-1.5 pr-3 whitespace-nowrap">{exp.expense_date}</td>
                          <td className="py-1.5 pr-3 font-medium">{exp.vendor_name || "—"}</td>
                          <td className="py-1.5 pr-3">{exp.itr_head}</td>
                          <td className="py-1.5 pr-3 font-mono">{exp.invoice_number || "—"}</td>
                          <td className="py-1.5 pl-2 text-right font-semibold text-amber-300">
                            {inr(exp.total_amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* GSTR-3B Tax Summary + Monthly Adjustments */}
            <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
              <section className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-display text-lg">GSTR-3B Tax Summary</h3>
                    <p className="text-xs text-muted-foreground">
                      {summary.property.legalName || summary.property.propertyName} · Place of Supply{" "}
                      {summary.property.stateCode || "37"} · {summary.finalizedBookingCount} finalized invoice(s)
                    </p>
                  </div>
                </div>

                {/* Mobile card view */}
                <div className="md:hidden space-y-2 tabular-nums">
                  {buildGstr3BSummaryRows(summary)
                    .filter((r) => r.Table !== "Non-GST")
                    .map((row) => (
                      <div
                        key={row.Table + row.Particulars}
                        className={cn(
                          "rounded-lg border border-border/60 p-3 text-xs space-y-1.5",
                          row.Table === "Payable" && "border-gold/50 bg-gold-soft/20 text-gold",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[10px] font-mono text-muted-foreground mr-1.5">
                              {row.Table}
                            </span>
                            <span className="font-medium">{row.Particulars}</span>
                          </div>
                          <span className="font-semibold shrink-0">{inr(row.Total)}</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-[11px] text-muted-foreground pt-1 border-t border-border/40">
                          <div>CGST: <span className="text-foreground">{inr(row.CGST)}</span></div>
                          <div>SGST: <span className="text-foreground">{inr(row.SGST)}</span></div>
                          <div>IGST: <span className="text-foreground">{inr(row.IGST)}</span></div>
                        </div>
                      </div>
                    ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground text-left">
                        <th className="py-2 pr-3">Particulars</th>
                        <th className="py-2 px-2 text-right">Taxable</th>
                        <th className="py-2 px-2 text-right">CGST</th>
                        <th className="py-2 px-2 text-right">SGST</th>
                        <th className="py-2 px-2 text-right">IGST</th>
                        <th className="py-2 pl-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50 tabular-nums">
                      {buildGstr3BSummaryRows(summary)
                        .filter((r) => r.Table !== "Non-GST")
                        .map((row) => (
                          <tr
                            key={row.Table + row.Particulars}
                            className={cn(
                              row.Table === "Payable" && "bg-gold-soft/20 font-semibold text-gold",
                            )}
                          >
                            <td className="py-2 pr-3">
                              <span className="text-[10px] font-mono text-muted-foreground mr-2">
                                {row.Table}
                              </span>
                              {row.Particulars}
                            </td>
                            <td className="py-2 px-2 text-right">
                              {row["Taxable Value"] ? inr(row["Taxable Value"]) : "—"}
                            </td>
                            <td className="py-2 px-2 text-right">{inr(row.CGST)}</td>
                            <td className="py-2 px-2 text-right">{inr(row.SGST)}</td>
                            <td className="py-2 px-2 text-right">{inr(row.IGST)}</td>
                            <td className="py-2 pl-2 text-right font-medium">{inr(row.Total)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
                <div>
                  <h3 className="font-display text-lg">Monthly Adjustments</h3>
                  <p className="text-xs text-muted-foreground">
                    Enter portal credits or GSTR-2B differences for {periodMonth}.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-muted-foreground">OTA TCS Credit (₹)</span>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={status === "filed" || !canManage}
                      value={otaTcsCredit}
                      onChange={(e) => setOtaTcsCredit(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">Manual RCM Tax (₹)</span>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={status === "filed" || !canManage}
                      value={rcmTax}
                      onChange={(e) => setRcmTax(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">ITC Reversal (₹)</span>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={status === "filed" || !canManage}
                      value={itcReversal}
                      onChange={(e) => setItcReversal(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">GSTR-2B Adjustment (₹)</span>
                    <Input
                      type="number"
                      step="0.01"
                      disabled={status === "filed" || !canManage}
                      value={gstr2bAdj}
                      onChange={(e) => setGstr2bAdj(e.target.value)}
                    />
                  </label>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-muted-foreground">Auditor / Filing Notes</span>
                  <Input
                    disabled={status === "filed" || !canManage}
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    placeholder="e.g. GSTR-2B reconciled with vendor bills"
                  />
                </label>
                {canManage && status !== "filed" && (
                  <div className="flex justify-end pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={saveAdjustmentsMutation.isPending}
                      onClick={() => saveAdjustmentsMutation.mutate(undefined)}
                    >
                      {saveAdjustmentsMutation.isPending && (
                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                      )}
                      Save Adjustments
                    </Button>
                  </div>
                )}
              </section>
            </div>

            {/* GSTR-1 Schedule Tabs */}
            <section className="luxe-card rounded-xl p-3.5 sm:p-5">
              <Tabs defaultValue="b2b">
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 mb-4">
                  <div>
                    <h3 className="font-display text-lg">GSTR-1 Outward &amp; Inward Schedule</h3>
                    <p className="text-xs text-muted-foreground">
                      Table 4 (B2B), Table 7 (B2C), Table 9B (Credit Notes), Table 12 (HSN / SAC)
                    </p>
                  </div>
                  <TabsList className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto h-auto gap-1 p-1">
                    <TabsTrigger value="b2b" className="text-xs min-h-9">
                      Table 4 · B2B ({summary.b2bInvoices.length})
                    </TabsTrigger>
                    <TabsTrigger value="b2c" className="text-xs min-h-9">
                      Table 7 · B2C ({summary.b2cSummary.length})
                    </TabsTrigger>
                    <TabsTrigger value="cdnr" className="text-xs min-h-9">
                      9B · Credits ({summary.creditNotes.length})
                    </TabsTrigger>
                    <TabsTrigger value="sac" className="text-xs min-h-9">
                      12 · HSN/SAC ({summary.sacSummary.length})
                    </TabsTrigger>
                  </TabsList>
                </div>

                <TabsContent value="b2b">
                  <B2BTable summary={summary} />
                </TabsContent>
                <TabsContent value="b2c">
                  <B2CTable summary={summary} />
                </TabsContent>
                <TabsContent value="cdnr">
                  <CreditNotesTable summary={summary} />
                </TabsContent>
                <TabsContent value="sac">
                  <SacTable summary={summary} />
                </TabsContent>
              </Tabs>
            </section>
          </>
        )}
      </div>

      {/* Mark Filed Modal */}
      <Dialog open={fileDialogOpen} onOpenChange={setFileDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {periodMonth} as Filed</DialogTitle>
            <DialogDescription>
              Lock this month&apos;s GST return for{" "}
              <strong>{summary?.property.propertyName}</strong> and store an immutable filing
              snapshot.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-sm">
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">GST Portal ARN Number (Optional)</span>
              <Input
                value={arnInput}
                onChange={(e) => setArnInput(e.target.value.toUpperCase())}
                placeholder="e.g. AA3711260123456"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">Notes</span>
              <Input
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder="Filed via CA / GST portal"
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFileDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              className="gold-gradient text-charcoal"
              disabled={saveAdjustmentsMutation.isPending}
              onClick={() => saveAdjustmentsMutation.mutate("filed")}
            >
              {saveAdjustmentsMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              )}
              Confirm & Lock Period
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function AllPropertiesGstView({
  summaries,
  onSelectProperty,
}: {
  summaries: GstPeriodSummary[];
  onSelectProperty: (propertyId: string) => void;
}) {
  const totals = summaries.reduce(
    (acc, s) => ({
      output: acc.output + s.gstr3b.outputTotalTax,
      itc: acc.itc + s.gstr3b.eligibleItcTotal,
      payable: acc.payable + s.gstr3b.netCashTaxPayable,
      invoices: acc.invoices + s.finalizedBookingCount,
    }),
    { output: 0, itc: 0, payable: 0, invoices: 0 },
  );

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gold/25 bg-gold-soft/20 px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
        <Info className="h-4 w-4 text-gold shrink-0" />
        <span>
          GST returns (GSTR-1 / GSTR-3B) are filed separately per property GSTIN. Select any property
          below to adjust credits, lock, or export its filing pack.
        </span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <MetricCard label="Combined Output GST" value={totals.output} tone="gold" />
        <MetricCard label="Combined Eligible ITC" value={totals.itc} tone="success" />
        <MetricCard label="Combined Net Payable" value={totals.payable} tone="warning" />
        <MetricCard label="Finalized Tax Invoices" value={totals.invoices} currency={false} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {summaries.map((s) => (
          <div key={s.property.propertyId} className="luxe-card rounded-xl p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-lg">{s.property.propertyName}</h3>
                <p className="text-xs text-muted-foreground font-mono">
                  GSTIN: {s.property.gstin || "Not Configured"} · PoS {s.property.stateCode || "37"}
                </p>
              </div>
              <span
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                  STATUS_BADGE[s.status].cls,
                )}
              >
                {STATUS_BADGE[s.status].label}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums border-t border-border/50 pt-3">
              <div>
                <div className="text-muted-foreground">Output GST</div>
                <div className="font-semibold">{inr(s.gstr3b.outputTotalTax)}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Eligible ITC</div>
                <div className="font-semibold text-emerald-400">
                  {inr(s.gstr3b.eligibleItcTotal)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Net Payable</div>
                <div className="font-semibold text-gold">{inr(s.gstr3b.netCashTaxPayable)}</div>
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                className="w-full sm:w-auto min-h-9"
                onClick={() => onSelectProperty(s.property.propertyId)}
              >
                Open GSTIN Filing Workspace
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function B2BTable({ summary }: { summary: GstPeriodSummary }) {
  if (summary.b2bInvoices.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        No B2B invoices (bookings with customer GSTIN) in this period.
      </p>
    );
  }
  return (
    <>
      <div className="md:hidden space-y-2 tabular-nums">
        {summary.b2bInvoices.map((inv) => (
          <div key={inv.bookingId} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium truncate">{inv.companyName}</div>
                <div className="text-[11px] font-mono text-muted-foreground">{inv.customerGstin}</div>
              </div>
              <div className="font-semibold text-gold shrink-0">{inr(inv.invoiceTotal)}</div>
            </div>
            <div className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
              <span>{inv.invoiceNumber}</span>
              <span>· {inv.invoiceDate}</span>
              <span>· PoS {inv.placeOfSupplyCode}</span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
              <div>Taxable: <span className="text-foreground">{inr(inv.taxableValue)}</span></div>
              <div>CGST: <span className="text-foreground">{inr(inv.cgst)}</span></div>
              <div>SGST: <span className="text-foreground">{inr(inv.sgst)}</span></div>
            </div>
          </div>
        ))}
      </div>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground text-left">
              <th className="py-2 pr-3">Invoice / Folio</th>
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Company / Guest</th>
              <th className="py-2 pr-3">Customer GSTIN</th>
              <th className="py-2 px-2">PoS</th>
              <th className="py-2 px-2 text-right">Taxable</th>
              <th className="py-2 px-2 text-right">CGST</th>
              <th className="py-2 px-2 text-right">SGST</th>
              <th className="py-2 pl-2 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50 tabular-nums">
            {summary.b2bInvoices.map((inv) => (
              <tr key={inv.bookingId}>
                <td className="py-2 pr-3 font-medium">
                  <div>{inv.invoiceNumber}</div>
                  <div className="text-[10px] text-muted-foreground">{inv.bookingReference}</div>
                </td>
                <td className="py-2 pr-3">{inv.invoiceDate}</td>
                <td className="py-2 pr-3">{inv.companyName}</td>
                <td className="py-2 pr-3 font-mono">{inv.customerGstin}</td>
                <td className="py-2 px-2">{inv.placeOfSupplyCode}</td>
                <td className="py-2 px-2 text-right">{inr(inv.taxableValue)}</td>
                <td className="py-2 px-2 text-right">{inr(inv.cgst)}</td>
                <td className="py-2 px-2 text-right">{inr(inv.sgst)}</td>
                <td className="py-2 pl-2 text-right font-medium">{inr(inv.invoiceTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function B2CTable({ summary }: { summary: GstPeriodSummary }) {
  if (summary.b2cSummary.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        No B2C finalized stays in this period.
      </p>
    );
  }
  return (
    <>
      <div className="md:hidden space-y-2 tabular-nums">
        {summary.b2cSummary.map((row) => (
          <div key={`${row.placeOfSupplyCode}-${row.taxRatePercent}`} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="font-medium">
                State {row.placeOfSupplyCode} · {row.taxRatePercent}% GST
              </div>
              <div className="font-semibold text-gold shrink-0">{inr(row.invoiceTotal)}</div>
            </div>
            <div className="text-[11px] text-muted-foreground">{row.bookingCount} stay(s) / order(s)</div>
            <div className="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
              <div>Taxable: <span className="text-foreground">{inr(row.taxableValue)}</span></div>
              <div>CGST: <span className="text-foreground">{inr(row.cgst)}</span></div>
              <div>SGST: <span className="text-foreground">{inr(row.sgst)}</span></div>
            </div>
          </div>
        ))}
      </div>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground text-left">
              <th className="py-2 pr-3">Place of Supply</th>
              <th className="py-2 pr-3 text-right">GST Rate</th>
              <th className="py-2 pr-3 text-right">Stays</th>
              <th className="py-2 px-2 text-right">Taxable</th>
              <th className="py-2 px-2 text-right">CGST</th>
              <th className="py-2 px-2 text-right">SGST</th>
              <th className="py-2 pl-2 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50 tabular-nums">
            {summary.b2cSummary.map((row) => (
              <tr key={`${row.placeOfSupplyCode}-${row.taxRatePercent}`}>
                <td className="py-2 pr-3">State {row.placeOfSupplyCode} (Intra-State)</td>
                <td className="py-2 pr-3 text-right">{row.taxRatePercent}%</td>
                <td className="py-2 pr-3 text-right">{row.bookingCount}</td>
                <td className="py-2 px-2 text-right">{inr(row.taxableValue)}</td>
                <td className="py-2 px-2 text-right">{inr(row.cgst)}</td>
                <td className="py-2 px-2 text-right">{inr(row.sgst)}</td>
                <td className="py-2 pl-2 text-right font-medium">{inr(row.invoiceTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CreditNotesTable({ summary }: { summary: GstPeriodSummary }) {
  if (summary.creditNotes.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        No cancellations or refunded credit notes in this period.
      </p>
    );
  }
  return (
    <>
      <div className="md:hidden space-y-2 tabular-nums">
        {summary.creditNotes.map((cn) => (
          <div key={cn.bookingId} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium truncate">{cn.guestName}</div>
                <div className="text-[11px] font-mono text-muted-foreground">
                  {cn.bookingReference} · {cn.noteDate}
                </div>
              </div>
              <div className="font-semibold text-gold shrink-0">{inr(cn.refundTotal)}</div>
            </div>
            {cn.reason && <div className="text-[11px] text-muted-foreground">{cn.reason}</div>}
            <div className="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
              <div>Taxable: <span className="text-foreground">{inr(cn.taxableValue)}</span></div>
              <div>CGST: <span className="text-foreground">{inr(cn.cgst)}</span></div>
              <div>SGST: <span className="text-foreground">{inr(cn.sgst)}</span></div>
            </div>
          </div>
        ))}
      </div>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground text-left">
              <th className="py-2 pr-3">Booking Ref</th>
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Guest</th>
              <th className="py-2 pr-3">Reason</th>
              <th className="py-2 px-2 text-right">Taxable</th>
              <th className="py-2 px-2 text-right">CGST</th>
              <th className="py-2 px-2 text-right">SGST</th>
              <th className="py-2 pl-2 text-right">Refund Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50 tabular-nums">
            {summary.creditNotes.map((cn) => (
              <tr key={cn.bookingId}>
                <td className="py-2 pr-3 font-medium">{cn.bookingReference}</td>
                <td className="py-2 pr-3">{cn.noteDate}</td>
                <td className="py-2 pr-3">{cn.guestName}</td>
                <td className="py-2 pr-3 text-muted-foreground">{cn.reason}</td>
                <td className="py-2 px-2 text-right">{inr(cn.taxableValue)}</td>
                <td className="py-2 px-2 text-right">{inr(cn.cgst)}</td>
                <td className="py-2 px-2 text-right">{inr(cn.sgst)}</td>
                <td className="py-2 pl-2 text-right font-medium">{inr(cn.refundTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function SacTable({ summary }: { summary: GstPeriodSummary }) {
  if (summary.sacSummary.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        No HSN / SAC summary lines in this period.
      </p>
    );
  }
  return (
    <>
      <div className="md:hidden space-y-2 tabular-nums">
        {summary.sacSummary.map((sac) => (
          <div key={`${sac.sacCode}-${sac.taxRatePercent}`} className="rounded-lg border border-border/60 p-3 text-xs space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono font-semibold text-foreground">{sac.sacCode}</div>
                <div className="text-[11px] text-muted-foreground">{sac.description} · {sac.taxRatePercent}% GST</div>
              </div>
              <div className="font-semibold text-gold shrink-0">{inr(sac.totalValue)}</div>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-1 border-t border-border/40 text-muted-foreground">
              <div>Taxable: <span className="text-foreground">{inr(sac.taxableValue)}</span></div>
              <div>CGST (2.5%): <span className="text-foreground">{inr(sac.cgst)}</span></div>
              <div>SGST (2.5%): <span className="text-foreground">{inr(sac.sgst)}</span></div>
              <div>IGST (5%): <span className="text-foreground">{inr(sac.igst)}</span></div>
            </div>
          </div>
        ))}
      </div>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground text-left">
              <th className="py-2 pr-3">SAC Code</th>
              <th className="py-2 pr-3">Description</th>
              <th className="py-2 px-2 text-right">Total Value</th>
              <th className="py-2 px-2 text-right">Taxable Value</th>
              <th className="py-2 px-2 text-right">GST Rate</th>
              <th className="py-2 px-2 text-right">CGST (2.5%)</th>
              <th className="py-2 px-2 text-right">SGST (2.5%)</th>
              <th className="py-2 pl-2 text-right">IGST (5%)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50 tabular-nums">
            {summary.sacSummary.map((sac) => (
              <tr key={`${sac.sacCode}-${sac.taxRatePercent}`}>
                <td className="py-2 pr-3 font-mono font-medium">{sac.sacCode}</td>
                <td className="py-2 pr-3">{sac.description}</td>
                <td className="py-2 px-2 text-right font-medium">{inr(sac.totalValue)}</td>
                <td className="py-2 px-2 text-right">{inr(sac.taxableValue)}</td>
                <td className="py-2 px-2 text-right">{sac.taxRatePercent}%</td>
                <td className="py-2 px-2 text-right">{inr(sac.cgst)}</td>
                <td className="py-2 px-2 text-right">{inr(sac.sgst)}</td>
                <td className="py-2 pl-2 text-right">{inr(sac.igst)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
