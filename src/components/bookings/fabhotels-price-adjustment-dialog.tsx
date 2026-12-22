import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CheckCircle2, Loader2, Mail, Send } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  buildFabHotelsPriceAdjustmentEmail,
  type FabHotelsDiscrepancyResult,
} from "@/lib/fabhotels-rates";
import {
  resolveFabHotelsPriceAdjustment,
  sendFabHotelsPriceAdjustmentEmail,
} from "@/lib/fabhotels-price-adjustment-server";

export function FabHotelsPriceAdjustmentDialog({
  open,
  onClose,
  booking,
  discrepancy,
  hotelName,
}: {
  open: boolean;
  onClose: () => void;
  booking: {
    id: string;
    external_ref?: string | null;
    booking_reference?: string | null;
    guest_name?: string | null;
    check_in: string;
    check_out: string;
  };
  discrepancy: FabHotelsDiscrepancyResult;
  hotelName?: string;
}) {
  const qc = useQueryClient();
  const sendFn = useServerFn(sendFabHotelsPriceAdjustmentEmail);

  const draft = useMemo(
    () =>
      buildFabHotelsPriceAdjustmentEmail({
        externalRef: String(booking.external_ref || booking.booking_reference || ""),
        guestName: String(booking.guest_name || "Guest"),
        checkIn: booking.check_in,
        checkOut: booking.check_out,
        nights: discrepancy.nights,
        roomType: discrepancy.roomType || "Room",
        occupancyLabel: discrepancy.occupancyLabel,
        bookedRateInclGst: discrepancy.bookedRateInclGst,
        agreedRateInclGst: discrepancy.agreedRateInclGst,
        totalShortfallInclGst: discrepancy.totalShortfallInclGst,
        hotelName,
      }),
    [booking, discrepancy, hotelName],
  );

  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.text);

  useEffect(() => {
    if (open) {
      setSubject(draft.subject);
      setBody(draft.text);
    }
  }, [open, draft.subject, draft.text]);

  const sendMut = useMutation({
    mutationFn: () =>
      sendFn({
        data: {
          booking_id: booking.id,
          to: draft.to,
          cc: [...draft.cc],
          subject: subject.trim(),
          body: body.trim(),
          shortfall_total: discrepancy.totalShortfallInclGst,
          idempotency_key: `fh_adj_${booking.id}_${Date.now()}`,
        },
      }),
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ["booking-activities", booking.id] });
      toast.success(
        res?.simulated
          ? "Price adjustment email logged (Gmail gateway simulated)"
          : `Price adjustment email sent to ${draft.to}`,
      );
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to send price adjustment email"),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-gold" /> Request FabHotels Price Adjustment
          </DialogTitle>
          <DialogDescription>
            To: <b>{draft.to}</b> · CC: {draft.cc.join(", ")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-muted-foreground">Subject</label>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Email Body (Incl. GST)</label>
            <Textarea
              rows={13}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="text-xs font-mono"
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={sendMut.isPending}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={sendMut.isPending || !subject.trim() || !body.trim()}
            onClick={() => sendMut.mutate()}
            className="gold-gradient text-charcoal"
          >
            {sendMut.isPending ? (
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5 mr-1.5" />
            )}
            Send Price Adjustment Email
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function FabHotelsResolveDiscrepancyDialog({
  open,
  onClose,
  bookingId,
}: {
  open: boolean;
  onClose: () => void;
  bookingId: string;
}) {
  const qc = useQueryClient();
  const resolveFn = useServerFn(resolveFabHotelsPriceAdjustment);
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (open) setNotes("");
  }, [open]);

  const resolveMut = useMutation({
    mutationFn: () => resolveFn({ data: { booking_id: bookingId, notes: notes.trim() } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["booking-activities", bookingId] });
      qc.invalidateQueries({ queryKey: ["fabhotels-resolved-bookings"] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      toast.success("FabHotels rate discrepancy marked resolved");
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not resolve discrepancy"),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" /> Mark Discrepancy Resolved
          </DialogTitle>
          <DialogDescription>
            Confirm that FabHotels has adjusted the rate on their portal or issued a credit note.
          </DialogDescription>
        </DialogHeader>
        <div>
          <label className="text-xs text-muted-foreground">Resolution Note (optional)</label>
          <Input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Rate adjusted on Fab portal by Pratibha / Credit note received"
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={resolveMut.isPending}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={resolveMut.isPending}
            onClick={() => resolveMut.mutate()}
            className="gold-gradient text-charcoal"
          >
            {resolveMut.isPending ? "Saving…" : "Mark Resolved"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
