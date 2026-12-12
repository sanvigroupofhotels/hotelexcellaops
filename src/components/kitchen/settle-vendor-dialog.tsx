import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Banknote, CheckCircle2, Copy, Loader2, MessageCircle, X } from "lucide-react";
import { toast } from "sonner";
import { CASH_OUT_ATTACHMENT_THRESHOLD_INR, listStaff } from "@/lib/cash-api";
import {
  buildVendorSettlementWhatsAppLink,
  buildVendorSettlementWhatsAppMessage,
  type VendorPayoutMode,
  type VendorSettlementRow,
  type VendorSettlementSummary,
} from "@/lib/food-ordering-core";
import { KITCHEN_VENDOR_PAYOUT_TYPE, recordVendorSettlementPayout } from "@/lib/food-ordering-api";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { cn } from "@/lib/utils";

const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

export function SettleVendorDialog({
  propertyId,
  summary,
  onClose,
  onSaved,
}: {
  propertyId: string;
  summary: VendorSettlementSummary;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [paymentMode, setPaymentMode] = useState<VendorPayoutMode>("Cash");
  const [amountPaid, setAmountPaid] = useState(String(Math.round(summary.unsettledPayable)));
  const [staffId, setStaffId] = useState("");
  const [occurredAt, setOccurredAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentRef, setPaymentRef] = useState("");
  const [notes, setNotes] = useState("");
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [completed, setCompleted] = useState<{
    settlement: VendorSettlementRow;
    mode: VendorPayoutMode;
    cashTxId: string | null;
  } | null>(null);

  const staffQ = useQuery({
    queryKey: ["cashbook-staff"],
    queryFn: () => listStaff(true, { availability: "cashbook" }),
  });

  const payoutMut = useMutation({
    mutationFn: async () => {
      const staff = (staffQ.data ?? []).find((s) => s.id === staffId);
      if (paymentMode === "Cash" && !staff) {
        throw new Error("Please select a Cashbook staff member for Cash payouts.");
      }
      return recordVendorSettlementPayout({
        propertyId,
        kitchen: summary.kitchen,
        kots: summary.unsettledKots,
        amountPaid: Number(amountPaid) || 0,
        paymentMode,
        staffId: staff?.id ?? null,
        staffName: staff?.name || paymentMode,
        paymentReference: paymentRef,
        notes,
        occurredAt,
        attachmentFile: paymentMode === "Cash" ? attachmentFile : null,
      });
    },
    onSuccess: (res) => {
      toast.success(
        res.cashTxId
          ? `Recorded ${KITCHEN_VENDOR_PAYOUT_TYPE} (${inr(res.settlement.amount_paid)}) in Cashbook`
          : `Settled ${summary.kitchen.name} via ${paymentMode} (Cash Drawer untouched)`,
      );
      setCompleted({
        settlement: res.settlement,
        mode: paymentMode,
        cashTxId: res.cashTxId,
      });
      onSaved();
    },
    onError: (e: any) => toast.error(e?.message || "Failed to record vendor payout"),
  });

  const numericAmount = Number(amountPaid) || 0;
  const attachmentRecommended = paymentMode === "Cash" && numericAmount >= CASH_OUT_ATTACHMENT_THRESHOLD_INR;

  if (completed) {
    const waMessage = buildVendorSettlementWhatsAppMessage({
      hotelName: getPropertyDisplayName(propertyId),
      periodFrom: completed.settlement.period_from,
      periodTo: completed.settlement.period_to,
      kotCount: completed.settlement.kot_count,
      amountPaid: completed.settlement.amount_paid,
      mode: completed.mode,
      paymentReference: completed.settlement.payment_reference,
    });
    const waLink = buildVendorSettlementWhatsAppLink(summary.kitchen.whatsapp_phone, waMessage);

    return (
      <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
        <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-emerald-400 font-display text-lg">
              <CheckCircle2 className="h-5 w-5" /> Settlement Recorded
            </div>
            <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
          </div>

          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs space-y-1">
            <div className="font-semibold text-foreground">{summary.kitchen.name}</div>
            <div>
              {completed.settlement.kot_count} KOTs · {inr(completed.settlement.amount_paid)} · Mode: <b>{completed.mode}</b>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {completed.cashTxId
                ? "Logged to Front Desk Cashbook under Kitchen Vendor Payout."
                : "Settled directly via bank/UPI — Front Desk cash drawer untouched."}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-background/50 p-3 text-xs whitespace-pre-wrap text-muted-foreground">
            {waMessage}
          </div>

          <div className="flex flex-wrap gap-2">
            {waLink ? (
              <a
                href={waLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient px-3 py-2 text-xs font-semibold text-charcoal"
              >
                <MessageCircle className="h-3.5 w-3.5" /> Send WhatsApp Summary
              </a>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard?.writeText(waMessage).catch(() => {});
                  toast.success("Copied settlement summary");
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient px-3 py-2 text-xs font-semibold text-charcoal"
              >
                <Copy className="h-3.5 w-3.5" /> Copy Summary
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-4 py-2 text-xs"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          payoutMut.mutate();
        }}
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg">Record Vendor Settlement</h3>
            <p className="text-[11px] text-muted-foreground">
              {summary.kitchen.name} · {summary.unsettledKots.length} unsettled KOTs
            </p>
          </div>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <div className="rounded-lg border border-border bg-background/50 p-3 text-xs space-y-1">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Gross Guest Sales</span>
            <span>{inr(summary.unsettledGrossSales)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Hotel Markup Retained</span>
            <span className="text-emerald-400">+{inr(summary.unsettledMargin)}</span>
          </div>
          <div className="flex justify-between pt-1 border-t border-border/50 font-semibold">
            <span>Net Payable to Vendor</span>
            <span className="text-gold">{inr(summary.unsettledPayable)}</span>
          </div>
        </div>

        {/* Smart Routing Payment Mode */}
        <div className="space-y-1.5">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Payment Mode *</span>
          <div className="grid grid-cols-3 gap-1.5">
            {(["Cash", "UPI", "Bank Transfer"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPaymentMode(m)}
                className={cn(
                  "rounded-md border py-2 text-xs font-medium transition",
                  paymentMode === m
                    ? "bg-gold-soft border-gold text-gold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {paymentMode === "Cash"
              ? "Cash payout will automatically deduct from Front Desk Cashbook."
              : `${paymentMode} payout records UTR/reference without touching drawer cash.`}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Payout Amount (₹) *</span>
            <input
              required
              type="number"
              min="1"
              step="1"
              value={amountPaid}
              onChange={(e) => setAmountPaid(e.target.value)}
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Payout Date *</span>
            <input
              required
              type="date"
              value={occurredAt}
              onChange={(e) => setOccurredAt(e.target.value)}
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
            Staff Handling Payout {paymentMode === "Cash" ? "*" : "(Optional)"}
          </span>
          <select
            required={paymentMode === "Cash"}
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
          >
            <option value="">Select staff member…</option>
            {(staffQ.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
            UTR / Payment Reference {paymentMode === "Cash" ? "(Optional)" : "*"}
          </span>
          <input
            required={paymentMode !== "Cash"}
            value={paymentRef}
            onChange={(e) => setPaymentRef(e.target.value)}
            placeholder={paymentMode === "Cash" ? "Cash voucher # (optional)" : "Enter UTR / IMPS / UPI transaction ID"}
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
          />
        </label>

        {paymentMode === "Cash" && (
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Voucher / Receipt Photo {attachmentRecommended ? "(Recommended >= ₹" + CASH_OUT_ATTACHMENT_THRESHOLD_INR + ")" : "(Optional)"}
            </span>
            <input
              type="file"
              accept="image/*,application/pdf"
              onChange={(e) => setAttachmentFile(e.target.files?.[0] ?? null)}
              className="w-full text-xs text-muted-foreground"
            />
          </label>
        )}

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Notes</span>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Settlement period or adjustment notes…"
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs"
          />
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">
            Cancel
          </button>
          <button
            type="submit"
            disabled={payoutMut.isPending}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal disabled:opacity-50"
          >
            {payoutMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Banknote className="h-3.5 w-3.5" />}
            {paymentMode === "Cash" ? "Post Cash Payout to Cashbook" : `Record ${paymentMode} Settlement`}
          </button>
        </div>
      </form>
    </div>
  );
}
