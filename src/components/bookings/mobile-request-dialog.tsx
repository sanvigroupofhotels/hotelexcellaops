import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { sendFabHotelsMobileRequestEmailFn } from "@/lib/email.functions";
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingActivityRow } from "@/lib/booking-activities-api";
import {
  buildFabHotelsMobileRequestEmail,
  canRequestFabHotelsMobileNumber,
} from "@/lib/fabhotels-manual-checkin";
import { AlertTriangle, Phone, Send } from "lucide-react";
import { toast } from "sonner";

function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fh_mob_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function FabHotelsMobileRequestDialog({
  open,
  onClose,
  booking,
  activities,
}: {
  open: boolean;
  onClose: () => void;
  booking: BookingRow;
  activities: BookingActivityRow[];
}) {
  const qc = useQueryClient();
  const externalRef = String(booking.external_ref ?? "").trim();
  const canRequest = canRequestFabHotelsMobileNumber(booking);

  const priorSent = useMemo(
    () =>
      activities.find(
        (a) => a.action === "fabhotels_mobile_request_email" && a.metadata?.status === "sent",
      ) ?? null,
    [activities],
  );

  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    setResendConfirmed(false);
    setIdempotencyKey(makeIdempotencyKey());
  }, [open]);

  const emailPreview = useMemo(() => {
    if (!externalRef) return null;
    return buildFabHotelsMobileRequestEmail(externalRef, booking.guest_name);
  }, [externalRef, booking.guest_name]);

  const sendMut = useMutation({
    mutationFn: async () =>
      sendFabHotelsMobileRequestEmailFn({
        data: {
          booking_id: booking.id,
          idempotency_key: idempotencyKey,
          resend_of_activity_id: priorSent?.id ?? null,
        },
      }),
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ["booking-activities", booking.id] });
      toast.success(
        res?.deduplicated
          ? `FabHotels mobile number request already sent (${externalRef})`
          : `FabHotels mobile number request sent to ${res?.to ?? "inventory@fabhotels.com"}`,
      );
      onClose();
    },
    onError: (e: any) => {
      qc.invalidateQueries({ queryKey: ["booking-activities", booking.id] });
      toast.error(e?.message ?? "Failed to send FabHotels mobile number request.");
    },
  });

  const canSend =
    canRequest &&
    Boolean(externalRef) &&
    (!priorSent || resendConfirmed) &&
    !sendMut.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display flex items-center gap-2">
            <Phone className="h-4 w-4 text-gold" /> Request Mobile Number (FabHotels)
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          {!canRequest && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Available only prior to check-in</p>
                <p className="mt-0.5">
                  Mobile number requests to FabHotels are disabled once a booking is checked in or closed.
                </p>
              </div>
            </div>
          )}

          {!externalRef && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-destructive flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">FabHotels booking ID is missing</p>
                <p className="mt-0.5">
                  This booking has no <code>external_ref</code> populated. Add the FabHotels booking ID before requesting the guest mobile number.
                </p>
              </div>
            </div>
          )}

          {emailPreview && (
            <div className="rounded-md border border-border bg-card p-3 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Email Preview
              </div>
              <div className="grid grid-cols-[52px_1fr] gap-y-1 text-[11px]">
                <span className="text-muted-foreground">From:</span>
                <span className="font-medium break-all">{emailPreview.from}</span>
                <span className="text-muted-foreground">To:</span>
                <span className="font-medium break-all">{emailPreview.to}</span>
                <span className="text-muted-foreground">CC:</span>
                <span className="font-medium break-all">{emailPreview.cc.join(", ")}</span>
                <span className="text-muted-foreground">Subject:</span>
                <span className="font-semibold">{emailPreview.subject}</span>
              </div>
              <pre className="mt-2 whitespace-pre-wrap rounded border border-border bg-muted/20 p-2.5 font-sans text-xs leading-relaxed">
                {emailPreview.text}
              </pre>
            </div>
          )}

          {priorSent && (
            <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={resendConfirmed}
                onChange={(e) => setResendConfirmed(e.target.checked)}
              />
              <span>
                A mobile number request was already sent on{" "}
                <strong>{new Date(priorSent.created_at).toLocaleString("en-IN")}</strong>. Check to confirm an intentional <strong>Resend</strong>.
              </span>
            </label>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={sendMut.isPending}>
            Cancel
          </Button>
          <Button type="button" onClick={() => sendMut.mutate()} disabled={!canSend}>
            <Send className="h-3.5 w-3.5 mr-1.5" />
            {sendMut.isPending ? "Sending…" : priorSent ? "Resend Request" : "Send Request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
