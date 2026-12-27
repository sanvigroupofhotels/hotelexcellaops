import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { useCurrentStaff } from "@/hooks/use-current-staff";

export function extractOverpaymentAmount(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as any;
  const blockers = Array.isArray(e.blockers) ? e.blockers : [];
  const overpayBlocker = blockers.find((b: any) => b?.code === "overpayment");
  if (overpayBlocker && Number(overpayBlocker.amount) > 0) {
    return Math.round(Number(overpayBlocker.amount));
  }
  if (e.code === "overpayment") {
    if (typeof e.balance === "number" && e.balance < 0) {
      return Math.round(Math.abs(e.balance));
    }
  }
  const msg = typeof e.message === "string" ? e.message : "";
  if (/overpayment/i.test(msg)) {
    const m = msg.match(/₹\s*([\d,]+(?:\.\d+)?)/);
    if (m) {
      const n = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(n) && n > 0) return Math.round(n);
    }
  }
  return null;
}

export function OverpaymentRefundDialog({
  open,
  amount,
  bookingId,
  customerId,
  onClose,
  onRefundedAndContinue,
}: {
  open: boolean;
  amount: number;
  bookingId: string;
  customerId?: string | null;
  onClose: () => void;
  onRefundedAndContinue: () => void;
}) {
  const qc = useQueryClient();
  const { modes: paymentModes } = usePaymentModes();
  const currentStaff = useCurrentStaff();
  const [refundAmount, setRefundAmount] = useState<number>(amount);
  const [refundMode, setRefundMode] = useState<string>("Cash");
  const [refundReason, setRefundReason] = useState<string>("Overpayment refund");
  const [refundRef, setRefundRef] = useState<string>("");

  useEffect(() => {
    if (!open) return;
    setRefundAmount(amount);
    setRefundMode(paymentModes.includes("Cash") ? "Cash" : (paymentModes[0] ?? "Cash"));
    setRefundReason("Overpayment refund");
    setRefundRef("");
  }, [open, amount, paymentModes]);

  const refundMut = useMutation({
    mutationFn: async () => {
      const { createBookingPayment } = await import("@/lib/booking-payments-api");
      await createBookingPayment({
        booking_id: bookingId,
        customer_id: customerId ?? null,
        amount: refundAmount,
        payment_mode: refundMode,
        collected_by: currentStaff.name || "—",
        is_refund: true,
        refund_reason: refundReason.trim() || "Overpayment refund",
        notes: `Refund · ${refundReason.trim() || "Overpayment refund"} · ${refundMode}${refundRef.trim() ? ` · Ref ${refundRef.trim()}` : ""}`,
      });
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["booking", bookingId] }),
        qc.invalidateQueries({ queryKey: ["bookings"] }),
        qc.invalidateQueries({ queryKey: ["booking-payments", bookingId] }),
        qc.invalidateQueries({ queryKey: ["all-booking-payments"] }),
        qc.invalidateQueries({ queryKey: ["cash"] }),
        qc.invalidateQueries({ queryKey: ["cash-tx-home"] }),
        qc.invalidateQueries({ queryKey: ["house-view"] }),
        qc.invalidateQueries({ queryKey: ["in-house-items"] }),
        qc.invalidateQueries({ queryKey: ["night-audit-pending"] }),
      ]);
      toast.success(`Refund ₹${refundAmount.toLocaleString("en-IN")} recorded`);
      onClose();
      onRefundedAndContinue();
    },
    onError: (e: any) => toast.error(e?.message ?? "Refund failed"),
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-display text-lg">Process Refund</h3>
        <p className="text-xs text-muted-foreground">
          Refund the overpaid balance, then continue with check-out.
        </p>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Amount</div>
            <input
              type="number"
              min={0}
              value={refundAmount}
              onChange={(e) => setRefundAmount(Math.max(0, Number(e.target.value) || 0))}
              className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Mode</div>
            <select
              value={refundMode}
              onChange={(e) => setRefundMode(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5"
            >
              {paymentModes.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="col-span-2 space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Reason</div>
            <input
              type="text"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="e.g. Overpayment refund, Service issue, Early checkout"
              className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5"
            />
          </label>
          <label className="col-span-2 space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Reference (UTR / Txn ID / Notes)
            </div>
            <input
              type="text"
              value={refundRef}
              onChange={(e) => setRefundRef(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5"
            />
          </label>
          <label className="col-span-2 space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refunded By (Staff)</div>
            <div className="w-full bg-muted/40 border border-border rounded-md px-2 py-1.5 text-sm">
              {currentStaff.name || "—"}
            </div>
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border bg-card px-3 py-2 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              if (refundAmount <= 0) {
                toast.error("Enter refund amount");
                return;
              }
              if (!refundReason.trim()) {
                toast.error("Enter refund reason");
                return;
              }
              if (!currentStaff.name) {
                toast.error("Signed-in staff not detected");
                return;
              }
              refundMut.mutate();
            }}
            disabled={refundMut.isPending}
            className="rounded-md gold-gradient text-charcoal px-3 py-2 text-xs font-medium disabled:opacity-50"
          >
            {refundMut.isPending ? "Working…" : "Refund & Check-Out"}
          </button>
        </div>
      </div>
    </div>
  );
}
