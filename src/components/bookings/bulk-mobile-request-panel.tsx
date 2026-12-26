import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useActivePropertyId } from "@/context/property-context";
import { sendFabHotelsBulkMobileRequestEmailFn } from "@/lib/email.functions";
import {
  buildFabHotelsBulkMobileRequestEmail,
  classifyBulkMobileRequestCandidates,
  formatFabHotelsCheckInDate,
} from "@/lib/fabhotels-manual-checkin";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { AlertTriangle, CheckSquare, Loader2, Mail, Phone, RotateCcw, Send, Square } from "lucide-react";
import { toast } from "sonner";

function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fh_bulk_mob_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function todayKolkataYMD(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function canSubmitBulkMobileRequest(opts: {
  selectedCount: number;
  hasPriorSentSelected: boolean;
  resendConfirmed: boolean;
  isPending: boolean;
}): boolean {
  if (opts.selectedCount <= 0 || opts.isPending) return false;
  if (opts.hasPriorSentSelected && !opts.resendConfirmed) return false;
  return true;
}

interface BulkBookingRow {
  id: string;
  booking_reference: string | null;
  external_ref: string | null;
  guest_name: string | null;
  phone: string | null;
  check_in: string;
  status: string;
  lead_source: string | null;
  property_id: string | null;
  deleted_at: string | null;
}

export function BulkMobileRequestPanel({
  onSuccess,
  onCancel,
  compact = false,
}: {
  onSuccess?: () => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const activePropertyId = useActivePropertyId();
  const defaultFrom = useMemo(() => todayKolkataYMD(), []);

  const [fromDate, setFromDate] = useState<string>(defaultFrom);
  const [toDate, setToDate] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hasInitializedSelection, setHasInitializedSelection] = useState(false);
  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeIdempotencyKey());

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["fabhotels-bulk-mobile-requests", activePropertyId],
    queryFn: async () => {
      let query = supabase
        .from("bookings")
        .select(
          "id, booking_reference, external_ref, guest_name, phone, check_in, status, lead_source, property_id, deleted_at",
        )
        .is("deleted_at", null)
        .in("status", ["Pending", "Confirmed", "Advance Paid", "Full Paid"])
        .ilike("lead_source", "%fabhotel%")
        .order("check_in", { ascending: true });

      if (activePropertyId && activePropertyId !== "all") {
        query = query.eq("property_id", activePropertyId);
      }

      const { data: bookingRows, error: bErr } = await query;
      if (bErr) throw bErr;

      const bookings = (bookingRows ?? []) as unknown as BulkBookingRow[];
      const ids = bookings.map((b) => b.id);
      const priorSentByBookingId = new Map<string, string>();

      if (ids.length > 0) {
        const { data: acts, error: aErr } = await supabase
          .from("booking_activities")
          .select("booking_id, created_at, metadata")
          .in("booking_id", ids)
          .eq("action", "fabhotels_mobile_request_email")
          .is("deleted_at", null)
          .order("created_at", { ascending: false });
        if (aErr) throw aErr;

        for (const row of (acts ?? []) as any[]) {
          if (row?.metadata?.status === "sent" && !priorSentByBookingId.has(row.booking_id)) {
            priorSentByBookingId.set(row.booking_id, String(row.metadata?.sent_at || row.created_at || ""));
          }
        }
      }

      return { bookings, priorSentByBookingId };
    },
  });

  const { candidates, recommendedIds } = useMemo(() => {
    if (!data) return { candidates: [], recommendedIds: [] as string[] };
    return classifyBulkMobileRequestCandidates(data.bookings, data.priorSentByBookingId, {
      fromDate,
      toDate,
    });
  }, [data, fromDate, toDate]);

  useEffect(() => {
    if (!data || hasInitializedSelection) return;
    setSelectedIds(recommendedIds);
    setHasInitializedSelection(true);
  }, [data, recommendedIds, hasInitializedSelection]);

  // Keep selectedIds restricted to visible selectable candidates when filters change
  useEffect(() => {
    const selectableSet = new Set(candidates.filter((c) => c.selectable).map((c) => c.booking.id));
    setSelectedIds((prev) => prev.filter((id) => selectableSet.has(id)));
  }, [candidates]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCandidates = useMemo(
    () => candidates.filter((c) => selectedSet.has(c.booking.id)),
    [candidates, selectedSet],
  );
  const selectedWithPriorSent = useMemo(
    () => selectedCandidates.filter((c) => Boolean(c.priorSentAt)),
    [selectedCandidates],
  );

  useEffect(() => {
    setResendConfirmed(false);
    setIdempotencyKey(makeIdempotencyKey());
  }, [selectedIds]);

  const emailPreview = useMemo(() => {
    if (selectedCandidates.length === 0) return null;
    try {
      return buildFabHotelsBulkMobileRequestEmail(
        selectedCandidates.map((c) => ({
          bookingId: c.booking.id,
          externalRef: c.externalRef,
          guestName: c.booking.guest_name,
          checkIn: c.booking.check_in,
        })),
      );
    } catch {
      return null;
    }
  }, [selectedCandidates]);

  const sendMut = useMutation({
    mutationFn: async () =>
      sendFabHotelsBulkMobileRequestEmailFn({
        data: {
          booking_ids: selectedIds,
          idempotency_key: idempotencyKey,
        },
      }),
    onSuccess: (res: any) => {
      void qc.invalidateQueries({ queryKey: ["fabhotels-bulk-mobile-requests"] });
      void qc.invalidateQueries({ queryKey: ["booking-activities"] });
      for (const id of selectedIds) {
        void qc.invalidateQueries({ queryKey: ["booking-activities", id] });
      }
      toast.success(
        res?.deduplicated
          ? `FabHotels bulk mobile request already sent (${res?.count ?? selectedIds.length} bookings)`
          : `FabHotels mobile number request sent for ${res?.count ?? selectedIds.length} booking${(res?.count ?? selectedIds.length) === 1 ? "" : "s"}`,
      );
      setIdempotencyKey(makeIdempotencyKey());
      setResendConfirmed(false);
      setHasInitializedSelection(false);
      onSuccess?.();
    },
    onError: (e: any) => {
      void qc.invalidateQueries({ queryKey: ["fabhotels-bulk-mobile-requests"] });
      void qc.invalidateQueries({ queryKey: ["booking-activities"] });
      for (const id of selectedIds) {
        void qc.invalidateQueries({ queryKey: ["booking-activities", id] });
      }
      toast.error(e?.message ?? "Failed to send FabHotels bulk mobile number request.");
    },
  });

  const canSend = canSubmitBulkMobileRequest({
    selectedCount: selectedIds.length,
    hasPriorSentSelected: selectedWithPriorSent.length > 0,
    resendConfirmed,
    isPending: sendMut.isPending,
  });

  const missingPhoneCount = candidates.filter((c) => !c.hasPhone).length;
  const priorSentCount = candidates.filter((c) => Boolean(c.priorSentAt)).length;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-4 min-w-0 max-w-full">
      {/* Date filters + quick selection controls */}
      <div className="rounded-lg border border-border bg-card p-3 sm:p-4 space-y-3 min-w-0">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-muted-foreground mb-1">
              From Check-In Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-muted-foreground mb-1">
              To Check-In Date (optional)
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/60">
          <div className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">{selectedIds.length}</span> selected ·{" "}
            <span>{missingPhoneCount} missing phone</span> ·{" "}
            <span>{priorSentCount} already requested</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setSelectedIds(candidates.filter((c) => c.selectable).map((c) => c.booking.id))}
              disabled={candidates.filter((c) => c.selectable).length === 0}
            >
              <CheckSquare className="h-3 w-3 mr-1" /> Select All
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setSelectedIds([])}
              disabled={selectedIds.length === 0}
            >
              <Square className="h-3 w-3 mr-1" /> Clear
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setSelectedIds(recommendedIds)}
            >
              <RotateCcw className="h-3 w-3 mr-1" /> Reset to Recommended
            </Button>
          </div>
        </div>
      </div>

      {/* Bookings list */}
      <div
        className={cn(
          "rounded-lg border border-border bg-card overflow-hidden",
          compact ? "max-h-64 overflow-y-auto" : "max-h-[420px] overflow-y-auto",
        )}
      >
        {isLoading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-gold" /> Loading upcoming FabHotels bookings…
          </div>
        ) : isError ? (
          <div className="p-4 text-xs text-destructive">
            {(error as any)?.message ?? "Failed to load FabHotels bookings."}
          </div>
        ) : candidates.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            No upcoming pre-check-in FabHotels bookings found for this date range.
          </div>
        ) : (
          <div className="divide-y divide-border/70">
            {candidates.map((c) => {
              const checked = selectedSet.has(c.booking.id);
              return (
                <label
                  key={c.booking.id}
                  className={cn(
                    "flex items-start gap-3 p-3 text-xs transition",
                    c.selectable ? "cursor-pointer hover:bg-muted/30" : "opacity-65 cursor-not-allowed bg-muted/20",
                    checked && "bg-gold-soft/15",
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-gold shrink-0"
                    checked={checked}
                    disabled={!c.selectable}
                    onChange={() => c.selectable && toggleId(c.booking.id)}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="font-medium text-foreground truncate">
                        {c.booking.guest_name?.trim() || "Guest"}{" "}
                        <span className="text-muted-foreground font-normal">
                          · {c.externalRef || "No Fab ID"}
                          {c.booking.booking_reference ? ` (${c.booking.booking_reference})` : ""}
                        </span>
                      </div>
                      <span className="text-[11px] text-muted-foreground shrink-0">
                        Check-in: {formatFabHotelsCheckInDate(c.booking.check_in)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {!c.hasPhone ? (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                          Missing phone
                        </span>
                      ) : (
                        <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground inline-flex items-center gap-1">
                          <Phone className="h-2.5 w-2.5" /> Phone on file ({c.booking.phone})
                        </span>
                      )}

                      {c.priorSentAt && (
                        <span className="rounded-full border border-gold/40 bg-gold-soft/20 px-2 py-0.5 text-[10px] text-gold">
                          Sent on{" "}
                          {new Date(c.priorSentAt).toLocaleDateString("en-GB", {
                            day: "2-digit",
                            month: "short",
                          })}
                        </span>
                      )}

                      {c.missingExternalRef && (
                        <span className="rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] font-medium text-destructive">
                          Missing Fab ID — add external_ref first
                        </span>
                      )}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Email Preview */}
      {emailPreview && (
        <div className="rounded-lg border border-border bg-card p-3 space-y-2 text-xs min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5 text-gold" /> Live Email Preview
            </span>
          </div>
          <div className="grid grid-cols-[52px_minmax(0,1fr)] gap-y-1 text-[11px]">
            <span className="text-muted-foreground">From:</span>
            <span className="font-medium break-all">{emailPreview.from}</span>
            <span className="text-muted-foreground">To:</span>
            <span className="font-medium break-all">{emailPreview.to}</span>
            <span className="text-muted-foreground">CC:</span>
            <span className="font-medium break-all">{emailPreview.cc.join(", ")}</span>
            <span className="text-muted-foreground">Subject:</span>
            <span className="font-semibold break-words">{emailPreview.subject}</span>
          </div>
          <pre className="whitespace-pre-wrap break-words overflow-x-auto rounded border border-border bg-muted/20 p-2.5 font-sans text-xs leading-relaxed">
            {emailPreview.text}
          </pre>
        </div>
      )}

      {/* Resend confirmation gate */}
      {selectedWithPriorSent.length > 0 && (
        <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-gold shrink-0"
            checked={resendConfirmed}
            onChange={(e) => setResendConfirmed(e.target.checked)}
          />
          <div className="space-y-1">
            <div className="font-medium text-foreground flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              {selectedWithPriorSent.length} selected booking
              {selectedWithPriorSent.length === 1 ? " was" : "s were"} already requested:
            </div>
            <ul className="list-disc pl-4 text-[11px] text-muted-foreground space-y-0.5">
              {selectedWithPriorSent.map((c) => (
                <li key={c.booking.id}>
                  {c.externalRef} · {c.booking.guest_name || "Guest"} (sent{" "}
                  {new Date(c.priorSentAt!).toLocaleString("en-IN")})
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-foreground">
              Check to confirm an intentional <strong>Resend</strong>.
            </p>
          </div>
        </label>
      )}

      {/* Footer actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={sendMut.isPending}>
            Cancel
          </Button>
        )}
        <Button type="button" onClick={() => sendMut.mutate()} disabled={!canSend}>
          <Send className="h-3.5 w-3.5 mr-1.5" />
          {sendMut.isPending
            ? "Sending…"
            : selectedWithPriorSent.length > 0
              ? `Resend Request (${selectedIds.length})`
              : `Send Request (${selectedIds.length})`}
        </Button>
      </div>
    </div>
  );
}

export function FabHotelsBulkMobileRequestDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-2xl max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="font-display flex items-center gap-2">
            <Phone className="h-4 w-4 text-gold" /> FabHotels Mobile Requests
          </DialogTitle>
        </DialogHeader>
        {open && <BulkMobileRequestPanel compact onSuccess={onClose} onCancel={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
