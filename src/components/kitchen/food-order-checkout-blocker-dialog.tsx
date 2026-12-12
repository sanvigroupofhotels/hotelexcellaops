import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Receipt, XCircle } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ActiveFoodOrderBlockerItem } from "@/lib/checkout-validation";
import { postFoodOrderToFolio, updateKotStatus } from "@/lib/food-ordering-api";
import { cancelFoodOrderFn } from "@/lib/food-ordering.functions";
import { refreshAfterBookingMutation } from "@/lib/booking-pricing-sync";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";

const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

export function FoodOrderCheckoutBlockerDialog({
  blocker,
  bookingId,
  onClose,
  onResolved,
}: {
  blocker: ActiveFoodOrderBlockerItem | null;
  bookingId: string;
  onClose: () => void;
  onResolved: (action: "posted" | "cancelled") => void;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const cancelOrderServer = useServerFn(cancelFoodOrderFn);

  const [posting, setPosting] = useState(false);
  const [resolvingAll, setResolvingAll] = useState(false);
  const [cancelMode, setCancelMode] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelling, setCancelling] = useState(false);

  if (!blocker) return null;

  const actorName =
    (user?.user_metadata?.display_name as string) ||
    user?.email?.split("@")[0] ||
    "Front Desk";
  const amount = Math.round(Number(blocker.total || 0));
  const isUnposted = !blocker.folio_charge_id;
  const isInFlight = ["new", "sent_to_kitchen", "preparing", "ready"].includes(blocker.status);

  async function handleResolveAllAndProceed() {
    if (!blocker) return;
    setResolvingAll(true);
    try {
      const { data: orderKots } = await supabase
        .from("food_order_kots" as any)
        .select("id,status")
        .eq("order_id", blocker.id);
      const pendingKots = ((orderKots ?? []) as unknown as Array<{ id: string; status: string }>).filter(
        (k) => k.status !== "delivered" && k.status !== "cancelled",
      );
      for (const k of pendingKots) {
        await updateKotStatus(k.id, "delivered");
      }
      if (!blocker.folio_charge_id) {
        await postFoodOrderToFolio({
          orderId: blocker.id,
          bookingId,
          addedBy: actorName,
        });
      }
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["vendor-settlements"] });
      toast.success(`Resolved #${blocker.order_reference} (marked delivered & posted to folio)`);
      onResolved("posted");
    } catch (e: any) {
      toast.error(e?.message || "Failed to resolve food order");
    } finally {
      setResolvingAll(false);
    }
  }

  async function handlePostToFolio() {
    if (!blocker) return;
    setPosting(true);
    try {
      await postFoodOrderToFolio({
        orderId: blocker.id,
        bookingId,
        addedBy: actorName,
      });
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      toast.success(`Posted #${blocker.order_reference} (${inr(amount)}) to room folio`);
      onResolved("posted");
    } catch (e: any) {
      toast.error(e?.message || "Failed to post food order to folio");
    } finally {
      setPosting(false);
    }
  }

  async function handleCancelOrder() {
    if (!blocker) return;
    if (reason.trim().length < 2) {
      toast.error("Enter a brief cancellation reason.");
      return;
    }
    setCancelling(true);
    try {
      await cancelOrderServer({
        data: {
          order_id: blocker.id,
          order_reference: blocker.order_reference,
          reason: reason.trim(),
          cancelled_by: actorName,
        },
      });
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      toast.success(`Cancelled food order #${blocker.order_reference}`);
      setCancelMode(false);
      setReason("");
      onResolved("cancelled");
    } catch (e: any) {
      toast.error(e?.message || "Failed to cancel food order");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <Dialog open={!!blocker} onOpenChange={(o) => { if (!o) { setCancelMode(false); setReason(""); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-400">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            Active Food Order Blocks Checkout
          </DialogTitle>
          <DialogDescription>
            Resolve this food order before completing checkout so room billing and vendor accounts stay accurate.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono font-semibold text-gold">#{blocker.order_reference}</span>
            <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] capitalize">
              {blocker.status.replace(/_/g, " ")}
            </span>
          </div>
          <div className="flex items-center justify-between text-foreground">
            <span>{blocker.room_number ? `Room ${blocker.room_number}` : "Linked Stay"}</span>
            <span className="font-semibold text-sm">{inr(amount)}</span>
          </div>
          <div className="text-[11px] text-amber-200/90">
            {isUnposted && isInFlight
              ? "Order is not posted to the room folio yet and kitchen delivery is still in progress."
              : isUnposted
                ? "Order has not been posted to the guest folio yet."
                : "Order is already posted to folio, but kitchen KOT is not marked Delivered yet."}
          </div>
        </div>

        {cancelMode ? (
          <div className="space-y-3 pt-1">
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Cancellation Reason *</span>
              <textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Guest departed early / duplicate order / cancelled with kitchen…"
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => { setCancelMode(false); setReason(""); }}
                className="rounded-md border border-border px-3 py-1.5 text-xs"
              >
                Back
              </button>
              <button
                type="button"
                disabled={cancelling || reason.trim().length < 2}
                onClick={handleCancelOrder}
                className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm Cancel Order
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 pt-1">
            {isInFlight && (
              <button
                type="button"
                disabled={resolvingAll || posting}
                onClick={handleResolveAllAndProceed}
                className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-xs font-semibold text-charcoal disabled:opacity-50"
              >
                {resolvingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {isUnposted
                  ? `Mark Delivered, Post ${inr(amount)} to Folio & Proceed`
                  : "Mark Delivered & Proceed"}
              </button>
            )}
            {isUnposted && (
              <button
                type="button"
                disabled={posting || resolvingAll}
                onClick={handlePostToFolio}
                className={
                  isInFlight
                    ? "w-full inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-gold-soft/20 px-4 py-2 text-xs font-medium text-gold disabled:opacity-50"
                    : "w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-xs font-semibold text-charcoal disabled:opacity-50"
                }
              >
                {posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Receipt className="h-3.5 w-3.5" />}
                Post {inr(amount)} to Folio
              </button>
            )}

            <button
              type="button"
              onClick={() => setCancelMode(true)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
            >
              <XCircle className="h-3.5 w-3.5" /> Cancel Food Order
            </button>

            <div className="flex items-center justify-between pt-1 text-xs">
              <Link
                to="/operations/food-orders"
                onClick={onClose}
                className="inline-flex items-center gap-1 text-gold hover:underline"
              >
                Open Food Orders <ExternalLink className="h-3 w-3" />
              </Link>
              <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
                Close
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
