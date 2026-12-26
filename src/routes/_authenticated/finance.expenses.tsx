import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Download,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { MetricCard } from "@/components/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveConcretePropertyId, useProperty } from "@/context/property-context";
import { usePermissions } from "@/hooks/use-permissions";
import { useUserRole } from "@/hooks/use-role";
import { downloadCSV } from "@/lib/csv";
import { listVendors } from "@/lib/vendors-api";
import { cn, toLocalYMD } from "@/lib/utils";
import {
  ITR_EXPENSE_HEADS,
  buildExpensesExportRows,
  computeExpenseTaxBreakdown,
  createFinanceExpense,
  deactivateFinanceExpense,
  extractStateCodeFromGstin,
  isCashSection40A3Risk,
  isValidGstin,
  listFinanceExpenses,
  listUnlinkedCashExpensesForSync,
  resolveSupplyType,
  signedFinanceAttachmentUrl,
  splitInclusiveExpenseTotal,
  updateFinanceExpense,
  uploadFinanceAttachment,
  type ExpensePaymentMode,
  type FinanceExpenseRow,
  type SupplyType,
} from "@/lib/finance";

export const Route = createFileRoute("/_authenticated/finance/expenses")({
  component: FinanceExpensesPage,
});

const GST_SLABS = [0, 5, 12, 18, 28] as const;
const PAYMENT_MODES: ExpensePaymentMode[] = [
  "Bank Transfer",
  "UPI",
  "Cash",
  "Card",
  "OTA Deduction",
  "Other",
];

const inr = (n: number) =>
  "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function monthBounds(): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const last = new Date(y, now.getMonth() + 1, 0).getDate();
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(last).padStart(2, "0")}` };
}

function FinanceExpensesPage() {
  const qc = useQueryClient();
  const { properties, activePropertyId, activeProperty } = useProperty();
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("");
  const concretePropertyId = activePropertyId === "all" ? selectedPropertyId : activePropertyId;
  const resolveStateCodeFor = (pid?: string | null) => {
    const prop = properties.find((p) => p.id === pid) ?? activeProperty;
    return prop?.state_code || extractStateCodeFromGstin(prop?.gstin) || "";
  };
  const hotelStateCode = resolveStateCodeFor(concretePropertyId);

  const { has } = usePermissions();
  const { isAdmin, isOwner } = useUserRole();
  const canManage = isAdmin || isOwner || has("finance.manage");

  const defaults = useMemo(() => monthBounds(), []);
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<string>("All");
  const [headFilter, setHeadFilter] = useState<string>("All");

  const [addOpen, setAddOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<FinanceExpenseRow | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);

  const expensesQuery = useQuery({
    queryKey: ["finance-expenses", activePropertyId, from, to],
    queryFn: () => listFinanceExpenses({ propertyId: activePropertyId, from, to }),
  });

  const expenses = useMemo(() => expensesQuery.data ?? [], [expensesQuery.data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((e) => {
      if (modeFilter !== "All" && e.payment_mode !== modeFilter) return false;
      if (headFilter !== "All" && e.itr_head !== headFilter) return false;
      if (q) {
        const hay = [
          e.vendor_name,
          e.vendor_gstin,
          e.itr_head,
          e.category_name,
          e.description,
          e.invoice_number,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, modeFilter, headFilter, search]);

  const metrics = useMemo(() => {
    let total = 0;
    let base = 0;
    let eligibleItc = 0;
    let cashRiskCount = 0;
    for (const e of filtered) {
      total += Number(e.total_amount || 0);
      base += Number(e.base_amount || 0);
      if (e.itc_eligible) {
        eligibleItc +=
          Number(e.cgst_amount || 0) + Number(e.sgst_amount || 0) + Number(e.igst_amount || 0);
      }
      if (isCashSection40A3Risk(e.payment_mode, e.total_amount)) cashRiskCount += 1;
    }
    return { total, base, eligibleItc, cashRiskCount };
  }, [filtered]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deactivateFinanceExpense(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["finance-expenses"] });
      qc.invalidateQueries({ queryKey: ["finance-gst-summary"] });
      toast.success("Expense removed");
    },
    onError: (e: unknown) =>
      toast.error(e instanceof Error ? e.message : "Failed to remove expense"),
  });

  const openAttachment = async (path: string | null) => {
    const url = await signedFinanceAttachmentUrl(path);
    if (url) window.open(url, "_blank", "noopener");
    else toast.error("Could not open attachment");
  };

  const handleExportCsv = () => {
    try {
      downloadCSV(`expenses-${from}_to_${to}.csv`, buildExpensesExportRows(filtered));
      toast.success(`Exported ${filtered.length} expense(s)`);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  return (
    <>
      <Topbar
        title="Expense Ledger & Cashbook Sync"
        subtitle="Record purchase bills, claim ITC, and import Cash Book expenses without double-counting"
      />
      <div className="px-3 sm:px-4 md:px-8 py-4 md:py-6 pb-28 md:pb-8 space-y-4 md:space-y-5 max-w-[1600px]">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          <MetricCard label="Total Expenses" value={metrics.total} tone="gold" />
          <MetricCard label="Taxable Base" value={metrics.base} />
          <MetricCard label="Eligible ITC" value={metrics.eligibleItc} tone="success" />
          <MetricCard
            label="Sec 40A(3) Cash Risks (>₹10k)"
            value={metrics.cashRiskCount}
            currency={false}
            tone={metrics.cashRiskCount > 0 ? "warning" : "default"}
          />
        </div>

        {/* Filters & Actions */}
        <div className="luxe-card rounded-xl p-3.5 sm:p-4 space-y-3">
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-end gap-2.5">
            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                From
              </span>
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-2.5 py-2 text-sm min-h-10"
              />
            </label>
            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                To
              </span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-2.5 py-2 text-sm min-h-10"
              />
            </label>
            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                Mode
              </span>
              <select
                value={modeFilter}
                onChange={(e) => setModeFilter(e.target.value)}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-2.5 py-2 text-sm min-h-10"
              >
                <option value="All">All Modes</option>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">
                ITR Head
              </span>
              <select
                value={headFilter}
                onChange={(e) => setHeadFilter(e.target.value)}
                className="w-full sm:w-auto bg-input/60 border border-border rounded-md px-2.5 py-2 text-sm min-h-10"
              >
                <option value="All">All ITR Heads</option>
                {ITR_EXPENSE_HEADS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
            <div className="relative col-span-2 sm:flex-1 sm:min-w-[200px] sm:max-w-xs">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vendor, GSTIN, invoice…"
                className="pl-8 w-full min-h-10"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-2 border-t border-border/50">
            <Button variant="outline" size="sm" onClick={handleExportCsv} className="min-h-9">
              <Download className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Export CSV
            </Button>
            {canManage && (
              <>
                <Button variant="outline" size="sm" onClick={() => setSyncOpen(true)} className="min-h-9">
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  <span className="sm:hidden">Cashbook Sync</span>
                  <span className="hidden sm:inline">Import from Cashbook</span>
                </Button>
                <Button
                  size="sm"
                  className="col-span-2 sm:col-span-1 min-h-9 gold-gradient text-charcoal sm:ml-auto"
                  onClick={() => setAddOpen(true)}
                >
                  <Plus className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Add Expense
                </Button>
              </>
            )}
          </div>
        </div>

        {metrics.cashRiskCount > 0 && (
          <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-xs flex items-start gap-2.5 text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong className="text-amber-100">
                Cash Section 40A(3) Compliance Alert:
              </strong>{" "}
              {metrics.cashRiskCount} cash expense voucher(s) exceed ₹10,000 (highlighted in amber
              below) and risk 100% disallowance under Income Tax Act Section 40A(3).
            </div>
          </div>
        )}

        {/* Expenses Table / Mobile Cards */}
        <section className="luxe-card rounded-xl p-3 sm:p-4">
          {expensesQuery.isLoading ? (
            <div className="py-12 flex justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-gold" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No finance expenses recorded in this date range.
            </div>
          ) : (
            <>
              {/* Phone / Compact Tablet Stacked Card List */}
              <div className="md:hidden space-y-2.5">
                {filtered.map((exp: FinanceExpenseRow) => {
                  const cashRisk = isCashSection40A3Risk(exp.payment_mode, exp.total_amount);
                  const taxTotal =
                    Number(exp.cgst_amount || 0) +
                    Number(exp.sgst_amount || 0) +
                    Number(exp.igst_amount || 0);
                  return (
                    <div
                      key={exp.id}
                      className={cn(
                        "rounded-xl border border-border/70 bg-background/40 p-3 text-xs space-y-2",
                        cashRisk && "border-amber-500/50 bg-amber-500/15 border-l-4 border-l-amber-500",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-sm truncate">
                            {exp.vendor_name || exp.category_name || "Expense"}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {exp.expense_date} · {exp.payment_mode}
                          </div>
                          {exp.vendor_gstin && (
                            <div className="text-[10px] font-mono text-muted-foreground">
                              {exp.vendor_gstin}
                            </div>
                          )}
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <div className="font-semibold text-sm text-gold">
                            {inr(exp.total_amount)}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            Base {inr(exp.base_amount)}
                            {taxTotal > 0 ? ` · GST ${inr(taxTotal)}` : ""}
                          </div>
                        </div>
                      </div>

                      <div className="text-[11px] text-muted-foreground space-y-0.5">
                        <div>
                          <span className="text-foreground">{exp.itr_head}</span> · {exp.category_name}
                        </div>
                        {(exp.description || exp.invoice_number) && (
                          <div className="truncate">
                            {exp.description || ""}
                            {exp.description && exp.invoice_number ? " · " : ""}
                            {exp.invoice_number ? <span className="font-mono">Inv: {exp.invoice_number}</span> : ""}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/50">
                        <div className="flex flex-wrap gap-1">
                          {exp.itc_eligible && (
                            <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                              ITC
                            </span>
                          )}
                          {exp.is_rcm && (
                            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400">
                              RCM
                            </span>
                          )}
                          {exp.is_capex && (
                            <span className="rounded border border-gold/40 bg-gold-soft/30 px-1.5 py-0.5 text-[10px] text-gold">
                              Capex
                            </span>
                          )}
                          {exp.source_cash_tx_id && (
                            <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              Cashbook
                            </span>
                          )}
                          {cashRisk && (
                            <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                              40A(3)
                            </span>
                          )}
                        </div>
                        <div className="inline-flex items-center gap-1">
                          {exp.attachment_path && (
                            <button
                              type="button"
                              onClick={() => void openAttachment(exp.attachment_path)}
                              className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-border hover:bg-muted text-gold"
                              title="View Attachment"
                              aria-label="View attachment"
                            >
                              <Paperclip className="h-4 w-4" />
                            </button>
                          )}
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingExpense(exp)}
                                className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-border hover:bg-muted text-muted-foreground hover:text-gold"
                                title="Edit Expense"
                                aria-label={`Edit expense ${exp.vendor_name || exp.category_name}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteMutation.mutate(exp.id)}
                                className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-border hover:bg-muted text-muted-foreground hover:text-destructive"
                                title="Remove Expense"
                                aria-label="Remove expense"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop / Tablet Landscape Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground text-left">
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Vendor</th>
                    <th className="py-2 pr-3">ITR Head</th>
                    <th className="py-2 pr-3">Description / Inv #</th>
                    <th className="py-2 pr-3">Mode</th>
                    <th className="py-2 px-2 text-right">Base</th>
                    <th className="py-2 px-2 text-right">CGST</th>
                    <th className="py-2 px-2 text-right">SGST</th>
                    <th className="py-2 px-2 text-right">IGST</th>
                    <th className="py-2 px-2 text-right">Total</th>
                    <th className="py-2 px-2">Flags</th>
                    <th className="py-2 pl-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50 tabular-nums">
                  {filtered.map((exp: FinanceExpenseRow) => {
                    const cashRisk = isCashSection40A3Risk(exp.payment_mode, exp.total_amount);
                    return (
                      <tr
                        key={exp.id}
                        className={cn(
                          "hover:bg-muted/20",
                          cashRisk &&
                            "bg-amber-500/15 hover:bg-amber-500/20 border-l-2 border-l-amber-500",
                        )}
                      >
                        <td className="py-2.5 pr-3 whitespace-nowrap">{exp.expense_date}</td>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium">{exp.vendor_name || "—"}</div>
                          {exp.vendor_gstin && (
                            <div className="text-[10px] font-mono text-muted-foreground">
                              {exp.vendor_gstin}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div>{exp.itr_head}</div>
                          <div className="text-[10px] text-muted-foreground">
                            {exp.category_name}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 max-w-[220px]">
                          <div className="truncate">{exp.description || "—"}</div>
                          {exp.invoice_number && (
                            <div className="text-[10px] font-mono text-muted-foreground">
                              Inv: {exp.invoice_number}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{exp.payment_mode}</td>
                        <td className="py-2.5 px-2 text-right">{inr(exp.base_amount)}</td>
                        <td className="py-2.5 px-2 text-right">{inr(exp.cgst_amount)}</td>
                        <td className="py-2.5 px-2 text-right">{inr(exp.sgst_amount)}</td>
                        <td className="py-2.5 px-2 text-right">{inr(exp.igst_amount)}</td>
                        <td className="py-2.5 px-2 text-right font-semibold">
                          {inr(exp.total_amount)}
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="flex flex-wrap gap-1">
                            {exp.itc_eligible && (
                              <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                                ITC
                              </span>
                            )}
                            {exp.is_rcm && (
                              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400">
                                RCM
                              </span>
                            )}
                            {exp.is_capex && (
                              <span className="rounded border border-gold/40 bg-gold-soft/30 px-1.5 py-0.5 text-[10px] text-gold">
                                Capex
                              </span>
                            )}
                            {exp.source_cash_tx_id && (
                              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                Cashbook
                              </span>
                            )}
                            {cashRisk && (
                              <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                40A(3)
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {exp.attachment_path && (
                              <button
                                type="button"
                                onClick={() => void openAttachment(exp.attachment_path)}
                                className="p-1 rounded hover:bg-muted text-gold"
                                title="View Attachment"
                              >
                                <Paperclip className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {canManage && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setEditingExpense(exp)}
                                  className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-gold"
                                  title="Edit Expense"
                                  aria-label={`Edit expense ${exp.vendor_name || exp.category_name}`}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteMutation.mutate(exp.id)}
                                  className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-destructive"
                                  title="Remove Expense"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </section>
      </div>

      {addOpen && concretePropertyId && (
        <ExpenseFormDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          propertyId={concretePropertyId}
          propertyName={
            properties.find((p) => p.id === concretePropertyId)?.name ?? concretePropertyId
          }
          hotelStateCode={hotelStateCode}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["finance-expenses"] });
            qc.invalidateQueries({ queryKey: ["finance-gst-summary"] });
          }}
        />
      )}

      {editingExpense && (
        <EditExpenseDialog
          open={Boolean(editingExpense)}
          onOpenChange={(v) => {
            if (!v) setEditingExpense(null);
          }}
          expense={editingExpense}
          propertyId={editingExpense.property_id}
          propertyName={
            properties.find((p) => p.id === editingExpense.property_id)?.name ??
            editingExpense.property_id
          }
          hotelStateCode={resolveStateCodeFor(editingExpense.property_id)}
          onUpdated={() => {
            qc.invalidateQueries({ queryKey: ["finance-expenses"] });
            qc.invalidateQueries({ queryKey: ["finance-gst-summary"] });
            qc.invalidateQueries({ queryKey: ["finance-itr-report"] });
          }}
        />
      )}

      {syncOpen && concretePropertyId && (
        <ImportCashbookDialog
          open={syncOpen}
          onOpenChange={setSyncOpen}
          propertyId={concretePropertyId}
          from={from}
          to={to}
          onImported={() => {
            qc.invalidateQueries({ queryKey: ["finance-expenses"] });
            qc.invalidateQueries({ queryKey: ["finance-itr-report"] });
          }}
        />
      )}
    </>
  );
}

export function EditExpenseDialog({
  open,
  onOpenChange,
  expense,
  propertyId,
  propertyName,
  hotelStateCode,
  onUpdated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  expense: FinanceExpenseRow;
  propertyId: string;
  propertyName: string;
  hotelStateCode: string;
  onUpdated: () => void;
}) {
  return (
    <ExpenseFormDialog
      open={open}
      onOpenChange={onOpenChange}
      expense={expense}
      propertyId={propertyId}
      propertyName={propertyName}
      hotelStateCode={hotelStateCode}
      onSaved={onUpdated}
    />
  );
}

function ExpenseFormDialog({
  open,
  onOpenChange,
  expense,
  propertyId,
  propertyName,
  hotelStateCode,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  expense?: FinanceExpenseRow;
  propertyId: string;
  propertyName: string;
  hotelStateCode: string;
  onSaved: () => void;
}) {
  const isEdit = Boolean(expense);
  const vendorsQuery = useQuery({
    queryKey: ["vendors", "active"],
    queryFn: () => listVendors({ activeOnly: true }),
    enabled: open,
  });

  const [expenseDate, setExpenseDate] = useState(expense?.expense_date ?? toLocalYMD());
  const [vendorId, setVendorId] = useState(expense?.vendor_id ?? "");
  const [vendorName, setVendorName] = useState(expense?.vendor_name ?? "");
  const [vendorGstin, setVendorGstin] = useState(expense?.vendor_gstin ?? "");
  const [itrHead, setItrHead] = useState<string>(expense?.itr_head ?? "Utilities & Power");
  const [categoryName, setCategoryName] = useState(expense?.category_name ?? "General Bill");
  const [description, setDescription] = useState(expense?.description ?? "");
  const [invoiceNumber, setInvoiceNumber] = useState(expense?.invoice_number ?? "");
  const [invoiceDate, setInvoiceDate] = useState(expense?.invoice_date ?? "");
  const [paymentMode, setPaymentMode] = useState<ExpensePaymentMode>(
    expense?.payment_mode ?? "Bank Transfer",
  );
  const [amountInput, setAmountInput] = useState(
    expense ? String(expense.total_amount) : "",
  );
  const [gstRate, setGstRate] = useState<number>(expense?.gst_rate_percent ?? 18);
  const [taxInclusive, setTaxInclusive] = useState<boolean>(isEdit);
  const [supplyOverride, setSupplyOverride] = useState<SupplyType | null>(
    expense?.supply_type ?? null,
  );
  const [itcEligible, setItcEligible] = useState<boolean>(expense?.itc_eligible ?? true);
  const [isRcm, setIsRcm] = useState<boolean>(expense?.is_rcm ?? false);
  const [isCapex, setIsCapex] = useState<boolean>(expense?.is_capex ?? false);
  const [tdsAmount, setTdsAmount] = useState(String(expense?.tds_amount ?? 0));
  const [file, setFile] = useState<File | null>(null);

  const cleanVendorGstin = vendorGstin.trim().toUpperCase();
  const extractedState = extractStateCodeFromGstin(cleanVendorGstin);
  const gstinInvalid = Boolean(cleanVendorGstin) && !isValidGstin(cleanVendorGstin);
  const derivedSupply = resolveSupplyType(hotelStateCode, extractedState || cleanVendorGstin);
  const supplyType: SupplyType = supplyOverride ?? derivedSupply;

  const breakdown = useMemo(() => {
    const val = Math.max(0, Number(amountInput) || 0);
    return taxInclusive
      ? splitInclusiveExpenseTotal(val, gstRate, supplyType)
      : computeExpenseTaxBreakdown({
          base_amount: val,
          gst_rate_percent: gstRate,
          supply_type: supplyType,
        });
  }, [amountInput, gstRate, supplyType, taxInclusive]);

  const cash40A3Warning = isCashSection40A3Risk(paymentMode, breakdown.total_amount);

  const handleVendorSelect = (id: string) => {
    setVendorId(id);
    const v = (vendorsQuery.data ?? []).find((x) => x.id === id);
    if (v) {
      setVendorName(v.name);
      if (v.gstin) setVendorGstin(v.gstin);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (gstinInvalid) throw new Error("Enter a valid 15-character Vendor GSTIN or leave blank.");
      if (!(breakdown.total_amount > 0)) throw new Error("Amount must be greater than zero.");

      let attachment_path: string | null = expense?.attachment_path ?? null;
      if (file) {
        attachment_path = await uploadFinanceAttachment(propertyId, file);
      }

      const payload = {
        expense_date: expenseDate,
        vendor_id: vendorId || null,
        vendor_name: vendorName || null,
        vendor_gstin: cleanVendorGstin || null,
        vendor_state_code: extractedState,
        category_name: categoryName || itrHead,
        itr_head: itrHead,
        description: description || null,
        invoice_number: invoiceNumber || null,
        invoice_date: invoiceDate || null,
        payment_mode: paymentMode,
        supply_type: supplyType,
        gst_rate_percent: gstRate,
        base_amount: breakdown.base_amount,
        cgst_amount: breakdown.cgst_amount,
        sgst_amount: breakdown.sgst_amount,
        igst_amount: breakdown.igst_amount,
        total_amount: breakdown.total_amount,
        itc_eligible: itcEligible,
        is_rcm: isRcm,
        is_capex: isCapex,
        tds_amount: Number(tdsAmount) || 0,
        attachment_path,
      };

      if (expense) {
        return updateFinanceExpense(expense.id, payload);
      }
      return createFinanceExpense({
        property_id: propertyId,
        ...payload,
      });
    },
    onSuccess: () => {
      toast.success(isEdit ? "Expense updated" : "Expense recorded");
      onSaved();
      onOpenChange(false);
    },
    onError: (e: unknown) =>
      toast.error(e instanceof Error ? e.message : "Failed to save expense"),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit Finance Expense" : "Add Finance Expense"} · {propertyName}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Update bill details, ITR classification, payment mode, or GST/ITC values."
              : "Record supplier invoices, utility bills, or OTA commissions with GST/ITC tracking."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-muted-foreground">Expense Date</span>
              <Input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Select Saved Vendor</span>
              <select
                value={vendorId}
                onChange={(e) => handleVendorSelect(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-2.5 py-2 text-xs"
              >
                <option value="">— Custom / One-off —</option>
                {(vendorsQuery.data ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} {v.gstin ? `(${v.gstin})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Vendor Name</span>
              <Input
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="e.g. APEPDCL / MakeMyTrip"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-muted-foreground">
                Vendor GSTIN {extractedState ? `(State ${extractedState})` : ""}
              </span>
              <Input
                maxLength={15}
                value={vendorGstin}
                onChange={(e) => {
                  setVendorGstin(e.target.value.toUpperCase());
                  setSupplyOverride(null);
                }}
                placeholder="37AABCU9603R1ZM"
              />
              {gstinInvalid && (
                <span className="text-[10px] text-rose-400">Invalid 15-character GSTIN</span>
              )}
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">ITR Head</span>
              <select
                value={itrHead}
                onChange={(e) => {
                  setItrHead(e.target.value);
                  if (e.target.value === "Capital Expenditure (Capex)") setIsCapex(true);
                }}
                className="w-full bg-input/60 border border-border rounded-md px-2.5 py-2 text-xs"
              >
                {ITR_EXPENSE_HEADS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Payment Mode</span>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as ExpensePaymentMode)}
                className="w-full bg-input/60 border border-border rounded-md px-2.5 py-2 text-xs"
              >
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {cash40A3Warning && (
            <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                <strong>Section 40A(3) Risk:</strong> Cash expenses over ₹10,000 are disallowed
                under Income Tax Act. Prefer Bank Transfer, UPI, or Card.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-muted-foreground">Invoice / Bill #</span>
              <Input
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="INV-2026-001"
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Invoice Date</span>
              <Input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Sub-Category</span>
              <Input
                value={categoryName}
                onChange={(e) => setCategoryName(e.target.value)}
                placeholder="Electricity / OTA Fee"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-muted-foreground">Description</span>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief bill particulars"
            />
          </label>

          {/* Amount & GST Split */}
          <div className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">
                  {taxInclusive ? "Total Bill Amount (Incl. GST)" : "Base Taxable Amount (Excl. GST)"}
                </span>
              </div>
              <div className="flex items-center gap-4">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <Switch checked={taxInclusive} onCheckedChange={setTaxInclusive} />
                  <span>GST Inclusive</span>
                </label>
                <div className="inline-flex rounded-md border border-border overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setSupplyOverride("intra")}
                    className={cn(
                      "px-2 py-1 text-[11px]",
                      supplyType === "intra" ? "bg-gold text-charcoal font-medium" : "text-muted-foreground",
                    )}
                  >
                    Intra (CGST+SGST)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSupplyOverride("inter")}
                    className={cn(
                      "px-2 py-1 text-[11px]",
                      supplyType === "inter" ? "bg-gold text-charcoal font-medium" : "text-muted-foreground",
                    )}
                  >
                    Inter (IGST)
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
              />
              <div className="flex flex-wrap gap-1.5">
                {GST_SLABS.map((slab) => (
                  <Button
                    key={slab}
                    type="button"
                    size="sm"
                    variant={gstRate === slab ? "default" : "outline"}
                    onClick={() => setGstRate(slab)}
                  >
                    {slab}%
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 border-t border-border/50 tabular-nums">
              <div>
                <div className="text-[10px] text-muted-foreground">Taxable</div>
                <div className="font-medium">{inr(breakdown.base_amount)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">CGST</div>
                <div className="font-medium">{inr(breakdown.cgst_amount)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">SGST</div>
                <div className="font-medium">{inr(breakdown.sgst_amount)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">IGST</div>
                <div className="font-medium">{inr(breakdown.igst_amount)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Grand Total</div>
                <div className="font-semibold text-gold">{inr(breakdown.total_amount)}</div>
              </div>
            </div>
          </div>

          {/* Toggles, TDS, Attachment */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-center">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <Switch checked={itcEligible} onCheckedChange={setItcEligible} />
              <span>ITC Eligible</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <Switch checked={isRcm} onCheckedChange={setIsRcm} />
              <span>RCM Applicable</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <Switch checked={isCapex} onCheckedChange={setIsCapex} />
              <span>Capex Asset</span>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">TDS Deducted (₹)</span>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={tdsAmount}
                onChange={(e) => setTdsAmount(e.target.value)}
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer rounded-md border border-border px-3 py-2 hover:border-gold/40">
              <Upload className="h-3.5 w-3.5 text-gold" />
              <span>{file ? file.name : "Upload Bill / Invoice (Image or PDF)"}</span>
              <input
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            className="gold-gradient text-charcoal"
            disabled={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            {isEdit ? "Update Expense" : "Save Expense"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportCashbookDialog({
  open,
  onOpenChange,
  propertyId,
  from,
  to,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: string;
  from: string;
  to: string;
  onImported: () => void;
}) {
  const candidatesQuery = useQuery({
    queryKey: ["finance-cashbook-sync-candidates", propertyId, from, to],
    queryFn: () => listUnlinkedCashExpensesForSync({ propertyId, from, to }),
    enabled: open,
  });

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [headOverrides, setHeadOverrides] = useState<Record<string, string>>({});

  useEffect(() => {
    if (candidatesQuery.data) {
      setSelectedIds(new Set(candidatesQuery.data.map((c) => c.tx.id)));
      const map: Record<string, string> = {};
      for (const c of candidatesQuery.data) map[c.tx.id] = c.suggestedDraft.itr_head;
      setHeadOverrides(map);
    }
  }, [candidatesQuery.data]);

  const importMutation = useMutation({
    mutationFn: async () => {
      const items = (candidatesQuery.data ?? []).filter((c) => selectedIds.has(c.tx.id));
      for (const item of items) {
        await createFinanceExpense({
          ...item.suggestedDraft,
          property_id: propertyId,
          itr_head: headOverrides[item.tx.id] || item.suggestedDraft.itr_head,
        });
      }
      return items.length;
    },
    onSuccess: (count) => {
      toast.success(`Imported ${count} Cashbook expense(s)`);
      onImported();
      onOpenChange(false);
    },
    onError: (e: unknown) =>
      toast.error(e instanceof Error ? e.message : "Cashbook import failed"),
  });

  const candidates = candidatesQuery.data ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import Unlinked Cashbook Expenses</DialogTitle>
          <DialogDescription>
            Showing active Cash Out transactions from {from} to {to} not yet linked via{" "}
            <code>source_cash_tx_id</code>. Prevents double-counting in Annual P&amp;L.
          </DialogDescription>
        </DialogHeader>

        {candidatesQuery.isLoading ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-gold" />
          </div>
        ) : candidates.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            All Cashbook expenses for this range are already synced.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground text-left">
                  <th className="py-2 pr-2">
                    <input
                      type="checkbox"
                      checked={selectedIds.size === candidates.length}
                      onChange={(e) =>
                        setSelectedIds(
                          e.target.checked
                            ? new Set(candidates.map((c) => c.tx.id))
                            : new Set(),
                        )
                      }
                    />
                  </th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Cashbook Type &amp; Notes</th>
                  <th className="py-2 pr-3">ITR Head</th>
                  <th className="py-2 pl-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 tabular-nums">
                {candidates.map(({ tx }) => (
                  <tr key={tx.id}>
                    <td className="py-2 pr-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(tx.id)}
                        onChange={(e) => {
                          const next = new Set(selectedIds);
                          if (e.target.checked) next.add(tx.id);
                          else next.delete(tx.id);
                          setSelectedIds(next);
                        }}
                      />
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{tx.occurred_at.slice(0, 10)}</td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{tx.type_name}</div>
                      <div className="text-[10px] text-muted-foreground">
                        {tx.description || tx.notes || "—"}
                      </div>
                    </td>
                    <td className="py-2 pr-3">
                      <select
                        value={headOverrides[tx.id] ?? "Other Operating Expense"}
                        onChange={(e) =>
                          setHeadOverrides((prev) => ({ ...prev, [tx.id]: e.target.value }))
                        }
                        className="bg-input/60 border border-border rounded px-2 py-1 text-xs"
                      >
                        {ITR_EXPENSE_HEADS.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pl-2 text-right font-medium">{inr(tx.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            className="gold-gradient text-charcoal"
            disabled={selectedIds.size === 0 || importMutation.isPending}
            onClick={() => importMutation.mutate()}
          >
            {importMutation.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            Import {selectedIds.size} Selected
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
