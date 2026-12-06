import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { usePermissions } from "@/hooks/use-permissions";
import { useActivePropertyId } from "@/context/property-context";
import { ReportDateRangePicker } from "@/components/report-date-range-picker";
import {
  fetchLaundryBatchesInRange, fetchLaundryQueueBefore, fetchInHouseReturnedInRange,
  computeLaundryDailySummary, computeLaundryVendorSummary, sumPreviousMissing,
  computeLaundryBatchDetails,
} from "@/lib/reporting/laundry-reporting";
import { formatDuration, type DateRange } from "@/lib/reporting/date-range";
import { toLocalYMD } from "@/lib/utils";
import { downloadCSV } from "@/lib/csv";
import { Loader2, Download, Shirt, PackageCheck, Home, AlertTriangle, Truck, ShieldAlert, XCircle, Boxes, FileText, ExternalLink } from "lucide-react";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/reporting/laundry")({
  component: () => (
    <PermissionGate permission="reporting.laundry.view">
      <LaundryReportingPage />
    </PermissionGate>
  ),
});

function LaundryReportingPage() {
  const today = toLocalYMD();
  const [range, setRange] = useState<DateRange>({ from: today, to: today, label: "Today" });
  const { has } = usePermissions();
  const activePropertyId = useActivePropertyId();
  const canExport = has("reporting.laundry.export");

  const { data: batches = [], isLoading: lb } = useQuery({
    queryKey: ["reporting-laundry-batches", range.from, range.to, activePropertyId],
    queryFn: () => fetchLaundryBatchesInRange(range.from, range.to),
  });
  const { data: prevMissingQueue = [] } = useQuery({
    queryKey: ["reporting-laundry-prev-missing", range.from, activePropertyId],
    queryFn: () => fetchLaundryQueueBefore(range.from, activePropertyId),
  });
  const { data: inHouseWashed = 0 } = useQuery({
    queryKey: ["reporting-laundry-in-house", range.from, range.to, activePropertyId],
    queryFn: () => fetchInHouseReturnedInRange(range.from, range.to, activePropertyId),
  });

  const summary = useMemo(() => computeLaundryDailySummary({
    batches, from: range.from, to: range.to,
    inHouseWashed,
    previousMissing: sumPreviousMissing(prevMissingQueue),
  }), [batches, prevMissingQueue, inHouseWashed, range]);

  const vendors = useMemo(() => computeLaundryVendorSummary(batches, range.from, range.to), [batches, range]);
  const batchRows = useMemo(() => computeLaundryBatchDetails(batches.filter((b) => {
    const inSent = b.sent_at && b.business_date >= range.from && b.business_date <= range.to;
    const inReturn = b.returned_at && b.returned_at.slice(0, 10) >= range.from && b.returned_at.slice(0, 10) <= range.to;
    // Include batches sent OR returned in range, plus still-outstanding sent batches
    return inSent || inReturn || b.state === "sent";
  })), [batches, range]);

  const exportSummary = () => {
    try {
      const rows = [{
        Range: `${range.from} to ${range.to}`,
        "Total Batches": summary.totalBatches,
        "Linen Sent": summary.linenSent,
        "Returned OK": summary.linenReturned,
        "In-house Washed": summary.inHouseWashed,
        "Previous Missing": summary.previousMissing,
        "Outstanding With Vendor": summary.outstandingWithVendor,
        Damaged: summary.damaged,
        Lost: summary.lost,
      }];
      downloadCSV(`laundry-summary-${range.from}_to_${range.to}.csv`, rows);
      toast.success("Exported summary report");
    } catch (e: any) { toast.error(e?.message ?? "Export failed"); }
  };

  const exportBatchDetails = () => {
    try {
      downloadCSV(`laundry-batch-details-${range.from}_to_${range.to}.csv`,
        batchRows.map((b) => ({
          "Batch Number": b.batch_number,
          Vendor: b.vendor_name,
          "Pickup Date": b.pickup_date ?? "",
          "Return Date": b.return_date ?? "",
          "Vendor Slip #": b.vendor_slip_number ?? "",
          Sent: b.sent,
          "Returned OK": b.returned_ok,
          "In-house Washed": b.in_house_washed,
          "Previous Missing": b.previous_missing,
          Damaged: b.damaged,
          Lost: b.lost,
          Outstanding: b.outstanding,
          Status: b.status,
        })));
      toast.success("Exported batch details");
    } catch (e: any) { toast.error(e?.message ?? "Export failed"); }
  };

  const exportVendors = () => {
    try {
      downloadCSV(`laundry-vendors-${range.from}_to_${range.to}.csv`,
        vendors.map((v) => ({
          Vendor: v.vendorName,
          "Total Batches": v.totalBatches,
          "Total Sent": v.linenSent,
          "Total Returned": v.linenReturned,
          Outstanding: v.outstanding,
          Damaged: v.damaged,
          Lost: v.lost,
          "Avg Turnaround": formatDuration(v.avgTurnaroundSecs),
        })));
      toast.success("Exported vendor summary");
    } catch (e: any) { toast.error(e?.message ?? "Export failed"); }
  };

  /**
   * Monthly Vendor Statement — foundation for the future Monthly Billing
   * module. Groups completed (returned) batches per vendor with the
   * shortage/damage/loss breakdown that a vendor invoice will reconcile
   * against. Emitted as one row per (vendor × batch) so an accountant can
   * total by vendor in Excel. When Monthly Billing lands, it can consume
   * the same reducer and add pricing on top — no duplicate reporting logic.
   */
  const exportMonthlyVendorStatement = () => {
    try {
      const rows: Record<string, any>[] = [];
      for (const v of vendors) {
        const vBatches = batchRows.filter((b) => b.vendor_id === v.vendorId);
        for (const b of vBatches) {
          rows.push({
            Vendor: v.vendorName,
            "Batch Number": b.batch_number,
            "Pickup Date": b.pickup_date ?? "",
            "Return Date": b.return_date ?? "",
            "Vendor Slip #": b.vendor_slip_number ?? "",
            Status: b.status,
            "Pieces Sent": b.sent,
            "Pieces Returned OK": b.returned_ok,
            Damaged: b.damaged,
            Lost: b.lost,
            Outstanding: b.outstanding,
            "Billable Pieces (OK+Dmg)": b.returned_ok + b.damaged,
          });
        }
        rows.push({
          Vendor: v.vendorName,
          "Batch Number": "— SUBTOTAL —",
          "Pieces Sent": v.linenSent,
          "Pieces Returned OK": v.linenReturned,
          Damaged: v.damaged,
          Lost: v.lost,
          Outstanding: v.outstanding,
          "Billable Pieces (OK+Dmg)": v.linenReturned + v.damaged,
        });
      }
      downloadCSV(`laundry-vendor-statement-${range.from}_to_${range.to}.csv`, rows);
      toast.success("Exported vendor statement");
    } catch (e: any) { toast.error(e?.message ?? "Export failed"); }
  };

  return (
    <>
      <Topbar title="Laundry Reporting" subtitle="Linen movement, vendor turnaround, and losses" />
      <div className="px-4 md:px-8 py-6 md:py-8 space-y-5 max-w-[1600px]">
        <ReportDateRangePicker value={range} onChange={(r) => setRange(r)} />

        {/* Daily Summary */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Daily Summary</h2>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">{summary.totalBatches} batch{summary.totalBatches === 1 ? "" : "es"} sent in range</span>
              {canExport && (
                <button onClick={exportSummary} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] hover:bg-muted/40">
                  <Download className="h-3 w-3" /> Summary
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
            <KpiCard label="Linen Sent" value={summary.linenSent} icon={Shirt} tone="gold" />
            <KpiCard label="Returned OK" value={summary.linenReturned} icon={PackageCheck} tone="success" />
            <KpiCard label="In-house Washed" value={summary.inHouseWashed} icon={Home} tone="gold" />
            <KpiCard label="Previous Missing" value={summary.previousMissing} icon={AlertTriangle} tone={summary.previousMissing > 0 ? "warning" : "muted"} />
            <KpiCard label="Outstanding" value={summary.outstandingWithVendor} icon={Truck} tone={summary.outstandingWithVendor > 0 ? "warning" : "muted"} />
            <KpiCard label="Damaged" value={summary.damaged} icon={ShieldAlert} tone={summary.damaged > 0 ? "warning" : "muted"} />
            <KpiCard label="Lost" value={summary.lost} icon={XCircle} tone={summary.lost > 0 ? "destructive" : "muted"} />
          </div>
        </section>

        {/* Batch Details */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Batch Details</h2>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">{batchRows.length} batch{batchRows.length === 1 ? "" : "es"}</span>
              {canExport && batchRows.length > 0 && (
                <>
                  <button onClick={exportBatchDetails} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] hover:bg-muted/40">
                    <Download className="h-3 w-3" /> Batch Details
                  </button>
                  <button onClick={exportMonthlyVendorStatement} className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-2.5 py-1 text-[11px] font-medium text-charcoal">
                    <FileText className="h-3 w-3" /> Vendor Statement
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="luxe-card rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-secondary/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="text-left px-3 py-2.5">Batch #</th>
                    <th className="text-left px-3 py-2.5">Vendor</th>
                    <th className="text-left px-3 py-2.5">Pickup</th>
                    <th className="text-left px-3 py-2.5">Return</th>
                    <th className="text-left px-3 py-2.5">Slip #</th>
                    <th className="text-right px-3 py-2.5">Sent</th>
                    <th className="text-right px-3 py-2.5">Returned</th>
                    <th className="text-right px-3 py-2.5">In-house</th>
                    <th className="text-right px-3 py-2.5">Damaged</th>
                    <th className="text-right px-3 py-2.5">Lost</th>
                    <th className="text-right px-3 py-2.5">Outstanding</th>
                    <th className="text-left px-3 py-2.5">Status</th>
                    <th className="px-2 py-2.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {lb && (
                    <tr><td colSpan={13} className="p-12 text-center"><Loader2 className="h-5 w-5 animate-spin text-gold mx-auto" /></td></tr>
                  )}
                  {!lb && batchRows.length === 0 && (
                    <tr><td colSpan={13} className="p-12 text-center text-muted-foreground">No batches in this range.</td></tr>
                  )}
                  {batchRows.map((b) => (
                    <tr key={b.batch_id} className="border-t border-border/60 hover:bg-secondary/30">
                      <td className="px-3 py-2 font-mono text-xs">{b.batch_number}</td>
                      <td className="px-3 py-2">{b.vendor_name}</td>
                      <td className="px-3 py-2 tabular-nums text-xs">{b.pickup_date ?? "—"}</td>
                      <td className="px-3 py-2 tabular-nums text-xs">{b.return_date ?? "—"}</td>
                      <td className="px-3 py-2 text-xs">{b.vendor_slip_number ?? "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{b.sent}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{b.returned_ok}</td>
                      <td
                        className="px-3 py-2 text-right tabular-nums text-muted-foreground"
                        title="In-house wash is not batch-scoped; see Daily Summary → In-house Washed for the range total."
                      >—</td>
                      <td className="px-3 py-2 text-right tabular-nums">{b.damaged > 0 ? <span className="text-warning">{b.damaged}</span> : 0}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{b.lost > 0 ? <span className="text-destructive">{b.lost}</span> : 0}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{b.outstanding > 0 ? <span className="text-warning">{b.outstanding}</span> : 0}</td>
                      <td className="px-3 py-2">
                        <span className={
                          "inline-block px-2 py-0.5 rounded-full text-[10px] uppercase tracking-wider " +
                          (b.status === "returned" ? "bg-emerald-500/15 text-emerald-400" : "bg-amber-500/15 text-amber-400")
                        }>{b.status}</span>
                      </td>
                      <td className="px-2 py-2">
                        <Link
                          to="/laundry"
                          search={{ batch: b.batch_id } as any}
                          className="inline-flex items-center gap-1 text-gold text-xs hover:underline"
                        >Open <ExternalLink className="h-3 w-3" /></Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>


        {/* Vendor Summary */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Vendor Summary</h2>
            {canExport && vendors.length > 0 && (
              <button onClick={exportVendors} className="inline-flex items-center gap-2 rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal">
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            )}
          </div>
          <div className="luxe-card rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-secondary/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="text-left px-4 py-2.5">Vendor</th>
                    <th className="text-right px-4 py-2.5">Batches</th>
                    <th className="text-right px-4 py-2.5">Sent</th>
                    <th className="text-right px-4 py-2.5">Returned</th>
                    <th className="text-right px-4 py-2.5">Outstanding</th>
                    <th className="text-right px-4 py-2.5">Damaged</th>
                    <th className="text-right px-4 py-2.5">Lost</th>
                    <th className="text-right px-4 py-2.5">Avg Turnaround</th>
                  </tr>
                </thead>
                <tbody>
                  {lb && (
                    <tr><td colSpan={8} className="p-12 text-center"><Loader2 className="h-5 w-5 animate-spin text-gold mx-auto" /></td></tr>
                  )}
                  {!lb && vendors.length === 0 && (
                    <tr><td colSpan={8} className="p-12 text-center text-muted-foreground">No vendor batches in this range.</td></tr>
                  )}
                  {vendors.map((v) => (
                    <tr key={v.vendorId} className="border-t border-border/60 hover:bg-secondary/30">
                      <td className="px-4 py-2.5">
                        <Link to="/operations/vendors" className="hover:underline">{v.vendorName}</Link>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.totalBatches}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.linenSent}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.linenReturned}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.outstanding > 0 ? <span className="text-warning">{v.outstanding}</span> : v.outstanding}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.damaged}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{v.lost}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-xs">{formatDuration(v.avgTurnaroundSecs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

      </div>
    </>
  );
}

// (Developer footer text removed for production per UAT sprint.)

function KpiCard({ label, value, icon: Icon, tone = "gold" }: { label: string; value: number | string; icon: any; tone?: "gold" | "success" | "warning" | "muted" | "destructive" }) {
  const toneClass =
    tone === "success" ? "text-emerald-400"
    : tone === "warning" ? "text-warning"
    : tone === "destructive" ? "text-destructive"
    : tone === "muted" ? "text-muted-foreground"
    : "text-gold";
  return (
    <div className="luxe-card rounded-xl p-3">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Icon className={`h-3.5 w-3.5 ${toneClass}`} /> {label}
      </div>
      <div className={`mt-1 text-xl font-display tabular-nums ${toneClass}`}>{value}</div>
    </div>
  );
}
