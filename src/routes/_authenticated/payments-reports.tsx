import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Topbar } from "@/components/topbar";
import { supabase } from "@/integrations/supabase/client";
import { listBookings } from "@/lib/bookings-api";
import { usePermissions } from "@/hooks/use-permissions";
import { useProperty } from "@/context/property-context";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { downloadCSV } from "@/lib/csv";
import { PAYMENT_MODES, deleteBookingPayment, signedAttachmentUrl, type BookingPaymentRow } from "@/lib/booking-payments-api";
import { isPaymentAuditFlagged, isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { clearPaymentAuditFlag } from "@/lib/payment-audit.functions";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Loader2, Download, Search, IndianRupee, Wallet, CreditCard, Globe, Banknote, Pencil, Trash2, Paperclip, AlertTriangle, ShieldCheck, X, Smartphone, Landmark, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { readWindowPages } from "@/lib/operational-window";
import { getIstTodayYmd, toIstYmd } from "@/lib/cash-report";
import {
  computeBookingDue,
  formatIstDateTime,
  isActiveDueBookingStatus,
  shiftIstYmd,
  summarizePaymentsByMode,
} from "@/lib/financial-reconciliation";
import { toast } from "sonner";
import { MetricCard, Money } from "@/components/money";

export const Route = createFileRoute("/_authenticated/payments-reports")({
  component: PaymentsReportsPage,
});

export async function listAllBookingPayments(propertyId?: string, client: any = supabase) {
  const hasSpecificProperty = Boolean(propertyId && propertyId !== "all");
  const baseQuery = () => {
    let q = client
      .from("booking_payments" as any)
      .select("*, bookings!inner(property_id,deleted_at)")
      .is("bookings.deleted_at", null);
    if (hasSpecificProperty) {
      q = q.eq("bookings.property_id", propertyId);
    }
    return q;
  };

  const [data, flaggedData] = await Promise.all([
    readWindowPages<any>((from, to) =>
      baseQuery().order("occurred_at", { ascending: false }).order("id").range(from, to),
    ),
    readWindowPages<any>((from, to) =>
      baseQuery()
        .is("ocr_flag_cleared_at", null)
        .or("ocr_payee_unverified.eq.true,ocr_amount_unverified.eq.true")
        .order("occurred_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
  ]);

  const byId = new Map<string, any>();
  for (const row of data) byId.set(row.id, row);
  for (const row of flaggedData) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) =>
    String(b.occurred_at ?? "").localeCompare(String(a.occurred_at ?? "")),
  );
}

export async function listAllBookingChargeTotals(propertyId?: string, client: any = supabase): Promise<Record<string, number>> {
  const hasSpecificProperty = Boolean(propertyId && propertyId !== "all");
  const rows = await readWindowPages<any>((from, to) => {
    let q = client
      .from("booking_charges" as any)
      .select("booking_id,amount,bookings!inner(property_id,deleted_at)")
      .is("bookings.deleted_at", null)
      .order("id")
      .range(from, to);
    if (hasSpecificProperty) {
      q = q.eq("bookings.property_id", propertyId);
    }
    return q;
  });
  const totals: Record<string, number> = {};
  for (const r of rows) {
    const bid = String(r.booking_id ?? "");
    if (!bid) continue;
    totals[bid] = (totals[bid] ?? 0) + Number(r.amount || 0);
  }
  return totals;
}

export function PaymentsReportsPage() {
  const { has, isLoading: permissionsLoading } = usePermissions();
  const { activePropertyId, isLoading: propertyLoading } = useProperty();
  const { user } = useAuth();
  const { role } = useUserRole();
  const isSuperAdmin = isSuperAdminPaymentEmail(user?.email, role);
  const canView = has("reporting.payments.view");
  const canExport = has("reporting.payments.export");
  const canEdit = has("reporting.payments.edit") && hasAdministratorAccess(role ? [role] : []);
  const qc = useQueryClient();
  const searchParams = useSearch({ strict: false }) as { filter?: string } | undefined;
  const clearFlagFn = useServerFn(clearPaymentAuditFlag);

  const today = getIstTodayYmd();
  // Default range is wide (last 12 months) so payments dated via OCR / back-dated
  // entries are never silently hidden. Payment History is the source of truth.
  const [from, setFrom] = useState(() => shiftIstYmd(today, -365));
  const [to, setTo] = useState(today);
  const [guest, setGuest] = useState("");
  const [bookingRef, setBookingRef] = useState("");
  const [mode, setMode] = useState("All");
  const [flaggedOnly, setFlaggedOnly] = useState<boolean>(searchParams?.filter === "unverified");
  useEffect(() => {
    if (searchParams?.filter === "unverified") setFlaggedOnly(true);
  }, [searchParams?.filter]);
  const { modes: paymentModes } = usePaymentModes({ purpose: "reporting" });
  const [collectedBy, setCollectedBy] = useState("");
  const [editPayment, setEditPayment] = useState<BookingPaymentRow | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [reviewPayment, setReviewPayment] = useState<any | null>(null);
  const [reviewSignedUrl, setReviewSignedUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setReviewSignedUrl(null);
    if (reviewPayment?.ocr_image_path) {
      void signedAttachmentUrl(reviewPayment.ocr_image_path, 300).then((url) => {
        if (!cancelled) setReviewSignedUrl(url);
      });
    }
    return () => { cancelled = true; };
  }, [reviewPayment]);

  const clearAuditFlag = useMutation({
    mutationFn: (paymentId: string) => clearFlagFn({ data: { paymentId } }),
    onSuccess: () => {
      toast.success("Audit flag approved and cleared");
      setReviewPayment(null);
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
      qc.invalidateQueries({ queryKey: ["unverified-payments-count"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to clear flag"),
  });

  const { data: payments = [], isLoading: lp, isError: ep, error: errP } = useQuery({
    queryKey: ["all-booking-payments", activePropertyId],
    queryFn: () => listAllBookingPayments(activePropertyId),
    enabled: canView && !propertyLoading,
  });
  const { data: bookings = [], isLoading: lb, isError: eb, error: errB } = useQuery({
    queryKey: ["bookings", activePropertyId],
    queryFn: () => listBookings(activePropertyId),
    enabled: canView && !propertyLoading,
  });
  const { data: chargeTotals = {}, isLoading: lc, isError: ec, error: errC } = useQuery({
    queryKey: ["all-booking-charge-totals", activePropertyId],
    queryFn: () => listAllBookingChargeTotals(activePropertyId),
    enabled: canView && !propertyLoading,
  });
  const bookingById = useMemo(() => Object.fromEntries(bookings.map((b: any) => [b.id, b])), [bookings]);

  const isLoading = lp || lb || lc;

  const enriched = useMemo(() => payments.map((p: any) => {
    const b = bookingById[p.booking_id];
    const charges = Number(chargeTotals[p.booking_id] ?? 0);
    return {
      ...p,
      _guestName: b?.guest_name ?? "—",
      _bookingRef: b?.booking_reference ?? "—",
      _amount: Number(b?.amount || 0) + charges,
      _advance: Number(b?.advance_paid || 0),
      _balance: b ? computeBookingDue(b, charges) : 0,
    };
  }), [payments, bookingById, chargeTotals]);

  const unverifiedCount = useMemo(
    () => enriched.filter((p) => isPaymentAuditFlagged(p)).length,
    [enriched],
  );

  const filtered = useMemo(() => enriched.filter((p) => {
    const day = toIstYmd(p.occurred_at) ?? "";
    if (!flaggedOnly) {
      if (from && day < from) return false;
      if (to && day > to) return false;
    }
    if (guest.trim() && !p._guestName.toLowerCase().includes(guest.trim().toLowerCase())) return false;
    if (bookingRef.trim() && !p._bookingRef.toLowerCase().includes(bookingRef.trim().toLowerCase())) return false;
    if (mode !== "All" && p.payment_mode !== mode) return false;
    if (collectedBy.trim() && !(p.collected_by ?? "").toLowerCase().includes(collectedBy.trim().toLowerCase())) return false;
    if (flaggedOnly && !isPaymentAuditFlagged(p)) return false;
    return true;
  }), [enriched, from, to, guest, bookingRef, mode, collectedBy, flaggedOnly]);

  const totals = useMemo(() => {
    const summary = summarizePaymentsByMode(filtered);
    // Outstanding across ACTIVE bookings (not cancelled, not no-show, not draft, not checked-out, not stay completed)
    const outstanding = bookings
      .filter((b: any) => isActiveDueBookingStatus(b.status))
      .reduce((s: number, b: any) => s + computeBookingDue(b, Number(chargeTotals[b.id] ?? 0)), 0);
    return { ...summary, outstanding };
  }, [filtered, bookings, chargeTotals]);

  if (permissionsLoading || propertyLoading) return <div className="p-12 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>;
  if (!canView) {
    return (
      <>
        <Topbar title="Payments Reports" />
        <div className="px-4 md:px-8 py-12 text-center">
          <p className="text-sm text-muted-foreground">Admins only.</p>
          <Link to="/" className="text-gold text-sm hover:underline">Back to Dashboard</Link>
        </div>
      </>
    );
  }

  const onExport = () => {
    try {
      downloadCSV(`payments-${from}_to_${to}.csv`,
        filtered.map((p) => ({
          "Payment Date": formatIstDateTime(p.occurred_at),
          "Booking ID": p._bookingRef,
          Guest: p._guestName,
          Amount: Number(p.amount) * (p.is_refund ? -1 : 1),
          "Payment Mode": p.payment_mode,
          "Type": p.is_refund ? "Refund" : "Payment",
          "UTR": p.utr ?? "",
          "Paid To": p.paid_to ?? "",
          "Collected By": p.collected_by,
          Notes: p.notes ?? "",
          "Booking Total": p._amount,
          "Total Paid": p._advance,
          "Remaining Balance": p._balance,
        })));
      toast.success(`Exported ${filtered.length} payment${filtered.length === 1 ? "" : "s"}`);
    } catch (e: any) { toast.error(e?.message ?? "Export failed"); }
  };

  const openAttachment = async (path: string | null | undefined) => {
    const url = await signedAttachmentUrl(path);
    if (url) window.open(url, "_blank");
    else toast.error("Could not open attachment");
  };

  return (
    <>
      <Topbar title="Payments Reports" subtitle="Booking revenue collection" />
      <div className="px-4 md:px-8 py-6 md:py-8 space-y-5 max-w-[1600px]">
        {(ep || eb || ec) && (
          <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            Failed to load payment report data: {String((errP as any)?.message ?? (errB as any)?.message ?? (errC as any)?.message ?? "Unknown error")}
          </div>
        )}

        {/* Summary cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          <SummaryCard label="Total Collected" value={totals.total} icon={IndianRupee} tone="gold" />
          <SummaryCard label="Cash" value={totals.byMode["Cash"] || 0} icon={Wallet} tone="success" />
          <SummaryCard label="UPI" value={totals.byMode["UPI"] || 0} icon={Banknote} tone="gold" />
          <SummaryCard label="Card" value={totals.byMode["Card"] || 0} icon={CreditCard} tone="gold" />
          <SummaryCard label="OTA" value={totals.otaTotal} icon={Globe} tone="gold" />
          <SummaryCard label="Razorpay" value={totals.razorpayTotal} icon={Smartphone} tone="gold" />
          <SummaryCard label="Bank Transfer" value={totals.bankTransferTotal} icon={Landmark} tone="gold" />
          <SummaryCard label="Refunds" value={totals.refunds} icon={RotateCcw} tone="warning" />
          {totals.otherTotal !== 0 && (
            <SummaryCard label="Other Modes" value={totals.otherTotal} icon={IndianRupee} tone="gold" />
          )}
          <SummaryCard label="Outstanding (Active)" value={totals.outstanding} icon={IndianRupee} tone="warning" />
        </div>

        {/* Filters */}
        <div className="luxe-card rounded-xl p-3 grid grid-cols-2 md:grid-cols-6 gap-2">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">From</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">To</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Guest Name</span>
            <input value={guest} onChange={(e) => setGuest(e.target.value)} placeholder="Search…" className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Booking ID</span>
            <input value={bookingRef} onChange={(e) => setBookingRef(e.target.value)} placeholder="B-…" className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Payment Mode</span>
            <select value={mode} onChange={(e) => setMode(e.target.value)} className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm">
              <option value="All">All</option>
              {paymentModes.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Collected By</span>
            <input value={collectedBy} onChange={(e) => setCollectedBy(e.target.value)} placeholder="Staff name" className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm" />
          </label>
        </div>

        <div className="flex flex-wrap justify-between items-center gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-muted-foreground">Quick:</span>
            {[
              { label: "Today", days: 0 },
              { label: "7d", days: 7 },
              { label: "30d", days: 30 },
              { label: "90d", days: 90 },
              { label: "1y", days: 365 },
            ].map((q) => (
              <button key={q.label} type="button"
                onClick={() => {
                  setFrom(shiftIstYmd(today, -q.days)); setTo(today);
                }}
                className="rounded-full border border-border bg-card px-2 py-0.5 hover:border-gold/40">
                {q.label}
              </button>
            ))}
            <button type="button" onClick={() => { setFrom(""); setTo(""); }}
              className="rounded-full border border-border bg-card px-2 py-0.5 hover:border-gold/40">
              All time
            </button>
            <button
              type="button"
              onClick={() => setFlaggedOnly((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium transition",
                flaggedOnly
                  ? "border-amber-500 bg-amber-500/20 text-amber-300"
                  : unverifiedCount > 0
                    ? "border-amber-500/50 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                    : "border-border bg-card text-muted-foreground hover:border-gold/40",
              )}
            >
              ⚠️ Flagged ({unverifiedCount})
            </button>
            <span className="text-muted-foreground inline-flex items-center gap-1.5"><Search className="h-3 w-3" /> {filtered.length} payment{filtered.length === 1 ? "" : "s"}</span>
          </div>
          {canExport && (
            <button onClick={onExport} className="inline-flex items-center gap-2 rounded-md gold-gradient px-4 py-2 text-sm font-medium text-charcoal">
              <Download className="h-4 w-4" /> Export Excel (CSV)
            </button>
          )}
        </div>

        {/* Table */}
        <div className="luxe-card rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-secondary/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="text-left px-4 py-2.5">Date</th>
                  <th className="text-left px-4 py-2.5">Booking</th>
                  <th className="text-left px-4 py-2.5">Guest</th>
                  <th className="text-right px-4 py-2.5">Amount</th>
                  <th className="text-left px-4 py-2.5">Mode</th>
                  <th className="text-left px-4 py-2.5">UTR</th>
                  <th className="text-left px-4 py-2.5">Paid To</th>
                  <th className="text-left px-4 py-2.5">Collected By</th>
                  <th className="text-left px-4 py-2.5">Notes</th>
                  <th className="text-right px-4 py-2.5">Balance</th>
                  <th className="text-right px-4 py-2.5">Actions</th>
                </tr>
              </thead>
              <tbody>
                {isLoading && (
                  <tr><td colSpan={11} className="p-12 text-center"><Loader2 className="h-5 w-5 animate-spin text-gold mx-auto" /></td></tr>
                )}
                {!isLoading && filtered.length === 0 && (
                  <tr><td colSpan={11} className="p-12 text-center text-muted-foreground">No payments match these filters.</td></tr>
                )}
                {filtered.map((p) => {
                  const isFlagged = isPaymentAuditFlagged(p);
                  return (
                  <tr
                    key={p.id}
                    className={cn(
                      "border-t border-border/60 hover:bg-secondary/30",
                      isFlagged && "bg-amber-500/5",
                    )}
                  >
                    <td className="px-4 py-2.5 text-xs">{new Date(p.occurred_at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
                    <td className="px-4 py-2.5">
                      <Link to="/bookings/$id" params={{ id: p.booking_id }} className="font-mono text-xs text-gold hover:underline">{p._bookingRef}</Link>
                    </td>
                    <td className="px-4 py-2.5">
                      <div>{p._guestName}</div>
                      {(p.ocr_amount_unverified || p.ocr_payee_unverified) && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {p.ocr_flag_cleared_at ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                              <ShieldCheck className="h-3 w-3" /> Audit Cleared
                            </span>
                          ) : (
                            <>
                              {p.ocr_amount_unverified && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                  ⚠️ Unverified Amount
                                </span>
                              )}
                              {p.ocr_payee_unverified && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                  ⚠️ Mismatched Payee: {p.ocr_extracted_payee || "Unknown"}
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </td>
                    <td className={cn("px-4 py-2.5 text-right tabular-nums font-medium", p.is_refund ? "text-destructive" : "")}>
                      {p.is_refund ? "−" : ""}₹{Number(p.amount).toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center rounded-full border border-border bg-secondary/40 px-2 py-0.5 text-[11px]">
                        {p.is_refund ? `${p.payment_mode} · Refund` : p.payment_mode}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs font-mono text-muted-foreground max-w-[140px] truncate" title={p.utr ?? ""}>{p.utr ?? "—"}</td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground max-w-[140px] truncate" title={p.paid_to ?? ""}>{p.paid_to ?? "—"}</td>
                    <td className="px-4 py-2.5 text-xs">{p.collected_by}</td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground max-w-xs truncate">{p.notes}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-xs">
                      {p._balance > 0 ? <span className="text-warning">₹{p._balance.toLocaleString("en-IN")}</span> : <span className="text-success">Paid</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-0.5">
                        {isSuperAdmin && isFlagged && (
                          <button
                            type="button"
                            onClick={() => setReviewPayment(p)}
                            className="mr-1 inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                            title="Review & Clear Audit Flag"
                          >
                            <ShieldCheck className="h-3 w-3" /> Review
                          </button>
                        )}
                        {p.ocr_image_path && (
                          <button onClick={() => openAttachment(p.ocr_image_path)}
                            className="p-1 text-muted-foreground hover:text-gold" title="View attachment">
                            <Paperclip className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canEdit && (
                          <>
                            <button onClick={() => setEditPayment(p as any)}
                              className="p-1 text-muted-foreground hover:text-gold" title="Edit payment">
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button onClick={() => setDeleteId(p.id)}
                              className="p-1 text-muted-foreground hover:text-destructive" title="Delete payment">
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
        </div>
      </div>

      {reviewPayment && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          onClick={() => setReviewPayment(null)}
        >
          <div
            className="luxe-card rounded-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-lg">Audit Unverified Payment</h3>
                <p className="text-xs text-muted-foreground">
                  {reviewPayment._bookingRef} · {reviewPayment._guestName} · Recorded by {reviewPayment.collected_by}
                </p>
              </div>
              <button type="button" onClick={() => setReviewPayment(null)} className="p-1 rounded hover:bg-accent">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-1">
              {reviewPayment.ocr_amount_unverified && (
                <div>• <AlertTriangle className="inline h-3.5 w-3.5 mr-1" />Unverified Amount: AI could not confirm amount with high confidence.</div>
              )}
              {reviewPayment.ocr_payee_unverified && (
                <div>• <AlertTriangle className="inline h-3.5 w-3.5 mr-1" />Mismatched Payee: Extracted payee &ldquo;{reviewPayment.ocr_extracted_payee || "Unknown"}&rdquo; does not match hotel account.</div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs rounded-lg border border-border bg-secondary/20 p-3">
              <div><span className="text-muted-foreground">Recorded Amount:</span> <b>₹{Number(reviewPayment.amount).toLocaleString("en-IN")}</b></div>
              <div><span className="text-muted-foreground">Mode:</span> <b>{reviewPayment.payment_mode}</b></div>
              <div><span className="text-muted-foreground">UTR:</span> <span className="font-mono">{reviewPayment.utr ?? "—"}</span></div>
              <div><span className="text-muted-foreground">Paid To:</span> {reviewPayment.paid_to ?? reviewPayment.ocr_extracted_payee ?? "—"}</div>
            </div>

            {reviewSignedUrl ? (
              <div className="rounded-lg border border-border overflow-hidden bg-black/40 flex justify-center">
                <img src={reviewSignedUrl} alt="Payment receipt" className="max-h-72 object-contain" />
              </div>
            ) : reviewPayment.ocr_image_path ? (
              <div className="text-xs text-muted-foreground italic">Loading receipt preview…</div>
            ) : (
              <div className="text-xs text-muted-foreground italic">No screenshot uploaded.</div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReviewPayment(null)}
                className="rounded-md border border-border bg-card px-3 py-2 text-xs"
              >
                Close
              </button>
              <button
                type="button"
                disabled={clearAuditFlag.isPending}
                onClick={() => clearAuditFlag.mutate(reviewPayment.id)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {clearAuditFlag.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                Approve & Clear Flag
              </button>
            </div>
          </div>
        </div>
      )}

      {editPayment && (
        <AddBookingPaymentModal
          bookingId={editPayment.booking_id}
          customerId={(editPayment as any).customer_id ?? ""}
          maxAmount={
            // Allow editing up to current booking total
            (() => {
              const bk = bookingById[editPayment.booking_id];
              const tot = Number(bk?.amount || 0);
              const paid = Number(bk?.advance_paid || 0);
              return Math.max(0, tot - paid) + Number(editPayment.amount);
            })()
          }
          payment={editPayment}
          onClose={() => setEditPayment(null)}
          onSaved={() => {
            setEditPayment(null);
            qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
            qc.invalidateQueries({ queryKey: ["bookings"] });
          }}
        />
      )}

      <AlertDialog open={!!deleteId} onOpenChange={(o) => { if (!o) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              This will recalculate <span className="text-foreground">Advance Paid</span> and <span className="text-foreground">Balance Due</span> on the booking, update the CashBook (if applicable), and adjust Payment Reports. The change is recorded in the Payment Audit History. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!deleteId) return;
                try {
                  await deleteBookingPayment(deleteId);
                  toast.success("Payment removed");
                  qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
                  qc.invalidateQueries({ queryKey: ["bookings"] });
                  qc.invalidateQueries({ queryKey: ["cash"] });
                  setDeleteId(null);
                } catch (e: any) { toast.error(e.message ?? "Delete failed"); }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete Payment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function SummaryCard({ label, value, icon: Icon, tone }: {
  label: string; value: number; icon: any; tone: "gold" | "success" | "warning";
}) {
  return (
    <MetricCard
      label={label}
      value={value}
      icon={<Icon className="h-4 w-4" />}
      tone={tone}
      currency
    />
  );
}
