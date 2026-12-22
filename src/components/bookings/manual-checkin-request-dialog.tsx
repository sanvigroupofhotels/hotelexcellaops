import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { sendFabHotelsManualCheckinEmailFn } from "@/lib/email.functions";
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingActivityRow } from "@/lib/booking-activities-api";
import { signedUrlForPath, type GuestDocumentRow } from "@/lib/guest-documents-api";
import {
  buildFabHotelsManualCheckinEmail,
  defaultSideForDocument,
  isGuestDocumentUsableForManualCheckin,
} from "@/lib/fabhotels-manual-checkin";
import { AlertTriangle, Eye, FileText, Mail, Send } from "lucide-react";
import { toast } from "sonner";

function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fh_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function ManualCheckinRequestDialog({
  open,
  onClose,
  onOpenManageDocuments,
  booking,
  guestDocs,
  activities,
}: {
  open: boolean;
  onClose: () => void;
  onOpenManageDocuments: () => void;
  booking: BookingRow;
  guestDocs: GuestDocumentRow[];
  activities: BookingActivityRow[];
}) {
  const qc = useQueryClient();
  const externalRef = String(booking.external_ref ?? "").trim();

  const usableDocs = useMemo(
    () => guestDocs.filter((d) => isGuestDocumentUsableForManualCheckin(d)),
    [guestDocs],
  );

  const priorSent = useMemo(
    () =>
      activities.find(
        (a) => a.action === "fabhotels_manual_checkin_email" && a.metadata?.status === "sent",
      ) ?? null,
    [activities],
  );

  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [selectedSide, setSelectedSide] = useState<"front" | "back">("front");
  const [consentChecked, setConsentChecked] = useState(false);
  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeIdempotencyKey());
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const first = usableDocs[0];
    setSelectedDocId(first?.id ?? "");
    setSelectedSide(defaultSideForDocument(first) ?? "front");
    setConsentChecked(false);
    setResendConfirmed(false);
    setIdempotencyKey(makeIdempotencyKey());
    setPreviewUrl(null);
  }, [open, usableDocs]);

  const selectedDoc = useMemo(
    () => usableDocs.find((d) => d.id === selectedDocId) ?? usableDocs[0] ?? null,
    [usableDocs, selectedDocId],
  );

  useEffect(() => {
    if (!selectedDoc) return;
    if (selectedSide === "front" && !selectedDoc.front_path && selectedDoc.back_path) {
      setSelectedSide("back");
    } else if (selectedSide === "back" && !selectedDoc.back_path && selectedDoc.front_path) {
      setSelectedSide("front");
    }
    setPreviewUrl(null);
  }, [selectedDoc, selectedSide]);

  const emailPreview = useMemo(() => {
    if (!externalRef) return null;
    return buildFabHotelsManualCheckinEmail(externalRef);
  }, [externalRef]);

  const handleLoadPreview = async () => {
    if (!selectedDoc) return;
    const path = selectedSide === "front" ? selectedDoc.front_path : selectedDoc.back_path;
    if (!path) return;
    setPreviewLoading(true);
    try {
      const url = await signedUrlForPath(path, 180);
      setPreviewUrl(url);
      if (!url) toast.error("Could not generate attachment preview.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const sendMut = useMutation({
    mutationFn: async () => {
      if (!selectedDoc) throw new Error("Select a valid guest ID document.");
      return sendFabHotelsManualCheckinEmailFn({
        data: {
          booking_id: booking.id,
          document_id: selectedDoc.id,
          side: selectedSide,
          idempotency_key: idempotencyKey,
          resend_of_activity_id: priorSent?.id ?? null,
        },
      });
    },
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ["booking-activities", booking.id] });
      toast.success(
        res?.deduplicated
          ? `FabHotels check-in request already sent (${externalRef})`
          : `FabHotels check-in request sent to ${res?.to ?? "inventory@fabhotels.com"}`,
      );
      onClose();
    },
    onError: (e: any) => {
      qc.invalidateQueries({ queryKey: ["booking-activities", booking.id] });
      toast.error(e?.message ?? "Failed to send FabHotels check-in request.");
    },
  });

  const canSend =
    Boolean(externalRef) &&
    Boolean(selectedDoc) &&
    Boolean(selectedSide === "front" ? selectedDoc?.front_path : selectedDoc?.back_path) &&
    consentChecked &&
    (!priorSent || resendConfirmed) &&
    !sendMut.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display flex items-center gap-2">
            <Mail className="h-4 w-4 text-gold" /> Request Manual Check-in (FabHotels)
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          {!externalRef && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-destructive flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">FabHotels booking ID is missing</p>
                <p className="mt-0.5">
                  This booking has no <code>external_ref</code> populated. Add the FabHotels booking ID before requesting manual check-in.
                </p>
              </div>
            </div>
          )}

          {usableDocs.length === 0 ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
              <p className="font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <FileText className="h-4 w-4 shrink-0" /> No usable guest ID document found
              </p>
              <p className="text-muted-foreground">
                A non-deleted, non-expired guest ID with a front or back image is required (selfie-only records cannot be sent).
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenManageDocuments();
                }}
              >
                Manage Documents
              </Button>
            </div>
          ) : (
            <div className="rounded-md border border-border bg-muted/30 p-2.5 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-muted-foreground mb-1">
                    Guest ID Document
                  </label>
                  <select
                    className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                    value={selectedDoc?.id ?? ""}
                    onChange={(e) => {
                      const next = usableDocs.find((d) => d.id === e.target.value);
                      setSelectedDocId(e.target.value);
                      setSelectedSide(defaultSideForDocument(next) ?? "front");
                    }}
                  >
                    {usableDocs.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.doc_type} · {new Date(d.uploaded_at).toLocaleDateString("en-IN")}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-muted-foreground mb-1">
                    Attachment Side
                  </label>
                  <select
                    className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                    value={selectedSide}
                    onChange={(e) => setSelectedSide(e.target.value as "front" | "back")}
                  >
                    {selectedDoc?.front_path && <option value="front">Front Side</option>}
                    {selectedDoc?.back_path && <option value="back">Back Side</option>}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">
                  Selected: <strong>{selectedDoc?.doc_type}</strong> ({selectedSide} side)
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={handleLoadPreview}
                  disabled={previewLoading}
                >
                  <Eye className="h-3 w-3 mr-1" />
                  {previewLoading ? "Loading…" : "Preview Attachment"}
                </Button>
              </div>

              {previewUrl && (
                <div className="rounded border border-border bg-background p-1.5">
                  <img
                    src={previewUrl}
                    alt={`${selectedDoc?.doc_type ?? "Guest ID"} ${selectedSide}`}
                    className="max-h-40 mx-auto rounded object-contain"
                  />
                </div>
              )}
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
                A manual check-in request was already sent on{" "}
                <strong>{new Date(priorSent.created_at).toLocaleString("en-IN")}</strong>. Check to confirm an intentional <strong>Resend</strong>.
              </span>
            </label>
          )}

          <label className="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            />
            <span>
              I confirm the guest&apos;s selected ID document may be shared with FabHotels for check-in verification.
            </span>
          </label>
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
