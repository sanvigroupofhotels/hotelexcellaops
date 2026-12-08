import { useState } from "react";
import { ShieldAlert, ShieldCheck, RotateCcw, AlertTriangle, Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  claimSecurityDepositIncidentals,
  collectSecurityDeposit,
  refundSecurityDeposit,
  type BookingRow,
} from "@/lib/bookings-api";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const REFUND_MODES = ["Cash", "UPI", "Bank Transfer"] as const;
const COLLECT_MODES = ["Cash", "PhonePe / UPI", "Card", "Bank Transfer"] as const;

export function CollectDepositDialog({
  booking,
  open,
  onClose,
  onCollected,
}: {
  booking: Pick<BookingRow, "id" | "guest_name" | "security_deposit_amount" | "security_deposit_status">;
  open: boolean;
  onClose: () => void;
  onCollected?: () => Promise<void> | void;
}) {
  const qc = useQueryClient();
  const [collectAmount, setCollectAmount] = useState("5000");
  const [collectMode, setCollectMode] = useState<string>("PhonePe / UPI");
  const [collectNotes, setCollectNotes] = useState("Refundable deposit for room amenities & food");
  const [recordInLedger, setRecordInLedger] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async () => {
    const parsed = Number(collectAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      toast.error("Enter a valid deposit amount greater than ₹0.");
      return;
    }
    setBusy(true);
    try {
      await collectSecurityDeposit({
        bookingId: booking.id,
        amount: parsed,
        paymentMode: collectMode,
        notes: collectNotes.trim() || null,
        recordInLedger,
      });
      await qc.invalidateQueries({ queryKey: ["booking", booking.id] });
      await qc.invalidateQueries({ queryKey: ["bookings"] });
      await onCollected?.();
      toast.success(`Security deposit of ₹${parsed.toLocaleString("en-IN")} held.`);
      onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Could not hold security deposit");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-display">Collect / Hold Security Deposit</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="collect-deposit-amount">Amount (₹)</Label>
            <Input
              id="collect-deposit-amount"
              type="number"
              min={1}
              value={collectAmount}
              onChange={(e) => setCollectAmount(e.target.value)}
              placeholder="e.g. 5000"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="collect-deposit-mode">Payment Mode</Label>
            <select
              id="collect-deposit-mode"
              value={collectMode}
              onChange={(e) => setCollectMode(e.target.value)}
              className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm"
            >
              {COLLECT_MODES.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="collect-deposit-notes">Notes</Label>
            <Input
              id="collect-deposit-notes"
              value={collectNotes}
              onChange={(e) => setCollectNotes(e.target.value)}
              placeholder="Refundable deposit for room amenities & food"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={recordInLedger}
              onChange={(e) => setRecordInLedger(e.target.checked)}
              className="accent-gold"
            />
            <span>Also log received cash/UPI transaction in payments ledger</span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={busy} className="gold-gradient text-charcoal hover:opacity-90">
            {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Hold Deposit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SecurityDepositCard({
  booking,
  onMutated,
}: {
  booking: BookingRow;
  onMutated: () => Promise<void> | void;
}) {
  const amount = Math.max(0, Number(booking.security_deposit_amount ?? 0) || 0);
  const status = booking.security_deposit_status ?? (amount > 0 ? "held" : "none");
  const notes = booking.security_deposit_notes ?? null;

  const [collectOpen, setCollectOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundMode, setRefundMode] = useState<string>("Cash");
  const [refundNotes, setRefundNotes] = useState("");
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimAmount, setClaimAmount] = useState("");
  const [claimDesc, setClaimDesc] = useState("");
  const [refundRemainder, setRefundRemainder] = useState(true);
  const [claimRefundMode, setClaimRefundMode] = useState<string>("Cash");
  const [busy, setBusy] = useState(false);

  if (amount <= 0 || status === "none") {
    return (
      <div className="luxe-card rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-gold" />
            <h4 className="font-display text-lg">Security Deposit</h4>
          </div>
          <Badge variant="outline" className="text-muted-foreground border-border">
            None Held
          </Badge>
        </div>

        <p className="text-xs text-muted-foreground">
          No refundable security deposit held for this booking.
        </p>

        <Button
          type="button"
          size="sm"
          onClick={() => setCollectOpen(true)}
          className="w-full gold-gradient text-charcoal hover:opacity-90 text-xs font-medium"
        >
          <ShieldAlert className="h-4 w-4 mr-1.5 text-charcoal" /> + Collect / Hold Deposit
        </Button>

        <CollectDepositDialog
          booking={booking}
          open={collectOpen}
          onClose={() => setCollectOpen(false)}
          onCollected={onMutated}
        />
      </div>
    );
  }

  const badgeClass =
    status === "held"
      ? "border-gold/40 bg-gold-soft text-gold"
      : status === "refunded"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
        : status === "forfeited"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400"
          : "border-border bg-secondary text-muted-foreground";

  const handleRefund = async () => {
    setBusy(true);
    try {
      await refundSecurityDeposit({
        bookingId: booking.id,
        refundMode,
        notes: refundNotes.trim() || null,
      });
      await onMutated();
      setRefundOpen(false);
      toast.success(`Security deposit ₹${amount.toLocaleString("en-IN")} marked refunded`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not refund security deposit");
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    const parsedClaim = Number(claimAmount);
    if (!Number.isFinite(parsedClaim) || parsedClaim <= 0 || parsedClaim > amount) {
      toast.error(`Enter a claim amount between ₹1 and ₹${amount.toLocaleString("en-IN")}.`);
      return;
    }
    setBusy(true);
    try {
      await claimSecurityDepositIncidentals({
        bookingId: booking.id,
        claimAmount: parsedClaim,
        description: claimDesc.trim() || "Incidentals / Damage claim",
        refundRemainder,
        refundMode: claimRefundMode,
      });
      await onMutated();
      setClaimOpen(false);
      toast.success("Incidental claim recorded from security deposit");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not process incidental claim");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-gold" />
          <h4 className="font-display text-lg">Security Deposit</h4>
        </div>
        <span className={cn("rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider", badgeClass)}>
          {status}
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-muted-foreground">Refundable Hold (0% GST)</span>
        <span className="font-display text-xl text-gold tabular-nums">
          ₹{amount.toLocaleString("en-IN")}
        </span>
      </div>

      {notes && <p className="text-xs text-muted-foreground">{notes}</p>}

      {booking.security_deposit_refunded_at && (
        <p className="text-[11px] text-muted-foreground">
          Refunded on {new Date(booking.security_deposit_refunded_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
          {booking.security_deposit_refund_mode ? ` via ${booking.security_deposit_refund_mode}` : ""}
        </p>
      )}

      {status === "held" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setRefundMode("Cash");
              setRefundNotes("");
              setRefundOpen(true);
            }}
            className="gold-gradient text-charcoal hover:opacity-90 text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Refund Deposit (₹{amount.toLocaleString("en-IN")})
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setClaimAmount(String(amount));
              setClaimDesc("");
              setRefundRemainder(true);
              setClaimOpen(true);
            }}
            className="border-amber-500/40 text-amber-600 dark:text-amber-300 hover:bg-amber-500/10 text-xs"
          >
            <AlertTriangle className="h-3.5 w-3.5 mr-1.5" /> Deduct for Incidentals
          </Button>
        </div>
      )}

      {/* Refund Deposit Dialog */}
      <Dialog open={refundOpen} onOpenChange={setRefundOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Refund Security Deposit</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">
              Mark ₹{amount.toLocaleString("en-IN")} security deposit for <span className="font-medium text-foreground">{booking.guest_name}</span> as refunded.
            </p>
            <div className="space-y-1.5">
              <Label>Refund Mode</Label>
              <div className="grid grid-cols-3 gap-1.5">
                {REFUND_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setRefundMode(m)}
                    className={cn(
                      "rounded-md border px-2 py-1.5 text-xs font-medium",
                      refundMode === m ? "border-gold bg-gold-soft text-gold" : "border-border text-muted-foreground",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Notes (optional)</Label>
              <Input value={refundNotes} onChange={(e) => setRefundNotes(e.target.value)} placeholder="Reference / receipt note" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRefundOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={handleRefund} disabled={busy} className="gold-gradient text-charcoal">
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Confirm Refund
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Claim Incidentals Dialog */}
      <Dialog open={claimOpen} onOpenChange={setClaimOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Deduct Incidentals from Deposit</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">
              Held deposit: <span className="font-semibold text-foreground">₹{amount.toLocaleString("en-IN")}</span>
            </p>
            <div className="space-y-1.5">
              <Label>Claim Amount (₹)</Label>
              <Input
                type="number"
                min="1"
                max={amount}
                value={claimAmount}
                onChange={(e) => setClaimAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Incidental / Damage Description</Label>
              <Input
                value={claimDesc}
                onChange={(e) => setClaimDesc(e.target.value)}
                placeholder="e.g. Damaged linen / room service"
              />
            </div>
            {Number(claimAmount) > 0 && Number(claimAmount) < amount && (
              <div className="space-y-2 rounded-md border border-border bg-secondary/30 p-2.5">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={refundRemainder}
                    onChange={(e) => setRefundRemainder(e.target.checked)}
                    className="h-3.5 w-3.5 accent-gold"
                  />
                  <span>Refund balance ₹{(amount - Number(claimAmount)).toLocaleString("en-IN")} to guest</span>
                </label>
                {refundRemainder && (
                  <div className="grid grid-cols-3 gap-1.5">
                    {REFUND_MODES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setClaimRefundMode(m)}
                        className={cn(
                          "rounded border px-2 py-1 text-[11px]",
                          claimRefundMode === m ? "border-gold bg-gold-soft text-gold" : "border-border text-muted-foreground",
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClaimOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={handleClaim} disabled={busy} className="gold-gradient text-charcoal">
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Record Claim
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
